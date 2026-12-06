import { createExecutionContext, createScheduledController, env, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../src/index";
import { api, approvedMentor, HOUR, registered, slot } from "./helpers";

const slotStatus = async (id: string) =>
  (await env.DB.prepare("SELECT status FROM availability_slots WHERE id = ?").bind(id).first<{ status: string }>())!.status;

async function book() {
  const setup = await approvedMentor(6000);
  const student = await registered("STUDENT");
  const res = await api("POST", "/api/bookings", { token: student.token, body: { slotId: setup.slotId, topic: "Career guidance" } });
  expect(res.status).toBe(201);
  return { ...setup, student, booking: res.body };
}

// the API only makes 60 minute slots, older rows can be shorter
const shorten = (id: string) =>
  env.DB.prepare("UPDATE availability_slots SET end_time = strftime('%Y-%m-%dT%H:%M:%fZ', start_time, '+30 minutes') WHERE id = ?").bind(id).run();

describe("create booking", () => {
  it("holds the slot, prices by length and expires in 24 hours", async () => {
    const { booking, slotId } = await book();
    expect(booking).toMatchObject({ status: "PENDING", priceCents: 6000, currency: "LKR", topic: "Career guidance" });
    expect(Date.parse(booking.expiresAt) - Date.parse(booking.createdAt)).toBe(24 * HOUR);
    expect(await slotStatus(slotId)).toBe("HELD");
  });

  it("prices an older 30 minute slot at half the hourly rate", async () => {
    const { mentor } = await approvedMentor(5000);
    const student = await registered("STUDENT");
    const slotId = await slot(mentor, 72 * HOUR);
    await shorten(slotId);
    expect((await api("POST", "/api/bookings", { token: student.token, body: { slotId } })).body.priceCents).toBe(2500);
  });

  it("prevents double booking and checks role, body and slot", async () => {
    const { slotId, mentor } = await book();
    const other = await registered("STUDENT");
    expect((await api("POST", "/api/bookings", { token: other.token, body: { slotId } })).status).toBe(409);
    expect((await api("POST", "/api/bookings", { token: mentor.token, body: { slotId } })).status).toBe(403);
    expect((await api("POST", "/api/bookings", { token: other.token, body: { slotId: "x", topic: "a".repeat(201) } })).status).toBe(400);
    expect((await api("POST", "/api/bookings", { token: other.token, body: { slotId: crypto.randomUUID() } })).status).toBe(404);
    expect((await api("POST", "/api/bookings", { body: { slotId } })).status).toBe(401);
  });

  it("refuses a slot that already started or is blocked", async () => {
    const { mentor, slotId } = await approvedMentor();
    const student = await registered("STUDENT");
    await env.DB.prepare("UPDATE availability_slots SET start_time = ?, end_time = ? WHERE id = ?")
      .bind(new Date(Date.now() - 2 * HOUR).toISOString(), new Date(Date.now() - HOUR).toISOString(), slotId)
      .run();
    expect((await api("POST", "/api/bookings", { token: student.token, body: { slotId } })).status).toBe(409);
    const blocked = await slot(mentor, 100 * HOUR);
    await env.DB.prepare("UPDATE availability_slots SET status = 'BLOCKED' WHERE id = ?").bind(blocked).run();
    expect((await api("POST", "/api/bookings", { token: student.token, body: { slotId: blocked } })).status).toBe(409);
  });
});

describe("booking details", () => {
  it("shows names, the meeting link only while open, and the review flag", async () => {
    const { booking, student, mentor } = await book();
    expect(booking).toMatchObject({ mentorName: "Mentor User", studentName: "Test User", meetingUrl: null, reviewed: false });

    await api("POST", `/api/bookings/${booking.id}/accept`, { token: mentor.token });
    const open = await api("GET", `/api/bookings/${booking.id}`, { token: mentor.token });
    expect(open.body.meetingUrl).toContain(booking.id.slice(0, 8));
    const list = await api("GET", "/api/bookings", { token: mentor.token });
    expect(list.body.content[0]).toMatchObject({ id: booking.id, studentName: "Test User", mentorName: "Mentor User" });

    const cancelled = await api("POST", `/api/bookings/${booking.id}/cancel`, { token: student.token });
    expect(cancelled.body).toMatchObject({ status: "CANCELLED", meetingUrl: null });
  });
});

describe("list and read", () => {
  it("shows own bookings to the student and the mentor, and hides them from others", async () => {
    const { booking, student, mentor, admin } = await book();
    const mine = await api("GET", "/api/bookings", { token: student.token });
    expect(mine.body).toMatchObject({ totalElements: 1, page: 0, size: 20, totalPages: 1 });
    expect((await api("GET", "/api/bookings?status=PENDING&size=1", { token: mentor.token })).body.totalElements).toBe(1);
    expect((await api("GET", "/api/bookings?status=NOPE", { token: student.token })).status).toBe(400);

    expect((await api("GET", `/api/bookings/${booking.id}`, { token: mentor.token })).status).toBe(200);
    expect((await api("GET", `/api/bookings/${booking.id}`, { token: admin.token })).status).toBe(200);
    const stranger = await registered("STUDENT");
    expect((await api("GET", `/api/bookings/${booking.id}`, { token: stranger.token })).status).toBe(403);
    expect((await api("GET", `/api/bookings/${crypto.randomUUID()}`, { token: student.token })).status).toBe(404);
  });
});

describe("accept, decline and cancel", () => {
  it("expires a request no later than the slot start", async () => {
    const { mentor } = await approvedMentor();
    const student = await registered("STUDENT");
    const slotId = await slot(mentor, 2 * HOUR);
    const { body: booking } = await api("POST", "/api/bookings", { token: student.token, body: { slotId } });
    expect(booking.expiresAt).toBe(booking.scheduledStart);
  });

  it("has no student confirm route any more", async () => {
    const { booking, student } = await book();
    expect((await api("POST", `/api/bookings/${booking.id}/confirm`, { token: student.token })).status).toBe(404);
  });

  it("accepts once (safe to repeat), books the slot and creates the session", async () => {
    const { booking, student, mentor, slotId } = await book();
    expect((await api("GET", `/api/bookings/${booking.id}/session`, { token: student.token })).status).toBe(404);
    expect((await api("POST", `/api/bookings/${booking.id}/accept`, { token: student.token })).status).toBe(403);
    const otherMentor = await approvedMentor();
    expect((await api("POST", `/api/bookings/${booking.id}/accept`, { token: otherMentor.mentor.token })).status).toBe(403);
    expect((await api("POST", `/api/bookings/${crypto.randomUUID()}/accept`, { token: mentor.token })).status).toBe(404);
    expect((await api("POST", `/api/bookings/${booking.id}/accept`)).status).toBe(401);

    const ok = await api("POST", `/api/bookings/${booking.id}/accept`, { token: mentor.token });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ status: "CONFIRMED", expiresAt: null });
    expect((await api("POST", `/api/bookings/${booking.id}/accept`, { token: mentor.token })).status).toBe(200);
    expect((await api("POST", `/api/bookings/${booking.id}/decline`, { token: mentor.token })).status).toBe(409);
    expect(await slotStatus(slotId)).toBe("BOOKED");

    const session = await api("GET", `/api/bookings/${booking.id}/session`, { token: mentor.token });
    expect(session.body).toMatchObject({ status: "SCHEDULED", meetingProvider: "JITSI" });
    expect(session.body.meetingUrl).toContain(booking.id.slice(0, 8));
  });

  it("declines a request, frees the slot and notifies the student", async () => {
    const { booking, student, mentor, slotId } = await book();
    expect((await api("POST", `/api/bookings/${booking.id}/decline`, { token: student.token })).status).toBe(403);
    expect((await api("POST", `/api/bookings/${booking.id}/decline`, { token: mentor.token, body: { reason: "a".repeat(501) } })).status).toBe(400);

    const declined = await api("POST", `/api/bookings/${booking.id}/decline`, { token: mentor.token });
    expect(declined.status).toBe(200);
    expect(declined.body).toMatchObject({ status: "CANCELLED", cancellationReason: "Declined by the mentor", expiresAt: null });
    expect(await slotStatus(slotId)).toBe("AVAILABLE");
    expect((await api("POST", `/api/bookings/${booking.id}/accept`, { token: mentor.token })).status).toBe(409);
    expect((await api("POST", `/api/bookings/${booking.id}/decline`, { token: mentor.token })).status).toBe(409);
    const notes = await api("GET", "/api/notifications", { token: student.token });
    expect(notes.body.content.some((n: { title: string }) => n.title === "Booking declined")).toBe(true);

    const again = await registered("STUDENT");
    expect((await api("POST", "/api/bookings", { token: again.token, body: { slotId } })).status).toBe(201);
  });

  it("cancels, frees the slot, cancels the session and lets the slot be booked again", async () => {
    const { booking, student, mentor, slotId, admin } = await book();
    await api("POST", `/api/bookings/${booking.id}/accept`, { token: mentor.token });
    expect((await api("POST", `/api/bookings/${booking.id}/cancel`, { token: admin.token })).status).toBe(403);
    expect((await api("POST", `/api/bookings/${booking.id}/cancel`, { token: student.token, body: { reason: "a".repeat(501) } })).status).toBe(400);

    const cancelled = await api("POST", `/api/bookings/${booking.id}/cancel`, { token: mentor.token });
    expect(cancelled.body.status).toBe("CANCELLED");
    expect(await slotStatus(slotId)).toBe("AVAILABLE");
    expect((await api("GET", `/api/bookings/${booking.id}/session`, { token: student.token })).body.status).toBe("CANCELLED");
    expect((await api("POST", `/api/bookings/${booking.id}/cancel`, { token: student.token })).status).toBe(409);
    expect((await api("POST", `/api/bookings/${booking.id}/accept`, { token: mentor.token })).status).toBe(409);

    const again = await registered("STUDENT");
    expect((await api("POST", "/api/bookings", { token: again.token, body: { slotId } })).status).toBe(201);
  });
});

