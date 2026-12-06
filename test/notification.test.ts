import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { admin, api, approvedMentor, registered } from "./helpers";

// a student and a mentor with a booking; accepted makes it CONFIRMED
async function bookedPair(accepted = true) {
  const { mentor, mentorId, slotId } = await approvedMentor();
  const student = await registered("STUDENT");
  const { body: booking } = await api("POST", "/api/bookings", { token: student.token, body: { slotId } });
  if (accepted) await api("POST", `/api/bookings/${booking.id}/accept`, { token: mentor.token });
  return { student, mentor, mentorId, bookingId: booking.id as string };
}

const startChat = (from: { token: string }, to: { id: string }) =>
  api("POST", "/api/conversations", { token: from.token, body: { participantId: to.id } });

const sendText = (from: { token: string }, chatId: string) =>
  api("POST", `/api/conversations/${chatId}/messages`, { token: from.token, body: { content: "Hello" } });

type Note = { id: string; type: string; channel: string; status: string; readAt: string | null };

describe("notifications", () => {
  it("are created on booking created, confirmed and cancelled", async () => {
    const { mentor, slotId } = await approvedMentor();
    const student = await registered("STUDENT");
    const { body: booking } = await api("POST", "/api/bookings", { token: student.token, body: { slotId } });
    await api("POST", `/api/bookings/${booking.id}/accept`, { token: mentor.token });
    await api("POST", `/api/bookings/${booking.id}/cancel`, { token: student.token });

    const mine = await api("GET", "/api/notifications", { token: student.token });
    const types = mine.body.content.map((n: Note) => n.type).sort();
    expect(types).toEqual(["BOOKING_CANCELLED", "BOOKING_CONFIRMED", "BOOKING_CREATED"]);
    expect(mine.body.content.every((n: Note) => n.channel === "IN_APP" && n.status === "SENT" && n.readAt === null)).toBe(true);
    const mentorTypes = (await api("GET", "/api/notifications", { token: mentor.token })).body.content.map((n: Note) => n.type).sort();
    expect(mentorTypes).toEqual(["BOOKING_CANCELLED", "BOOKING_CONFIRMED", "BOOKING_CREATED"]);
  });

  it("are marked read one by one or all at once, only by their owner", async () => {
    const { mentor, slotId } = await approvedMentor();
    const student = await registered("STUDENT");
    const { body: booking } = await api("POST", "/api/bookings", { token: student.token, body: { slotId } });
    await api("POST", `/api/bookings/${booking.id}/accept`, { token: mentor.token });
    const [first] = (await api("GET", "/api/notifications", { token: student.token })).body.content as Note[];

    const stranger = await registered("STUDENT");
    expect((await api("PUT", `/api/notifications/${first!.id}/read`, { token: stranger.token })).status).toBe(404);
    const read = await api("PUT", `/api/notifications/${first!.id}/read`, { token: student.token });
    expect(read.body.status).toBe("READ");
    expect((await api("GET", "/api/notifications?status=READ", { token: student.token })).body.totalElements).toBe(1);
    expect((await api("GET", "/api/notifications?status=X", { token: student.token })).status).toBe(400);
    expect((await api("PUT", "/api/notifications/read-all", { token: student.token })).status).toBe(204);
    expect((await api("GET", "/api/notifications?status=SENT", { token: student.token })).body.totalElements).toBe(0);
  });
});

describe("conversations and messages", () => {
  it("starts one chat per pair and keeps messages and unread counts", async () => {
    const { student: a, mentor: b } = await bookedPair();
    expect((await api("POST", "/api/conversations", { token: a.token, body: { participantId: a.id } })).status).toBe(400);
    expect((await api("POST", "/api/conversations", { token: a.token, body: { participantId: crypto.randomUUID() } })).status).toBe(404);

    const created = await api("POST", "/api/conversations", { token: a.token, body: { participantId: b.id } });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ lastMessage: null, unreadCount: 0 });
    const existing = await api("POST", "/api/conversations", { token: b.token, body: { participantId: a.id } });
    expect(existing.status).toBe(200);
    expect(existing.body.id).toBe(created.body.id);
    const id = created.body.id;

    expect((await api("POST", `/api/conversations/${id}/messages`, { token: a.token, body: { content: " " } })).status).toBe(400);
    expect((await api("POST", `/api/conversations/${id}/messages`, { token: a.token, body: { content: "a".repeat(1001) } })).status).toBe(400);
    expect((await api("POST", `/api/conversations/${id}/messages`, { token: a.token, body: { content: "Hello" } })).status).toBe(201);
    await new Promise((r) => setTimeout(r, 5));
    await api("POST", `/api/conversations/${id}/messages`, { token: b.token, body: { content: "See you tomorrow" } });

    const list = await api("GET", "/api/conversations", { token: a.token });
    expect(list.body[0]).toMatchObject({ id, unreadCount: 1, lastMessage: { content: "See you tomorrow" }, with: { id: b.id, name: "Mentor User", role: "MENTOR", profileImageKey: null } });
    expect((await api("GET", "/api/conversations", { token: b.token })).body[0].with.id).toBe(a.id);
    const page = await api("GET", `/api/conversations/${id}/messages?size=1`, { token: a.token });
    expect(page.body).toMatchObject({ totalElements: 2, totalPages: 2 });
    expect(page.body.content[0].content).toBe("See you tomorrow");

    expect((await api("PUT", `/api/conversations/${id}/read`, { token: a.token })).status).toBe(204);
    expect((await api("GET", "/api/conversations", { token: a.token })).body[0].unreadCount).toBe(0);
    expect((await api("GET", "/api/conversations", { token: b.token })).body[0].unreadCount).toBe(1);
  });

  it("is closed to outsiders", async () => {
    const { student: a, mentor: b } = await bookedPair();
    const outsider = await registered("STUDENT");
    const { body: chat } = await api("POST", "/api/conversations", { token: a.token, body: { participantId: b.id } });
    expect((await api("GET", `/api/conversations/${chat.id}/messages`, { token: outsider.token })).status).toBe(403);
    expect((await api("POST", `/api/conversations/${chat.id}/messages`, { token: outsider.token, body: { content: "hi" } })).status).toBe(403);
    expect((await api("POST", `/api/conversations/${crypto.randomUUID()}/messages`, { token: a.token, body: { content: "hi" } })).status).toBe(404);
    expect((await api("GET", "/api/conversations", { token: outsider.token })).body).toEqual([]);
  });
});

