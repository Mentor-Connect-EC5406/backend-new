import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { computePayhereNotifySig } from "../src/payment/service/payment.service";
import { admin, api, approvedMentor, registered, token } from "./helpers";

const MERCHANT_ID = "1200000";
const MERCHANT_SECRET = "test-payhere-secret";

function notify(orderId: string, amount: string, statusCode: string) {
  const form = new URLSearchParams({
    merchant_id: MERCHANT_ID,
    order_id: orderId,
    payment_id: `${orderId}-${statusCode}`,
    payhere_amount: amount,
    payhere_currency: "LKR",
    status_code: statusCode,
    md5sig: computePayhereNotifySig(MERCHANT_ID, orderId, amount, "LKR", statusCode, MERCHANT_SECRET),
  });
  return SELF.fetch("https://api.test/api/payments/payhere/notify", { method: "POST", body: form });
}

const colomboToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
const daysBefore = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) - n * 86400000).toISOString().slice(0, 10);

const actions = async (adminToken: string, userId: string, group?: string) => {
  const q = new URLSearchParams({ userId, size: "100", ...(group ? { group } : {}) });
  const res = await api("GET", `/api/admin/activity?${q}`, { token: adminToken });
  expect(res.status).toBe(200);
  return (res.body.content as { action: string }[]).map((a) => a.action);
};

// a paid, completed session with an approved refund
async function paidCompletedRefunded() {
  const { mentor, mentorId, admin: adm, slotId } = await approvedMentor(6000);
  const student = await registered("STUDENT", "Paying");
  const checkout = await api("POST", "/api/payments/payhere/checkout", { token: student.token, body: { slotId, topic: "CV review" } });
  expect(checkout.status).toBe(201);
  const bookingId: string = checkout.body.bookingId;
  expect((await notify(checkout.body.fields.order_id, checkout.body.fields.amount, "2")).status).toBe(200);

  await env.DB.prepare("UPDATE bookings SET scheduled_start = ? WHERE id = ?").bind(new Date(Date.now() - 60_000).toISOString(), bookingId).run();
  const done = await api("POST", `/api/bookings/${bookingId}/session/complete`, { token: mentor.token, body: { notes: "Reviewed the CV together" } });
  expect(done.status).toBe(200);

  const refund = await api("POST", "/api/refunds", { token: student.token, body: { bookingId, reason: "Mentor joined late" } });
  expect(refund.status).toBe(201);
  return { mentor, mentorId, adm, student, bookingId, paymentId: checkout.body.paymentId as string, refundId: refund.body.id as string };
}