describe("12 hour change window", () => {
  it("blocks cancel and reschedule close to the start, for both parties", async () => {
    const { mentor } = await approvedMentor();
    const student = await registered("STUDENT");
    const soon = await slot(mentor, 11 * HOUR);
    const other = await slot(mentor, 72 * HOUR);
    const { body: booking } = await api("POST", "/api/bookings", { token: student.token, body: { slotId: soon } });

    expect((await api("POST", `/api/bookings/${booking.id}/cancel`, { token: student.token })).status).toBe(409);
    expect((await api("POST", `/api/bookings/${booking.id}/cancel`, { token: mentor.token })).status).toBe(409);
    const moved = await api("POST", `/api/bookings/${booking.id}/reschedule`, { token: mentor.token, body: { slotId: other } });
    expect(moved.status).toBe(409);
    expect(moved.body.message).toContain("12 hours");
    expect(await slotStatus(soon)).toBe("HELD");
  });

  it("still lets the mentor decline close to the start", async () => {
    const { mentor } = await approvedMentor();
    const student = await registered("STUDENT");
    const soon = await slot(mentor, 11 * HOUR);
    const { body: booking } = await api("POST", "/api/bookings", { token: student.token, body: { slotId: soon } });
    expect((await api("POST", `/api/bookings/${booking.id}/decline`, { token: mentor.token })).status).toBe(200);
  });
});

