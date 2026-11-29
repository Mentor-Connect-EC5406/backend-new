import { createExecutionContext, createScheduledController, env, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../src/index";
import { api, approvedMentor, registered } from "./helpers";

type EmailRow = { type: string; title: string; message: string; action_path: string | null };

const day = (daysFromNow: number) => new Date(Date.now() + daysFromNow * 86400_000).toISOString().slice(0, 10);

// program and task emails only
const emails = async (userId: string) =>
  (
    await env.DB.prepare(
      "SELECT * FROM notifications WHERE channel = 'EMAIL' AND user_id = ? AND (type LIKE 'PROGRAM_%' OR type LIKE 'TASK_%') ORDER BY created_at",
    )
      .bind(userId)
      .all<EmailRow>()
  ).results;
const types = async (userId: string) => (await emails(userId)).map((e) => e.type);

async function requested(startDate = day(7)) {
  const { mentor, mentorId } = await approvedMentor();
  const student = await registered("STUDENT", "Kamal");
  const res = await api("POST", "/api/programs", {
    token: student.token,
    body: { mentorId, title: "Backend career plan", durationMonths: 12, startDate },
  });
  expect(res.status).toBe(201);
  return { mentor, student, program: res.body as { id: string } };
}

async function active() {
  const r = await requested();
  expect((await api("POST", `/api/programs/${r.program.id}/accept`, { token: r.mentor.token })).status).toBe(200);
  return r;
}

describe("program emails", () => {
  it("emails the mentor and the student when a program is requested", async () => {
    const { mentor, student } = await requested();
    const [toMentor] = await emails(mentor.id);
    expect(toMentor).toMatchObject({ type: "PROGRAM_REQUESTED", title: "New long-term mentorship request", action_path: "/mentor/mentorships" });
    expect(toMentor!.message).toContain("Kamal User asked you");
    expect(toMentor!.message).toContain("Duration: 12 months");
    expect((await emails(student.id))[0]).toMatchObject({ type: "PROGRAM_REQUESTED", action_path: "/student/mentorships" });
  });

  it("emails the student when the mentor accepts, declines or completes", async () => {
    const accepted = await active();
    expect(await types(accepted.student.id)).toEqual(["PROGRAM_REQUESTED", "PROGRAM_ACCEPTED"]);

    const declined = await requested();
    await api("POST", `/api/programs/${declined.program.id}/decline`, { token: declined.mentor.token });
    expect(await types(declined.student.id)).toContain("PROGRAM_DECLINED");

    await api("PUT", `/api/programs/${accepted.program.id}/status`, { token: accepted.mentor.token, body: { status: "COMPLETED" } });
    expect(await types(accepted.student.id)).toContain("PROGRAM_COMPLETED");
  });

  it("emails the other side when a program is cancelled", async () => {
    const byStudent = await active();
    await api("PUT", `/api/programs/${byStudent.program.id}/status`, { token: byStudent.student.token, body: { status: "CANCELLED" } });
    expect(await types(byStudent.mentor.id)).toContain("PROGRAM_CANCELLED");
    expect(await types(byStudent.student.id)).not.toContain("PROGRAM_CANCELLED");

    const byMentor = await active();
    await api("PUT", `/api/programs/${byMentor.program.id}/status`, { token: byMentor.mentor.token, body: { status: "CANCELLED" } });
    expect(await types(byMentor.student.id)).toContain("PROGRAM_CANCELLED");
    expect(await types(byMentor.mentor.id)).not.toContain("PROGRAM_CANCELLED");
  });

  it("emails the student when the cron expires a request", async () => {
    const { student, program } = await requested(day(1));
    await env.DB.prepare("UPDATE mentorship_programs SET start_date = ? WHERE id = ?").bind(day(-1), program.id).run();
    const ctx = createExecutionContext();
    await worker.scheduled(createScheduledController({ cron: "* * * * *" }), env, ctx);
    await waitOnExecutionContext(ctx);
    expect(await types(student.id)).toContain("PROGRAM_EXPIRED");
  });
});

describe("task emails", () => {
  it("emails the student on a new or changed task and the mentor when it is done", async () => {
    const { mentor, student, program } = await active();
    const goal = await api("POST", `/api/programs/${program.id}/goals`, { token: mentor.token, body: { title: "Learn Spring Boot" } });
    const task = await api("POST", `/api/program-goals/${goal.body.id}/tasks`, {
      token: mentor.token,
      body: { title: "Build a REST API", dueDate: "2026-12-20", priority: "HIGH" },
    });
    expect(task.status).toBe(201);

    const assigned = (await emails(student.id)).find((e) => e.type === "TASK_ASSIGNED");
    expect(assigned).toMatchObject({ title: "New task from your mentor", action_path: "/student/mentorships" });
    expect(assigned!.message).toContain("Task: Build a REST API\nDue date: 2026-12-20\nPriority: HIGH");

    await api("PUT", `/api/tasks/${task.body.id}`, { token: mentor.token, body: { title: "Build an API" } });
    expect((await emails(student.id)).find((e) => e.type === "TASK_UPDATED")!.message).toContain("Task: Build an API");

    await api("PUT", `/api/tasks/${task.body.id}/status`, { token: student.token, body: { status: "IN_PROGRESS" } });
    expect(await types(mentor.id)).not.toContain("TASK_DONE");
    await api("PUT", `/api/tasks/${task.body.id}/status`, { token: student.token, body: { status: "DONE" } });
    await api("PUT", `/api/tasks/${task.body.id}/status`, { token: student.token, body: { status: "DONE" } });
    expect((await types(mentor.id)).filter((t) => t === "TASK_DONE")).toHaveLength(1);
  });
});
