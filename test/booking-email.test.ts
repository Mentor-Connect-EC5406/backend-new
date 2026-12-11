import { createExecutionContext, createScheduledController, env, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../src/index";
import { formatSessionTime } from "../src/notification/service/booking-email.service";
import { api, approvedMentor, registered } from "./helpers";

type EmailRow = { type: string; title: string; message: string; action_path: string | null };

// booking emails only, the welcome and verification emails are tested elsewhere
const emails = async (userId: string) =>
  (
    await env.DB.prepare("SELECT * FROM notifications WHERE channel = 'EMAIL' AND user_id = ? AND type LIKE 'BOOKING_%' ORDER BY created_at")
      .bind(userId)
      .all<EmailRow>()
  ).results;

async function requested() {
  const { mentor, slotId } = await approvedMentor();
  const student = await registered("STUDENT");
  const res = await api("POST", "/api/bookings", { token: student.token, body: { slotId, topic: "Career advice" } });
  expect(res.status).toBe(201);
  return { mentor, student, booking: res.body as { id: string } };
}

describe("booking emails", () => {
  it("emails the student and the mentor when a booking is requested", async () => {
    const { mentor, student, booking } = await requested();
    const [toStudent] = await emails(student.id);
    expect(toStudent).toMatchObject({ type: "BOOKING_REQUESTED", title: "Your booking request was sent", action_path: `/student/sessions/${booking.id}` });
    expect(toStudent!.message).toContain("Topic: Career advice");
    expect(toStudent!.message).toContain("(Sri Lanka time)");
    const [toMentor] = await emails(mentor.id);
    expect(toMentor).toMatchObject({ type: "BOOKING_REQUESTED", title: "New booking request", action_path: `/mentor/sessions/${booking.id}` });
    expect(toMentor!.message).toContain("Test User asked for a session");
  });

  it("emails both when the mentor accepts, once, with the link", async () => {
    const { mentor, student, booking } = await requested();
    await api("PUT", "/api/mentors/me/meeting-link", { token: mentor.token, body: { meetingUrl: "https://meet.example.com/m" } });
    expect((await api("POST", `/api/bookings/${booking.id}/accept`, { token: mentor.token })).status).toBe(200);
    expect((await api("POST", `/api/bookings/${booking.id}/accept`, { token: mentor.token })).status).toBe(200);

    const confirmed = (await emails(student.id)).filter((e) => e.type === "BOOKING_CONFIRMED");
    expect(confirmed).toHaveLength(1);
    expect(confirmed[0]).toMatchObject({ title: "Your session is confirmed" });
    expect(confirmed[0]!.message).toContain("Meeting link: https://meet.example.com/m");
    const mentorConfirmed = (await emails(mentor.id)).filter((e) => e.type === "BOOKING_CONFIRMED");
    expect(mentorConfirmed).toHaveLength(1);
    expect(mentorConfirmed[0]!.message).toContain("Meeting link: https://meet.example.com/m");
  });

  it("emails the student with the reason when the mentor declines", async () => {
    const { mentor, student, booking } = await requested();
    const res = await api("POST", `/api/bookings/${booking.id}/decline`, { token: mentor.token, body: { reason: "I am travelling that day" } });
    expect(res.status).toBe(200);
    const declined = (await emails(student.id)).find((e) => e.type === "BOOKING_DECLINED");
    expect(declined).toMatchObject({ title: "Your booking request was declined" });
    expect(declined!.message).toContain("Reason: I am travelling that day");
    expect((await emails(mentor.id)).map((e) => e.type)).toEqual(["BOOKING_REQUESTED"]);
  });

  it("emails both when the cron expires an unanswered request", async () => {
    const { mentor, student, booking } = await requested();
    await env.DB.prepare("UPDATE bookings SET expires_at = ? WHERE id = ?").bind(new Date(Date.now() - 60_000).toISOString(), booking.id).run();
    const ctx = createExecutionContext();
    await worker.scheduled(createScheduledController({ cron: "* * * * *" }), env, ctx);
    await waitOnExecutionContext(ctx);
    expect((await emails(student.id)).map((e) => e.type)).toContain("BOOKING_EXPIRED");
    expect((await emails(mentor.id)).map((e) => e.type)).toContain("BOOKING_EXPIRED");
  });

  it("shows the session time in Sri Lanka time", () => {
    const text = formatSessionTime("2026-11-30T10:00:00.000Z");
    expect(text).toContain("30 Nov 2026");
    expect(text).toMatch(/3:30\s?pm/i);
    expect(text).toContain("(Sri Lanka time)");
  });
});