describe("reschedule by the mentor", () => {
  it("moves a confirmed booking to a new slot with a new session", async () => {
    const { booking, student, mentor, slotId } = await book();
    await api("POST", `/api/bookings/${booking.id}/accept`, { token: mentor.token });
    const target = await slot(mentor, 72 * HOUR);

    const res = await api("POST", `/api/bookings/${booking.id}/reschedule`, { token: mentor.token, body: { slotId: target } });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: "CONFIRMED", slotId: target, rescheduledFromId: booking.id, expiresAt: null, priceCents: booking.priceCents });
    expect(res.body.id).not.toBe(booking.id);

    expect((await api("GET", `/api/bookings/${booking.id}`, { token: student.token })).body.status).toBe("RESCHEDULED");
    expect(await slotStatus(slotId)).toBe("AVAILABLE");
    expect(await slotStatus(target)).toBe("BOOKED");
    expect((await api("GET", `/api/bookings/${booking.id}/session`, { token: student.token })).body.status).toBe("CANCELLED");
    const session = await api("GET", `/api/bookings/${res.body.id}/session`, { token: mentor.token });
    expect(session.body).toMatchObject({ status: "SCHEDULED" });
    expect(session.body.meetingUrl).toContain(res.body.id.slice(0, 8));

    const notes = await api("GET", "/api/notifications", { token: mentor.token });
    expect(notes.body.content.some((n: { type: string }) => n.type === "BOOKING_RESCHEDULED")).toBe(true);
    expect((await api("POST", `/api/bookings/${booking.id}/reschedule`, { token: mentor.token, body: { slotId } })).status).toBe(409);
  });

  it("keeps a pending booking pending, and the mentor can accept the new one", async () => {
    const { booking, student, mentor, slotId } = await book();
    const target = await slot(mentor, 72 * HOUR);
    const res = await api("POST", `/api/bookings/${booking.id}/reschedule`, { token: mentor.token, body: { slotId: target } });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe("PENDING");
    expect(res.body.expiresAt).not.toBeNull();
    expect(await slotStatus(slotId)).toBe("AVAILABLE");
    expect(await slotStatus(target)).toBe("HELD");
    expect((await api("GET", `/api/bookings/${booking.id}/session`, { token: student.token })).status).toBe(404);

    expect((await api("POST", `/api/bookings/${res.body.id}/accept`, { token: mentor.token })).body.status).toBe("CONFIRMED");
    expect(await slotStatus(target)).toBe("BOOKED");
  });

  it("keeps a student from moving a pending booking directly", async () => {
    const { booking, student, mentor } = await book();
    const target = await slot(mentor, 72 * HOUR);
    const direct = await api("POST", `/api/bookings/${booking.id}/reschedule`, { token: student.token, body: { slotId: target } });
    expect(direct.status).toBe(403);
    expect(direct.body.message).toContain("slot change request");
  });

  it("checks the caller, the body and the new slot", async () => {
    const { booking, student, mentor, slotId } = await book();
    const target = await slot(mentor, 72 * HOUR);
    const path = `/api/bookings/${booking.id}/reschedule`;
    expect((await api("POST", path, { body: { slotId: target } })).status).toBe(401);
    const stranger = await registered("STUDENT");
    expect((await api("POST", path, { token: stranger.token, body: { slotId: target } })).status).toBe(403);
    const otherMentorUser = await approvedMentor();
    expect((await api("POST", path, { token: otherMentorUser.mentor.token, body: { slotId: target } })).status).toBe(403);
    expect((await api("POST", path, { token: mentor.token, body: { slotId: "x" } })).status).toBe(400);
    expect((await api("POST", path, { token: mentor.token, body: { slotId: crypto.randomUUID() } })).status).toBe(404);
    expect((await api("POST", `/api/bookings/${crypto.randomUUID()}/reschedule`, { token: mentor.token, body: { slotId: target } })).status).toBe(404);

    const otherMentor = await approvedMentor();
    expect((await api("POST", path, { token: mentor.token, body: { slotId: otherMentor.slotId } })).status).toBe(409);
    const shorter = await slot(mentor, 96 * HOUR);
    await shorten(shorter);
    expect((await api("POST", path, { token: mentor.token, body: { slotId: shorter } })).status).toBe(409);
    expect((await api("POST", path, { token: mentor.token, body: { slotId } })).status).toBe(409);
    const taken = await slot(mentor, 120 * HOUR);
    await api("POST", "/api/bookings", { token: stranger.token, body: { slotId: taken } });
    expect((await api("POST", path, { token: mentor.token, body: { slotId: taken } })).status).toBe(409);
    expect((await api("GET", `/api/bookings/${booking.id}`, { token: student.token })).body.status).toBe("PENDING");
  });
});