describe("admin conversation view", () => {
  it("lists every chat with its people and filters by user", async () => {
    const { student, mentor } = await bookedPair();
    const { body: chat } = await startChat(student, mentor);
    await sendText(student, chat.id);
    const other = await registered("STUDENT");
    const { body: otherChat } = await startChat(mentor, other);
    const adm = await admin();

    const all = await api("GET", "/api/admin/conversations?size=100", { token: adm.token });
    expect(all.status).toBe(200);
    const ids = all.body.content.map((c: { id: string }) => c.id);
    expect(ids).toEqual(expect.arrayContaining([chat.id, otherChat.id]));

    const mine = await api("GET", `/api/admin/conversations?userId=${student.id}`, { token: adm.token });
    expect(mine.body.totalElements).toBe(1);
    const row = mine.body.content[0];
    expect(row).toMatchObject({ id: chat.id, messageCount: 1, lastMessage: { content: "Hello" } });
    expect(row.participants).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: student.id, role: "STUDENT", email: student.email }),
      expect.objectContaining({ id: mentor.id, role: "MENTOR" }),
    ]));
    expect((await api("GET", "/api/admin/conversations?userId=x", { token: adm.token })).status).toBe(400);
  });

  it("reads messages without marking them read", async () => {
    const { student, mentor } = await bookedPair();
    const { body: chat } = await startChat(student, mentor);
    await sendText(student, chat.id);
    const adm = await admin();

    const page = await api("GET", `/api/admin/conversations/${chat.id}/messages`, { token: adm.token });
    expect(page.status).toBe(200);
    expect(page.body).toMatchObject({ totalElements: 1, content: [{ content: "Hello", senderId: student.id, readAt: null }] });
    expect((await api("GET", "/api/conversations", { token: mentor.token })).body[0].unreadCount).toBe(1);
    expect((await api("GET", `/api/admin/conversations/${crypto.randomUUID()}/messages`, { token: adm.token })).status).toBe(404);
  });

  it("is for admins only", async () => {
    const { student } = await bookedPair();
    expect((await api("GET", "/api/admin/conversations")).status).toBe(401);
    expect((await api("GET", "/api/admin/conversations", { token: student.token })).status).toBe(403);
    expect((await api("GET", `/api/admin/conversations/${crypto.randomUUID()}/messages`, { token: student.token })).status).toBe(403);
  });
});

describe("student to mentor messaging", () => {
  it("is blocked without a booking or program, also for an existing chat", async () => {
    const { mentor } = await approvedMentor();
    const student = await registered("STUDENT");
    const blocked = await startChat(student, mentor);
    expect(blocked.status).toBe(403);
    expect(blocked.body.message).toBe("You can message a mentor only after booking a session with them");

    // a chat the mentor opened earlier: the student can read it but not write
    const { body: chat } = await startChat(mentor, student);
    expect((await sendText(mentor, chat.id)).status).toBe(201);
    expect((await sendText(student, chat.id)).status).toBe(403);
    expect((await api("POST", `/api/conversations/${chat.id}/attachment-upload-url`, { token: student.token, body: { contentType: "image/png" } })).status).toBe(403);
    expect((await api("GET", `/api/conversations/${chat.id}/messages`, { token: student.token })).status).toBe(200);
  });

  it("is blocked for a pending or cancelled booking", async () => {
    const pending = await bookedPair(false);
    expect((await startChat(pending.student, pending.mentor)).status).toBe(403);

    const cancelled = await bookedPair();
    await api("POST", `/api/bookings/${cancelled.bookingId}/cancel`, { token: cancelled.student.token });
    expect((await startChat(cancelled.student, cancelled.mentor)).status).toBe(403);
  });

  it("is allowed with an upcoming or completed session", async () => {
    const upcoming = await bookedPair();
    const { body: chat } = await startChat(upcoming.student, upcoming.mentor);
    expect((await sendText(upcoming.student, chat.id)).status).toBe(201);

    const done = await bookedPair();
    await env.DB.prepare("UPDATE bookings SET status = 'COMPLETED' WHERE id = ?").bind(done.bookingId).run();
    expect((await startChat(done.student, done.mentor)).status).toBe(201);
  });

  it("is allowed with an active long-term program", async () => {
    const { mentor, mentorId } = await approvedMentor();
    const student = await registered("STUDENT");
    const startDate = new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
    const { body: program } = await api("POST", "/api/programs", { token: student.token, body: { mentorId, title: "Plan", durationMonths: 6, startDate } });
    expect((await startChat(student, mentor)).status).toBe(403);
    await api("POST", `/api/programs/${program.id}/accept`, { token: mentor.token });
    expect((await startChat(student, mentor)).status).toBe(201);
  });

  it("does not limit mentors or students messaging other students", async () => {
    const { mentor } = await approvedMentor();
    const student = await registered("STUDENT");
    const other = await registered("STUDENT");
    expect((await startChat(mentor, student)).status).toBe(201);
    expect((await startChat(student, other)).status).toBe(201);
  });
});
