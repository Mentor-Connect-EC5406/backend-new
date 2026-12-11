import { createExecutionContext, createScheduledController, env, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../src/index";
import { HOUR, admin, api, approvedMentor, registered, type TestUser } from "./helpers";

const LINK = "https://meet.google.com/abc-defg-hij";

type Row = { type: string; title: string; message: string; channel: string; action_path: string | null };

const rows = async (userId: string, type: string, channel: "IN_APP" | "EMAIL") =>
  (
    await env.DB.prepare("SELECT * FROM notifications WHERE user_id = ? AND type = ? AND channel = ? ORDER BY created_at")
      .bind(userId, type, channel)
      .all<Row>()
  ).results;

async function runCron() {
  const ctx = createExecutionContext();
  await worker.scheduled(createScheduledController({ cron: "* * * * *" }), env, ctx);
  await waitOnExecutionContext(ctx);
}

const setLink = (mentor: TestUser, meetingUrl: unknown) =>
  api("PUT", "/api/mentors/me/meeting-link", { token: mentor.token, body: { meetingUrl } });

// moves the booking (and its end) relative to now
const moveTo = (id: string, startMs: number, endMs = startMs + HOUR) =>
  env.DB.prepare("UPDATE bookings SET scheduled_start = ?, scheduled_end = ? WHERE id = ?")
    .bind(new Date(Date.now() + startMs).toISOString(), new Date(Date.now() + endMs).toISOString(), id)
    .run();

// a free (0 LKR) session the mentor accepted, two days ahead
async function freeSession(link: string | null = LINK) {
  const { mentor, slotId } = await approvedMentor(0);
  if (link) expect((await setLink(mentor, link)).status).toBe(200);
  const student = await registered("STUDENT");
  const { status, body: booking } = await api("POST", "/api/bookings", { token: student.token, body: { slotId } });
  expect(status).toBe(201);
  expect(booking.priceCents).toBe(0);
  expect((await api("POST", `/api/bookings/${booking.id}/accept`, { token: mentor.token })).status).toBe(200);
  return { mentor, student, bookingId: booking.id as string };
}

const urlFor = async (token: string, id: string) => (await api("GET", `/api/bookings/${id}`, { token })).body.meetingUrl;

describe("mentor meeting link endpoints", () => {
  it("reads, saves, validates and clears the mentor's own link", async () => {
    const { mentor } = await approvedMentor();
    expect((await api("GET", "/api/mentors/me/meeting-link", { token: mentor.token })).body).toEqual({ meetingUrl: null, updatedAt: null });

    const saved = await setLink(mentor, LINK);
    expect(saved.status).toBe(200);
    expect(saved.body.meetingUrl).toBe(LINK);
    expect(saved.body.updatedAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    expect((await api("GET", "/api/mentors/me/meeting-link", { token: mentor.token })).body).toEqual(saved.body);

    const bad = [
      "http://meet.example.com/x",
      "javascript:alert(1)",
      "https://user:pass@meet.example.com/x",
      "https://localhost/x",
      "meet.example.com/x",
      "not a url",
      `https://x.com/${"a".repeat(490)}`,
      5,
    ];
    for (const value of bad) {
      const res = await setLink(mentor, value);
      expect(res.status).toBe(400);
      expect(res.body.fieldErrors[0].field).toBe("meetingUrl");
    }
    expect((await api("PUT", "/api/mentors/me/meeting-link", { token: mentor.token, body: {} })).status).toBe(400);

    expect((await setLink(mentor, `  ${LINK}  `)).body.meetingUrl).toBe(LINK);
    const cleared = await setLink(mentor, null);
    expect(cleared.body.meetingUrl).toBeNull();
    expect(cleared.body.updatedAt).not.toBeNull();
    await setLink(mentor, LINK);
    expect((await setLink(mentor, "")).body.meetingUrl).toBeNull();
  });

  it("is only for a mentor with a profile", async () => {
    expect((await api("GET", "/api/mentors/me/meeting-link")).status).toBe(401);
    const student = await registered("STUDENT");
    expect((await api("GET", "/api/mentors/me/meeting-link", { token: student.token })).status).toBe(403);
    expect((await setLink(student, LINK)).status).toBe(403);
    const noProfile = await registered("MENTOR");
    expect((await api("GET", "/api/mentors/me/meeting-link", { token: noProfile.token })).status).toBe(404);
    expect((await setLink(noProfile, LINK)).status).toBe(404);
  });

  it("never shows the link on mentor profiles", async () => {
    const { mentor, mentorId } = await approvedMentor();
    await setLink(mentor, LINK);
    const pages = [
      await api("GET", `/api/mentors/${mentorId}`),
      await api("GET", "/api/mentors/me", { token: mentor.token }),
      await api("GET", "/api/mentors?size=100"),
    ];
    for (const page of pages) expect(JSON.stringify(page.body)).not.toContain("meet.google.com");
  });
});

describe("meeting link on bookings", () => {
  it("is shown to both people once CONFIRMED, never to others and not after the end", async () => {
    const { mentor, student, bookingId } = await freeSession();
    expect(await urlFor(mentor.token, bookingId)).toBe(LINK);
    expect(await urlFor(student.token, bookingId)).toBe(LINK);
    expect((await api("GET", `/api/bookings/${bookingId}/session`, { token: student.token })).body.meetingUrl).toBe(LINK);
    expect((await api("GET", "/api/bookings", { token: student.token })).body.content[0].meetingUrl).toBe(LINK);
    expect(await urlFor((await admin()).token, bookingId)).toBeNull();
    expect((await api("GET", `/api/bookings/${bookingId}`, { token: (await registered("STUDENT")).token })).status).toBe(403);

    // the current link, not a copy
    await setLink(mentor, "https://zoom.us/j/999");
    expect(await urlFor(student.token, bookingId)).toBe("https://zoom.us/j/999");

    await moveTo(bookingId, -2 * HOUR, -HOUR);
    expect(await urlFor(student.token, bookingId)).toBeNull();
    expect(await urlFor(mentor.token, bookingId)).toBeNull();
  });

  it("hides it while PENDING, after a cancel and when the latest payment is not PAID", async () => {
    const { mentor, slotId } = await approvedMentor(0);
    await setLink(mentor, LINK);
    const student = await registered("STUDENT");
    const { body: pending } = await api("POST", "/api/bookings", { token: student.token, body: { slotId } });
    expect(await urlFor(mentor.token, pending.id)).toBeNull();
    expect(await urlFor(student.token, pending.id)).toBeNull();

    const paid = await freeSession();
    const now = new Date().toISOString();
    await env.DB.prepare(
      `INSERT INTO payments (id, booking_id, student_id, amount_cents, currency, provider, status, created_at, updated_at)
       VALUES (?, ?, ?, 6000, 'LKR', 'PAYHERE', 'REFUNDED', ?, ?)`,
    )
      .bind(crypto.randomUUID(), paid.bookingId, paid.student.id, now, now)
      .run();
    expect(await urlFor(paid.student.token, paid.bookingId)).toBeNull();
    expect(await urlFor(paid.mentor.token, paid.bookingId)).toBeNull();

    const cancelled = await freeSession();
    await api("POST", `/api/bookings/${cancelled.bookingId}/cancel`, { token: cancelled.student.token });
    expect(await urlFor(cancelled.mentor.token, cancelled.bookingId)).toBeNull();
  });
});

describe("meeting link notifications", () => {
  it("puts the link in the confirmed notification, or says it will follow", async () => {
    const withLink = await freeSession();
    const [confirmed] = await rows(withLink.student.id, "BOOKING_CONFIRMED", "IN_APP");
    expect(confirmed!.message).toContain(`Meeting link: ${LINK}`);

    const noLink = await freeSession(null);
    expect((await rows(noLink.student.id, "BOOKING_CONFIRMED", "IN_APP"))[0]!.message).toContain("will send it to you");
    expect((await rows(noLink.mentor.id, "BOOKING_CONFIRMED", "IN_APP"))[0]!.message).toContain("Add it on your profile");
    expect((await rows(noLink.mentor.id, "BOOKING_CONFIRMED", "EMAIL"))[0]!.message).toContain("Add it on your profile");
  });

  it("sends the first link as READY, later changes as CHANGED, once per save", async () => {
    const { mentor, student, bookingId } = await freeSession(null);

    await setLink(mentor, LINK);
    const ready = await rows(student.id, "MEETING_LINK_READY", "IN_APP");
    expect(ready).toHaveLength(1);
    expect(ready[0]!.message).toContain(LINK);
    expect((await rows(student.id, "MEETING_LINK_READY", "EMAIL"))[0]!.message).toContain(LINK);
    const bell = await api("GET", "/api/notifications", { token: student.token });
    expect(bell.body.content.find((n: { type: string }) => n.type === "MEETING_LINK_READY").bookingId).toBe(bookingId);
    expect(await rows(student.id, "MEETING_LINK_CHANGED", "IN_APP")).toHaveLength(0);

    await setLink(mentor, "https://zoom.us/j/1");
    await setLink(mentor, "https://zoom.us/j/1");
    await setLink(mentor, "https://zoom.us/j/2");
    const changed = await rows(student.id, "MEETING_LINK_CHANGED", "IN_APP");
    expect(changed).toHaveLength(2);
    expect(changed[0]!.title).toBe("Your mentor changed the meeting link");
    expect(changed[1]!.message).toContain("https://zoom.us/j/2");
    const changedEmails = await rows(student.id, "MEETING_LINK_CHANGED", "EMAIL");
    expect(changedEmails).toHaveLength(2);
    expect(changedEmails[0]!.action_path).toBe(`/student/sessions/${bookingId}`);

    // clearing tells nobody
    await setLink(mentor, null);
    expect(await rows(student.id, "MEETING_LINK_CHANGED", "IN_APP")).toHaveLength(2);
  });

  it("tells only students with a confirmed session that has not ended", async () => {
    const { mentor, slotId } = await approvedMentor(0);
    await setLink(mentor, LINK);
    const pendingStudent = await registered("STUDENT");
    await api("POST", "/api/bookings", { token: pendingStudent.token, body: { slotId } });

    const ended = await freeSession();
    await moveTo(ended.bookingId, -2 * HOUR, -HOUR);
    await setLink(ended.mentor, "https://zoom.us/j/3");
    expect(await rows(ended.student.id, "MEETING_LINK_CHANGED", "IN_APP")).toHaveLength(0);

    await setLink(mentor, "https://zoom.us/j/4");
    expect(await rows(pendingStudent.id, "MEETING_LINK_CHANGED", "IN_APP")).toHaveLength(0);
  });

  it("reminds both people 1 hour before, once, with the link or a request to add one", async () => {
    const soon = await freeSession();
    const noLink = await freeSession(null);
    const later = await freeSession();
    await moveTo(soon.bookingId, 30 * 60_000);
    await moveTo(noLink.bookingId, 30 * 60_000);
    await moveTo(later.bookingId, 5 * HOUR);

    await runCron();
    await runCron();

    for (const user of [soon.student, soon.mentor]) {
      const inApp = await rows(user.id, "SESSION_REMINDER", "IN_APP");
      expect(inApp).toHaveLength(1);
      expect(inApp[0]).toMatchObject({ title: "Your session starts in 1 hour" });
      expect(inApp[0]!.message).toContain(`Meeting link: ${LINK}`);
      expect(await rows(user.id, "SESSION_REMINDER", "EMAIL")).toHaveLength(1);
    }
    expect((await rows(noLink.student.id, "SESSION_REMINDER", "IN_APP"))[0]!.message).toContain("will send it to you");
    expect((await rows(noLink.mentor.id, "SESSION_REMINDER", "EMAIL"))[0]!.message).toContain("Do it now");
    expect(await rows(later.student.id, "SESSION_REMINDER", "IN_APP")).toHaveLength(0);
  });
});