describe("slot change requests", () => {
  const confirmed = async () => {
    const setup = await book();
    await api("POST", `/api/bookings/${setup.booking.id}/accept`, { token: setup.mentor.token });
    return setup;
  };
  const ask = (setup: Awaited<ReturnType<typeof confirmed>>, body: unknown = { note: "Exam clash" }) =>
    api("POST", `/api/bookings/${setup.booking.id}/reschedule-requests`, { token: setup.student.token, body });

  it("does not let a student move a booked session directly", async () => {
    const setup = await confirmed();
    const target = await slot(setup.mentor, 72 * HOUR);
    const res = await api("POST", `/api/bookings/${setup.booking.id}/reschedule`, { token: setup.student.token, body: { slotId: target } });
    expect(res.status).toBe(403);
    expect(await slotStatus(target)).toBe("AVAILABLE");
    expect((await api("GET", `/api/bookings/${setup.booking.id}`, { token: setup.student.token })).body.status).toBe("CONFIRMED");
  });

  it("lets the student ask once, keeps the booking as it is and tells the mentor", async () => {
    const setup = await confirmed();
    const preferred = await slot(setup.mentor, 72 * HOUR);
    const res = await ask(setup, { note: "Exam clash", preferredSlotIds: [preferred] });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: "PENDING", bookingId: setup.booking.id, note: "Exam clash", preferredSlotIds: [preferred] });
    expect(await slotStatus(setup.slotId)).toBe("BOOKED");
    expect(await slotStatus(preferred)).toBe("AVAILABLE");
    expect((await ask(setup)).status).toBe(409);

    const notes = await api("GET", "/api/notifications", { token: setup.mentor.token });
    expect(notes.body.content.some((n: { type: string }) => n.type === "RESCHEDULE_REQUESTED")).toBe(true);
    const mine = await api("GET", `/api/reschedule-requests?status=PENDING&bookingId=${setup.booking.id}`, { token: setup.mentor.token });
    expect(mine.body.content).toHaveLength(1);
  });

  it("only accepts a request from the student of a confirmed booking", async () => {
    const cancelled = await book();
    await api("POST", `/api/bookings/${cancelled.booking.id}/cancel`, { token: cancelled.student.token });
    expect((await ask(cancelled)).status).toBe(409);
    const setup = await confirmed();
    expect((await ask({ ...setup, student: await registered("STUDENT") })).status).toBe(403);
    expect((await api("POST", `/api/bookings/${setup.booking.id}/reschedule-requests`, { token: setup.mentor.token, body: {} })).status).toBe(403);
    const foreign = await approvedMentor();
    expect((await ask(setup, { preferredSlotIds: [foreign.slotId] })).status).toBe(409);
  });

  it("also works while the mentor has not accepted yet, and the booking stays pending", async () => {
    const setup = await book();
    const request = (await ask(setup)).body;
    const target = await slot(setup.mentor, 72 * HOUR);
    const res = await api("POST", `/api/reschedule-requests/${request.id}/approve`, { token: setup.mentor.token, body: { slotId: target } });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: "PENDING", slotId: target });
    expect(await slotStatus(setup.slotId)).toBe("AVAILABLE");
  });

  it("moves the session when the mentor picks a free slot", async () => {
    const setup = await confirmed();
    const request = (await ask(setup)).body;
    const target = await slot(setup.mentor, 72 * HOUR);
    expect((await api("POST", `/api/reschedule-requests/${request.id}/approve`, { token: setup.student.token, body: { slotId: target } })).status).toBe(403);

    const res = await api("POST", `/api/reschedule-requests/${request.id}/approve`, { token: setup.mentor.token, body: { slotId: target } });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: "CONFIRMED", slotId: target, rescheduledFromId: setup.booking.id });
    expect(await slotStatus(setup.slotId)).toBe("AVAILABLE");
    expect(await slotStatus(target)).toBe("BOOKED");
    const after = await api("GET", `/api/reschedule-requests?bookingId=${setup.booking.id}`, { token: setup.student.token });
    expect(after.body.content[0]).toMatchObject({ status: "APPROVED", newBookingId: res.body.id });
    expect((await api("POST", `/api/reschedule-requests/${request.id}/approve`, { token: setup.mentor.token, body: { slotId: target } })).status).toBe(409);
  });

  it("refuses a slot another student already holds and keeps the request open", async () => {
    const setup = await confirmed();
    const request = (await ask(setup)).body;
    const taken = await slot(setup.mentor, 72 * HOUR);
    await api("POST", "/api/bookings", { token: (await registered("STUDENT")).token, body: { slotId: taken } });
    const res = await api("POST", `/api/reschedule-requests/${request.id}/approve`, { token: setup.mentor.token, body: { slotId: taken } });
    expect(res.status).toBe(409);
    expect(await slotStatus(setup.slotId)).toBe("BOOKED");
    expect((await api("GET", `/api/reschedule-requests?status=PENDING`, { token: setup.mentor.token })).body.content).toHaveLength(1);
  });

  it("lets the mentor decline and tells the student", async () => {
    const setup = await confirmed();
    const request = (await ask(setup)).body;
    const res = await api("POST", `/api/reschedule-requests/${request.id}/reject`, { token: setup.mentor.token, body: { reason: "Not free that week" } });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "REJECTED", responseNote: "Not free that week" });
    expect((await api("GET", `/api/bookings/${setup.booking.id}`, { token: setup.student.token })).body.status).toBe("CONFIRMED");
    const notes = await api("GET", "/api/notifications", { token: setup.student.token });
    expect(notes.body.content.some((n: { type: string }) => n.type === "RESCHEDULE_REJECTED")).toBe(true);
    expect((await api("POST", `/api/reschedule-requests/${request.id}/reject`, { token: setup.mentor.token })).status).toBe(409);
    expect((await ask(setup)).status).toBe(201);
  });

  it("closes the open request when the booking is cancelled", async () => {
    const setup = await confirmed();
    await ask(setup);
    await api("POST", `/api/bookings/${setup.booking.id}/cancel`, { token: setup.student.token });
    const list = await api("GET", `/api/reschedule-requests?bookingId=${setup.booking.id}`, { token: setup.student.token });
    expect(list.body.content[0].status).toBe("CANCELLED");
  });
});

