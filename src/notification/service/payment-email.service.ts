import * as repo from "../repository/notification.repository";
import { formatSessionTime } from "./booking-email.service";
import { queueAll } from "./email.service";

// "LKR 6,000.00"
export const formatMoney = (cents: number, currency: string) =>
  `${currency} ${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// PayHere notify result for the student; an email problem must never fail the webhook
export async function paymentEmail(db: D1Database, status: "PAID" | "FAILED", paymentId: string) {
  try {
    const p = await repo.findPaymentForEmail(db, paymentId);
    if (!p) return;
    const lines = [
      `Amount: ${formatMoney(p.amount_cents, p.currency)}`,
      ...(p.provider_checkout_id ? [`Order ID: ${p.provider_checkout_id}`] : []),
      ...(p.mentor_name ? [`Mentor: ${p.mentor_name}`] : []),
      ...(p.scheduled_start ? [`Session: ${formatSessionTime(p.scheduled_start)}`] : []),
    ].join("\n");
    const actionPath = p.booking_id ? `/student/sessions/${p.booking_id}` : p.mentor_id ? `/student/mentors/${p.mentor_id}` : "/student/sessions";

    await queueAll(db, [
      status === "PAID"
        ? {
            userId: p.student_id,
            type: "PAYMENT_SUCCEEDED",
            subject: "Payment received",
            message: `We received your payment. Thank you!\n\n${lines}\n\nKeep this email as your receipt.`,
            actionPath,
            dedupeKey: `PAYMENT_SUCCEEDED:${p.id}`,
          }
        : {
            userId: p.student_id,
            type: "PAYMENT_FAILED",
            subject: "Your payment was not completed",
            message: `Your payment did not go through, so you were not charged.\n\n${lines}\n\nPlease try again or use another card.`,
            actionPath,
            dedupeKey: `PAYMENT_FAILED:${p.id}`,
          },
    ]);
  } catch (err) {
    console.error(`payment email ${status} for ${paymentId} not queued: ${String(err)}`);
  }
}
