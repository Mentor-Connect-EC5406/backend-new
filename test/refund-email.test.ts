import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { computePayhereNotifySig } from "../src/payment/service/payment.service";
import { admin, api, approvedMentor, registered } from "./helpers";

type EmailRow = { type: string; title: string; message: string; action_path: string | null };

const emails = async (userId: string, typePrefix: string) =>
  (
    await env.DB.prepare("SELECT * FROM notifications WHERE channel = 'EMAIL' AND user_id = ? AND type LIKE ? ORDER BY created_at")
      .bind(userId, `${typePrefix}%`)
      .all<EmailRow>()
  ).results;

// a student who booked and paid through PayHere
async function paid() {
  const { slotId } = await approvedMentor(650000);
  const student = await registered("STUDENT", "Nimal");
  const res = await api("POST", "/api/payments/payhere/checkout", { token: student.token, body: { slotId } });
  expect(res.status).toBe(201);
  const f = res.body.fields as { order_id: string; amount: string; currency: string };
  const md5sig = computePayhereNotifySig(env.PAYHERE_MERCHANT_ID!, f.order_id, f.amount, f.currency, "2", env.PAYHERE_MERCHANT_SECRET!);
  const body = new URLSearchParams({ order_id: f.order_id, payment_id: `ph-${crypto.randomUUID().slice(0, 8)}`, payhere_amount: f.amount, payhere_currency: f.currency, status_code: "2", md5sig });
  expect((await SELF.fetch("https://api.test/api/payments/payhere/notify", { method: "POST", body })).status).toBe(200);
  return { student, bookingId: res.body.bookingId as string, orderId: f.order_id };
}

async function requested() {
  const p = await paid();
  const res = await api("POST", "/api/refunds", { token: p.student.token, body: { bookingId: p.bookingId, reason: "I cannot attend the session" } });
  expect(res.status).toBe(201);
  return { ...p, refundId: res.body.id as string };
}

describe("refund emails", () => {
  it("sends the booking confirmed email when PayHere confirms a paid booking", async () => {
    const { student, bookingId } = await paid();
    const [confirmed] = await emails(student.id, "BOOKING_CONFIRMED");
    expect(confirmed).toMatchObject({ title: "Your session is confirmed", action_path: `/student/sessions/${bookingId}` });
    expect(confirmed!.message).toContain("Meeting link: https://meet.jit.si/mentorconnect-");
  });

  it("acknowledges the request to the student and asks every active admin to review", async () => {
    const adm = await admin();
    const { student, bookingId, orderId } = await requested();
    const [ack] = await emails(student.id, "REFUND_");
    expect(ack).toMatchObject({ type: "REFUND_REQUESTED", title: "We received your refund request", action_path: `/student/sessions/${bookingId}` });
    expect(ack!.message).toContain("Amount: LKR 6,500.00");
    expect(ack!.message).toContain(`Order ID: ${orderId}`);
    expect(ack!.message).toContain("Reason: I cannot attend the session");
    const [review] = await emails(adm.id, "REFUND_");
    expect(review).toMatchObject({ type: "REFUND_REVIEW_REQUESTED", action_path: "/admin" });
    expect(review!.message).toContain("Nimal User requested a refund");
  });

  it("emails the student when the refund is approved", async () => {
    const { student, refundId } = await requested();
    const adm = await admin();
    expect((await api("POST", `/api/refunds/${refundId}/approve`, { token: adm.token, body: { adminNote: "Cancelled in time" } })).status).toBe(200);
    const approved = (await emails(student.id, "REFUND_")).find((e) => e.type === "REFUND_APPROVED");
    expect(approved).toMatchObject({ title: "Your refund is approved" });
    expect(approved!.message).toContain("Note from the admin: Cancelled in time");
  });

  it("emails the student the reason when the refund is rejected, once", async () => {
    const { student, refundId } = await requested();
    const adm = await admin();
    expect((await api("POST", `/api/refunds/${refundId}/reject`, { token: adm.token, body: { adminNote: "The session already happened" } })).status).toBe(200);
    expect((await api("POST", `/api/refunds/${refundId}/reject`, { token: adm.token, body: {} })).status).toBe(409);
    const rejected = (await emails(student.id, "REFUND_")).filter((e) => e.type === "REFUND_REJECTED");
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.message).toContain("Reason from the admin: The session already happened");
  });
});