describe("session and review", () => {
  it("runs the session in its window and updates the mentor rating after the review", async () => {
    const { mentor, mentorId } = await approvedMentor();
    const student = await registered("STUDENT");
    const early = await slot(mentor, 5 * 60_000);
    const { body: booking } = await api("POST", "/api/bookings", { token: student.token, body: { slotId: early } });

    expect((await api("POST", `/api/bookings/${booking.id}/session/start`, { token: mentor.token })).status).toBe(409);
    expect((await api("POST", `/api/bookings/${booking.id}/review`, { token: student.token, body: { rating: 5, comment: "Very helpful session, thank you" } })).status).toBe(409);
    await api("POST", `/api/bookings/${booking.id}/accept`, { token: mentor.token });
    expect((await api("POST", `/api/bookings/${booking.id}/session/complete`, { token: student.token })).status).toBe(409);
    expect((await api("POST", `/api/bookings/${booking.id}/session/complete`, { token: mentor.token })).status).toBe(403);
    expect((await api("POST", `/api/bookings/${booking.id}/session/start`, { token: student.token })).status).toBe(403);

    const started = await api("POST", `/api/bookings/${booking.id}/session/start`, { token: mentor.token });
    expect(started.body.status).toBe("IN_PROGRESS");
    expect((await api("POST", `/api/bookings/${booking.id}/session/start`, { token: mentor.token })).status).toBe(409);
    await env.DB.prepare("UPDATE bookings SET scheduled_start = ? WHERE id = ?").bind(new Date(Date.now() - 60_000).toISOString(), booking.id).run();
    const done = await api("POST", `/api/bookings/${booking.id}/session/complete`, { token: student.token });
    expect(done.body.status).toBe("COMPLETED");
    expect((await api("GET", `/api/bookings/${booking.id}`, { token: student.token })).body.status).toBe("COMPLETED");

    expect((await api("POST", `/api/bookings/${booking.id}/review`, { token: student.token, body: { rating: 6, comment: "Very helpful session, thank you" } })).status).toBe(400);
    expect((await api("POST", `/api/bookings/${booking.id}/review`, { token: student.token, body: { rating: 5 } })).status).toBe(400);
    expect((await api("POST", `/api/bookings/${booking.id}/review`, { token: student.token, body: { rating: 5, comment: "Too short" } })).status).toBe(400);
    expect((await api("POST", `/api/bookings/${booking.id}/review`, { token: mentor.token, body: { rating: 5, comment: "Very helpful session, thank you" } })).status).toBe(403);
    const review = await api("POST", `/api/bookings/${booking.id}/review`, { token: student.token, body: { rating: 4, comment: "Very helpful session, thank you" } });
    expect(review.status).toBe(201);
    expect((await api("GET", `/api/bookings/${booking.id}`, { token: student.token })).body.reviewed).toBe(true);
    expect((await api("POST", `/api/bookings/${booking.id}/review`, { token: student.token, body: { rating: 5, comment: "Very helpful session, thank you" } })).status).toBe(409);

    const view = await api("GET", `/api/mentors/${mentorId}`, { token: student.token });
    expect(view.body).toMatchObject({ ratingAvg: 4, ratingCount: 1 });
    const list = await api("GET", `/api/reviews?mentorId=${mentorId}`, { token: student.token });
    expect(list.body.content[0].id).toBe(review.body.id);
    expect((await api("GET", "/api/reviews", { token: student.token })).status).toBe(400);

    const open = await api("GET", `/api/mentors/${mentorId}/reviews`);
    expect(open.status).toBe(200);
    expect(open.body.content).toEqual([
      { id: review.body.id, author: "Test User", rating: 4, comment: "Very helpful session, thank you", createdAt: review.body.createdAt },
    ]);
    expect((await api("GET", `/api/mentors/${crypto.randomUUID()}/reviews`)).status).toBe(404);
  });

  it("lets the student complete without a mentor start, once", async () => {
    const { booking, student, mentor } = await book();
    expect((await api("POST", `/api/bookings/${booking.id}/session/complete`, { token: student.token })).status).toBe(409);
    await api("POST", `/api/bookings/${booking.id}/accept`, { token: mentor.token });
    await env.DB.prepare("UPDATE bookings SET scheduled_start = ? WHERE id = ?").bind(new Date(Date.now() - 60_000).toISOString(), booking.id).run();

    const stranger = await registered("STUDENT");
    expect((await api("POST", `/api/bookings/${booking.id}/session/complete`, { token: stranger.token })).status).toBe(403);
    const done = await api("POST", `/api/bookings/${booking.id}/session/complete`, { token: student.token });
    expect(done.status).toBe(200);
    expect(done.body.status).toBe("COMPLETED");
    expect(done.body.actualStart).not.toBeNull();
    expect((await api("POST", `/api/bookings/${booking.id}/session/complete`, { token: student.token })).status).toBe(409);
  });

  it("refuses to start a session that is too early", async () => {
    const { booking, mentor } = await book();
    await api("POST", `/api/bookings/${booking.id}/accept`, { token: mentor.token });
    const res = await api("POST", `/api/bookings/${booking.id}/session/start`, { token: mentor.token });
    expect(res.status).toBe(409);
    expect(res.body.message).toContain("early");
  });
});

describe("expiry cron", () => {
  it("cancels an expired PENDING booking, frees the slot and notifies the student", async () => {
    const { booking, student, mentor, slotId } = await book();
    await env.DB.prepare("UPDATE bookings SET expires_at = ? WHERE id = ?").bind(new Date(Date.now() - 60_000).toISOString(), booking.id).run();
    expect((await api("POST", `/api/bookings/${booking.id}/accept`, { token: mentor.token })).status).toBe(409);

    const ctx = createExecutionContext();
    await worker.scheduled(createScheduledController({ cron: "* * * * *" }), env, ctx);
    await waitOnExecutionContext(ctx);

    const after = await api("GET", `/api/bookings/${booking.id}`, { token: student.token });
    expect(after.body).toMatchObject({ status: "CANCELLED", cancellationReason: "Booking expired" });
    expect(await slotStatus(slotId)).toBe("AVAILABLE");
    const notes = await api("GET", "/api/notifications", { token: student.token });
    expect(notes.body.content.some((n: { title: string }) => n.title === "Booking expired")).toBe(true);
  });
});
