import { createExecutionContext, createScheduledController, env, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../src/index";
import { HOUR, api, approvedMentor, registered, slot } from "./helpers";

type EmailRow = { type: string; title: string; message: string; action_path: string | null };

const emails = async (userId: string, type: string) =>
  (
    await env.DB.prepare("SELECT * FROM notifications WHERE channel = 'EMAIL' AND user_id = ? AND type = ? ORDER BY created_at")
      .bind(userId, type)
      .all<EmailRow>()
  ).results;

async function runCron() {
  const ctx = createExecutionContext();
  await worker.scheduled(createScheduledController({ cron: "* * * * *" }), env, ctx);
  await waitOnExecutionContext(ctx);
}

async function booked(confirm: boolean, meetingUrl: string | null = "https://meet.example.com/room") {
  const { mentor, slotId } = await approvedMentor();
  if (meetingUrl) await api("PUT", "/api/mentors/me/meeting-link", { token: mentor.token, body: { meetingUrl } });
  const student = await registered("STUDENT");
  const { body: booking } = await api("POST", "/api/bookings", { token: student.token, body: { slotId } });
  if (confirm) expect((await api("POST", `/api/bookings/${booking.id}/accept`, { token: mentor.token })).status).toBe(200);
  return { mentor, student, booking: booking as { id: string } };
}

const startIn = (id: string, ms: number) =>
  env.DB.prepare("UPDATE bookings SET scheduled_start = ? WHERE id = ?").bind(new Date(Date.now() + ms).toISOString(), id).run();

describe("meeting emails", () => {
  it("emails both about a rescheduled request, with the old and new time", async () => {
    const { mentor, student, booking } = await booked(false);
    const newSlot = await slot(mentor, 72 * HOUR);
    const res = await api("POST", `/api/bookings/${booking.id}/reschedule`, { token: mentor.token, body: { slotId: newSlot } });
    expect(res.status).toBe(201);

    const [toStudent] = await emails(student.id, "BOOKING_RESCHEDULED");
    expect(toStudent).toMatchObject({ title: "Your session was rescheduled", action_path: `/student/sessions/${res.body.id}` });
    expect(toStudent!.message).toContain("Previous date:");
    expect(toStudent!.message).toContain("The mentor still needs to accept");
    expect(toStudent!.message).not.toContain("Meeting link");
    const [toMentor] = await emails(mentor.id, "BOOKING_RESCHEDULED");
    expect(toMentor).toMatchObject({ action_path: `/mentor/sessions/${res.body.id}` });
  });

  it("puts the link in both people's confirmed and rescheduled emails", async () => {
    const { mentor, student, booking } = await booked(true, "https://meet.example.com/mine");
    expect((await emails(student.id, "BOOKING_CONFIRMED"))[0]!.message).toContain("Meeting link: https://meet.example.com/mine");
    expect((await emails(mentor.id, "BOOKING_CONFIRMED"))[0]!.message).toContain("Meeting link: https://meet.example.com/mine");
    const newSlot = await slot(mentor, 72 * HOUR);
    const res = await api("POST", `/api/bookings/${booking.id}/reschedule`, { token: mentor.token, body: { slotId: newSlot } });
    expect(res.status).toBe(201);
    const [toStudent] = await emails(student.id, "BOOKING_RESCHEDULED");
    expect(toStudent!.message).toContain("Meeting link: https://meet.example.com/mine");
    expect((await emails(mentor.id, "BOOKING_RESCHEDULED"))[0]!.message).toContain("Meeting link: https://meet.example.com/mine");
  });

  it("emails both when the student cancels, with the reason", async () => {
    const { mentor, student, booking } = await booked(true);
    expect((await api("POST", `/api/bookings/${booking.id}/cancel`, { token: student.token, body: { reason: "Exam that day" } })).status).toBe(200);
    const [toMentor] = await emails(mentor.id, "BOOKING_CANCELLED");
    expect(toMentor).toMatchObject({ title: "A session was cancelled" });
    expect(toMentor!.message).toContain("cancelled by Test User");
    expect(toMentor!.message).toContain("Reason: Exam that day");
    expect(await emails(student.id, "BOOKING_CANCELLED")).toHaveLength(1);
  });

  it("names the mentor when the mentor cancels", async () => {
    const { mentor, student, booking } = await booked(true);
    expect((await api("POST", `/api/bookings/${booking.id}/cancel`, { token: mentor.token, body: {} })).status).toBe(200);
    const [toStudent] = await emails(student.id, "BOOKING_CANCELLED");
    expect(toStudent!.message).toContain("cancelled by Mentor User");
  });

  it("sends the 1 hour and 24 hour reminders once, only for confirmed sessions", async () => {
    const soon = await booked(true);
    const later = await booked(true);
    const pending = await booked(false);
    await startIn(soon.booking.id, 30 * 60_000);
    await startIn(later.booking.id, 5 * HOUR);
    await startIn(pending.booking.id, 30 * 60_000);

    await runCron();
    await runCron();

    const [oneHour] = await emails(soon.student.id, "SESSION_REMINDER");
    expect(oneHour).toMatchObject({ title: "Your session starts in 1 hour", action_path: `/student/sessions/${soon.booking.id}` });
    expect(oneHour!.message).toContain("Meeting link: https://meet.example.com/room");
    expect(await emails(soon.mentor.id, "SESSION_REMINDER")).toHaveLength(1);
    expect((await emails(later.student.id, "BOOKING_REMINDER_24H"))[0]!.message).toContain("Meeting link");
    expect(await emails(soon.student.id, "BOOKING_REMINDER_24H")).toHaveLength(0);

    expect(await emails(later.student.id, "BOOKING_REMINDER_24H")).toHaveLength(1);
    expect(await emails(later.mentor.id, "BOOKING_REMINDER_24H")).toHaveLength(1);
    expect(await emails(later.student.id, "SESSION_REMINDER")).toHaveLength(0);

    expect(await emails(pending.student.id, "SESSION_REMINDER")).toHaveLength(0);
  });
});