describe("sign-in log", () => {
  it("counts one LOGIN per token session with ip and user agent", async () => {
    const student = await registered("STUDENT");
    const adm = await admin();
    const headers = { Authorization: `Bearer ${student.token}`, "User-Agent": "Mozilla/5.0 (Windows NT 10.0) Chrome/130", "CF-Connecting-IP": "203.0.113.7" };
    for (let i = 0; i < 3; i++) expect((await SELF.fetch("https://api.test/api/users/me", { headers })).status).toBe(200);
    expect((await api("GET", "/api/notifications", { token: student.token })).status).toBe(200);

    let detail = await api("GET", `/api/admin/users/${student.id}`, { token: adm.token });
    expect(detail.body.loginCount).toBe(1);
    expect(detail.body.lastLoginAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

    const logins = await api("GET", `/api/admin/activity?group=LOGIN&userId=${student.id}`, { token: adm.token });
    expect(logins.body.totalElements).toBe(1);
    expect(logins.body.content[0]).toMatchObject({
      userId: student.id,
      userName: "Test User",
      userEmail: student.email,
      role: "STUDENT",
      action: "LOGIN",
      metadata: { ip: "203.0.113.7", userAgent: "Mozilla/5.0 (Windows NT 10.0) Chrome/130" },
    });

    // a refreshed token keeps the sid, a new sign-in has a new one
    const sub = student.id;
    const email = student.email;
    const first = await token({ sub, email, sid: "session-a", iat: Math.floor(Date.now() / 1000) - 10 });
    const refreshed = await token({ sub, email, sid: "session-a" });
    const second = await token({ sub, email, sid: "session-b" });
    for (const t of [first, refreshed, first, second, second]) await api("GET", "/api/users/me", { token: t });
    detail = await api("GET", `/api/admin/users/${student.id}`, { token: adm.token });
    expect(detail.body.loginCount).toBe(3);

    const users = await api("GET", "/api/users?role=STUDENT&size=100", { token: adm.token });
    const row = users.body.content.find((u: { id: string }) => u.id === student.id);
    expect(row.lastLoginAt).toBe(detail.body.lastLoginAt);
  });

  it("does not log a suspended account", async () => {
    const student = await registered("STUDENT");
    const adm = await admin();
    expect((await api("PUT", `/api/users/${student.id}/status`, { token: adm.token, body: { accountStatus: "SUSPENDED" } })).status).toBe(200);
    const fresh = await token({ sub: student.id, email: student.email, sid: "after-suspend" });
    expect((await api("GET", "/api/users/me", { token: fresh })).status).toBe(403);
    expect(await actions(adm.token, student.id, "LOGIN")).toEqual([]);
    expect(await actions(adm.token, student.id, "ACCOUNT")).toEqual(["ACCOUNT_SUSPENDED", "REGISTER"]);

    // setting the same status twice is logged once
    await api("PUT", `/api/users/${student.id}/status`, { token: adm.token, body: { accountStatus: "SUSPENDED" } });
    await api("PUT", `/api/users/${student.id}/status`, { token: adm.token, body: { accountStatus: "ACTIVE" } });
    expect(await actions(adm.token, student.id, "ACCOUNT")).toEqual(["ACCOUNT_REACTIVATED", "ACCOUNT_SUSPENDED", "REGISTER"]);
  });
});

describe("admin console end to end", () => {
  it("shows the booking, payment, refund and activity of a paid session", async () => {
    const { mentor, mentorId, adm, student, bookingId, paymentId, refundId } = await paidCompletedRefunded();

    // the refund list names the student
    const refunds = await api("GET", "/api/refunds?status=PENDING&size=100", { token: adm.token });
    expect(refunds.body.content.find((r: { id: string }) => r.id === refundId)).toMatchObject({
      studentId: student.id,
      studentName: "Paying User",
      studentEmail: student.email,
    });
    const approved = await api("POST", `/api/refunds/${refundId}/approve`, { token: adm.token, body: { adminNote: "Refunded in PayHere" } });
    expect(approved.status).toBe(200);
    expect(approved.body.studentName).toBe("Paying User");

    const bookings = await api("GET", `/api/admin/bookings?userId=${student.id}`, { token: adm.token });
    expect(bookings.status).toBe(200);
    expect(bookings.body.totalElements).toBe(1);
    const b = bookings.body.content[0];
    expect(b).toMatchObject({
      id: bookingId,
      studentId: student.id,
      studentName: "Paying User",
      studentEmail: student.email,
      mentorId,
      mentorUserId: mentor.id,
      mentorName: "Mentor User",
      mentorEmail: mentor.email,
      topic: "CV review",
      status: "COMPLETED",
      priceCents: 6000,
      meetingProvider: null,
      paymentStatus: "REFUNDED",
    });
    expect(b.actualEnd).not.toBeNull();
    // the mentor's current link whatever the status, and the notes
    expect(b).toMatchObject({ meetingUrl: null, sessionNotes: "Reviewed the CV together" });
    await api("PUT", "/api/mentors/me/meeting-link", { token: mentor.token, body: { meetingUrl: "https://zoom.us/j/42" } });
    expect((await api("GET", `/api/admin/bookings?userId=${student.id}`, { token: adm.token })).body.content[0].meetingUrl).toBe("https://zoom.us/j/42");
    // the mentor side finds the same booking
    expect((await api("GET", `/api/admin/bookings?userId=${mentor.id}`, { token: adm.token })).body.content[0].id).toBe(bookingId);

    const payments = await api("GET", `/api/admin/payments?userId=${student.id}`, { token: adm.token });
    expect(payments.body.content).toHaveLength(1);
    expect(payments.body.content[0]).toMatchObject({
      id: paymentId,
      bookingId,
      studentName: "Paying User",
      studentEmail: student.email,
      mentorName: "Mentor User",
      amountCents: 6000,
      provider: "PAYHERE",
      status: "REFUNDED",
      refund: { id: refundId, status: "COMPLETED", amountCents: 6000 },
    });
    expect(payments.body.content[0].paidAt).not.toBeNull();
    expect((await api("GET", `/api/admin/payments?userId=${mentor.id}&status=REFUNDED`, { token: adm.token })).body.totalElements).toBe(1);
    expect((await api("GET", `/api/admin/payments?userId=${mentor.id}&status=PAID`, { token: adm.token })).body.totalElements).toBe(0);

    expect(await actions(adm.token, student.id, "BOOKING")).toEqual(["BOOKING_CREATED"]);
    // the mentor marks the session done
    expect(await actions(adm.token, mentor.id, "BOOKING")).toContain("SESSION_COMPLETED");
    expect(await actions(adm.token, student.id, "PAYMENT")).toEqual(["REFUND_APPROVED", "REFUND_REQUESTED", "PAYMENT_PAID"]);
    expect(await actions(adm.token, mentor.id, "ACCOUNT")).toEqual(["VERIFICATION_APPROVED", "VERIFICATION_SUBMITTED", "REGISTER"]);

    const studentDetail = await api("GET", `/api/admin/users/${student.id}`, { token: adm.token });
    expect(studentDetail.status).toBe(200);
    expect(studentDetail.body).toMatchObject({
      id: student.id,
      role: "STUDENT",
      mentor: null,
      student: { university: null, interests: null },
      // the refunded payment is no longer counted as spent
      stats: { bookings: 1, completedSessions: 1, cancelledBookings: 0, noShows: 0, amountCents: 0 },
    });

    const mentorDetail = await api("GET", `/api/admin/users/${mentor.id}`, { token: adm.token });
    expect(mentorDetail.body).toMatchObject({
      role: "MENTOR",
      student: null,
      mentor: { id: mentorId, title: "Engineer", hourlyRateCents: 6000, verificationStatus: "APPROVED", meetingUrl: "https://zoom.us/j/42" },
      stats: { bookings: 1, completedSessions: 1 },
    });
  });

  it("logs accept, decline, cancel and reschedule", async () => {
    const { mentor, admin: adm, slotId } = await approvedMentor();
    const student = await registered("STUDENT");
    const first = await api("POST", "/api/bookings", { token: student.token, body: { slotId } });
    expect((await api("POST", `/api/bookings/${first.body.id}/decline`, { token: mentor.token })).status).toBe(200);
    const second = await api("POST", "/api/bookings", { token: student.token, body: { slotId } });
    expect((await api("POST", `/api/bookings/${second.body.id}/accept`, { token: mentor.token })).status).toBe(200);
    expect((await api("POST", `/api/bookings/${second.body.id}/cancel`, { token: student.token, body: { reason: "Exam" } })).status).toBe(200);

    expect(await actions(adm.token, mentor.id, "BOOKING")).toEqual(["BOOKING_ACCEPTED", "BOOKING_DECLINED"]);
    expect(await actions(adm.token, student.id, "BOOKING")).toEqual(["BOOKING_CANCELLED", "BOOKING_CREATED", "BOOKING_CREATED"]);

    const cancelled = await api("GET", `/api/admin/bookings?userId=${student.id}&status=CANCELLED`, { token: adm.token });
    expect(cancelled.body.content.map((b: { cancellationReason: string }) => b.cancellationReason).sort()).toEqual(["Declined by the mentor", "Exam"]);
    expect(cancelled.body.content[0].paymentStatus).toBeNull();
  });
});

describe("GET /api/admin/analytics", () => {
  it("counts the range in buckets with top mentors", async () => {
    const { mentorId, adm } = await paidCompletedRefunded();
    const today = colomboToday();
    const from = daysBefore(today, 6);

    const res = await api("GET", `/api/admin/analytics?from=${from}&to=${today}&interval=DAY`, { token: adm.token });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ interval: "DAY", from, to: today, currency: "LKR" });
    expect(res.body.series).toHaveLength(7);
    expect(res.body.series[0].period).toBe(from);
    expect(res.body.series[6].period).toBe(today);

    const t = res.body.totals;
    expect(t.students).toBeGreaterThanOrEqual(1);
    expect(t.approvedMentors).toBeGreaterThanOrEqual(1);
    expect(t.completedSessions).toBeGreaterThanOrEqual(1);
    expect(t.refundedCents).toBeGreaterThanOrEqual(0);
    expect(t.logins).toBeGreaterThanOrEqual(1);
    expect(t.activeUsers).toBeGreaterThanOrEqual(1);
    const sum = (k: string) => res.body.series.reduce((n: number, p: Record<string, number>) => n + p[k]!, 0);
    expect(sum("logins")).toBe(t.logins);
    expect(sum("bookings")).toBe(t.bookings);
    expect(res.body.topMentors.some((m: { mentorId: string }) => m.mentorId === mentorId)).toBe(true);
    expect(res.body.topMentors.length).toBeLessThanOrEqual(5);

    const week = await api("GET", `/api/admin/analytics?from=${daysBefore(today, 89)}&to=${today}&interval=WEEK`, { token: adm.token });
    expect(week.status).toBe(200);
    for (const p of week.body.series) expect(new Date(`${p.period}T00:00:00Z`).getUTCDay()).toBe(1);
    const month = await api("GET", `/api/admin/analytics?from=2026-01-15&to=2026-03-02&interval=MONTH`, { token: adm.token });
    expect(month.body.series.map((p: { period: string }) => p.period)).toEqual(["2026-01-01", "2026-02-01", "2026-03-01"]);

    // no range is the last 30 days
    expect((await api("GET", "/api/admin/analytics", { token: adm.token })).body.series).toHaveLength(30);
  });

  it("validates the query and the role", async () => {
    const adm = await admin();
    const student = await registered("STUDENT");
    for (const q of ["interval=YEAR", "from=2026-02-30", "from=2026-05-01&to=2026-04-01", "from=2020-01-01&to=2026-01-01&interval=DAY"]) {
      const res = await api("GET", `/api/admin/analytics?${q}`, { token: adm.token });
      expect(res.status, q).toBe(400);
      expect(res.body.fieldErrors.length).toBeGreaterThan(0);
    }
    for (const path of ["/api/admin/analytics", "/api/admin/bookings", "/api/admin/payments", "/api/admin/activity", `/api/admin/users/${student.id}`]) {
      expect((await api("GET", path, { token: student.token })).status, path).toBe(403);
      expect((await api("GET", path)).status, path).toBe(401);
    }
  });
});

describe("admin lists", () => {
  it("filter by date and reject bad filters", async () => {
    const adm = await admin();
    expect((await api("GET", `/api/admin/users/${crypto.randomUUID()}`, { token: adm.token })).status).toBe(404);
    for (const path of [
      "/api/admin/bookings?status=DONE",
      "/api/admin/bookings?userId=abc",
      "/api/admin/payments?status=PAIDX",
      "/api/admin/payments?size=101",
      "/api/admin/activity?group=OTHER",
      "/api/admin/activity?from=2026-13-01",
    ]) {
      expect((await api("GET", path, { token: adm.token })).status, path).toBe(400);
    }
    // far past days hold nothing
    for (const path of ["/api/admin/bookings", "/api/admin/payments", "/api/admin/activity"]) {
      const res = await api("GET", `${path}?from=2000-01-01&to=2000-01-31&size=100`, { token: adm.token });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ content: [], page: 0, size: 100, totalElements: 0, totalPages: 0 });
    }
  });
});
