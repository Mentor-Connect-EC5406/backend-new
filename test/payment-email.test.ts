import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { computePayhereNotifySig } from "../src/payment/service/payment.service";
import { api, approvedMentor, registered } from "./helpers";

type EmailRow = { type: string; title: string; message: string; action_path: string | null };

const emails = async (userId: string) =>
  (
    await env.DB.prepare("SELECT * FROM notifications WHERE channel = 'EMAIL' AND user_id = ? AND type LIKE 'PAYMENT_%' ORDER BY created_at")
      .bind(userId)
      .all<EmailRow>()
  ).results;

async function checkout() {
  const { slotId } = await approvedMentor(650000);
  const student = await registered("STUDENT");
  const res = await api("POST", "/api/payments/payhere/checkout", { token: student.token, body: { slotId } });
  expect(res.status).toBe(201);
  return { student, paymentId: res.body.paymentId as string, bookingId: res.body.bookingId as string, fields: res.body.fields as { order_id: string; amount: string; currency: string } };
}

// PayHere posts a form with an md5sig made from the merchant secret
async function notify(fields: { order_id: string; amount: string; currency: string }, statusCode: string, sig?: string) {
  const md5sig = sig ?? computePayhereNotifySig(env.PAYHERE_MERCHANT_ID!, fields.order_id, fields.amount, fields.currency, statusCode, env.PAYHERE_MERCHANT_SECRET!);
  const body = new URLSearchParams({
    merchant_id: env.PAYHERE_MERCHANT_ID!,
    order_id: fields.order_id,
    payment_id: `ph-${crypto.randomUUID().slice(0, 8)}`,
    payhere_amount: fields.amount,
    payhere_currency: fields.currency,
    status_code: statusCode,
    md5sig,
  });
  return SELF.fetch("https://api.test/api/payments/payhere/notify", { method: "POST", body });
}

const paymentStatus = async (id: string) => (await env.DB.prepare("SELECT status FROM payments WHERE id = ?").bind(id).first<{ status: string }>())!.status;

describe("payment emails", () => {
  it("emails a receipt once when PayHere confirms the payment", async () => {
    const { student, paymentId, bookingId, fields } = await checkout();
    expect((await notify(fields, "2")).status).toBe(200);
    expect((await notify(fields, "2")).status).toBe(200);

    expect(await paymentStatus(paymentId)).toBe("PAID");
    const sent = await emails(student.id);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: "PAYMENT_SUCCEEDED", title: "Payment received", action_path: `/student/sessions/${bookingId}` });
    expect(sent[0]!.message).toContain("Amount: LKR 6,500.00");
    expect(sent[0]!.message).toContain(`Order ID: ${fields.order_id}`);
    expect(sent[0]!.message).toContain("Mentor: Mentor User");
    expect(sent[0]!.message).toContain("(Sri Lanka time)");
  });

  it("keeps a PAID payment PAID when a late failure arrives", async () => {
    const { student, paymentId, fields } = await checkout();
    await notify(fields, "2");
    await notify(fields, "-2");
    expect(await paymentStatus(paymentId)).toBe("PAID");
    expect((await emails(student.id)).map((e) => e.type)).toEqual(["PAYMENT_SUCCEEDED"]);
  });

  it("emails the student when the payment fails", async () => {
    const { student, paymentId, fields } = await checkout();
    await notify(fields, "-2");
    expect(await paymentStatus(paymentId)).toBe("FAILED");
    const [failed] = await emails(student.id);
    expect(failed).toMatchObject({ type: "PAYMENT_FAILED", title: "Your payment was not completed" });
  });

  it("sends nothing while the payment is still pending or the signature is wrong", async () => {
    const { student, paymentId, fields } = await checkout();
    await notify(fields, "0");
    expect((await notify(fields, "2", "WRONGSIGNATURE")).status).toBe(403);
    expect(await paymentStatus(paymentId)).toBe("PENDING");
    expect(await emails(student.id)).toHaveLength(0);
  });
});
