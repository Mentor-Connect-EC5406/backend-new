import * as repo from "../repository/notification.repository";
import { formatSessionTime } from "./booking-email.service";
import { type NewEmail, queueAll } from "./email.service";
import { formatMoney } from "./payment-email.service";

export type RefundEmailEvent = "REQUESTED" | "APPROVED" | "REJECTED";

// the student sees the refund on the session page; the admin UI has no refund page yet
const studentSession = (bookingId: string) => `/student/sessions/${bookingId}`;
const ADMIN_HOME = "/admin";

function details(r: repo.RefundEmailRow) {
  return [
    `Amount: ${formatMoney(r.amount_cents, r.currency)}`,
    ...(r.order_id ? [`Order ID: ${r.order_id}`] : []),
    ...(r.mentor_name ? [`Mentor: ${r.mentor_name}`] : []),
    ...(r.scheduled_start ? [`Session: ${formatSessionTime(r.scheduled_start)}`] : []),
  ].join("\n");
}

function emailsFor(event: RefundEmailEvent, r: repo.RefundEmailRow, adminIds: string[]): NewEmail[] {
  const toStudent = (type: string, subject: string, message: string): NewEmail => ({
    userId: r.student_id,
    type,
    subject,
    message,
    actionPath: studentSession(r.booking_id),
    dedupeKey: `${type}:${r.id}`,
  });
  const reason = r.reason ? `\nReason: ${r.reason}` : "";
  switch (event) {
    case "REQUESTED":
      return [
        toStudent("REFUND_REQUESTED", "We received your refund request", `Your refund request was received and will be reviewed by an admin.\n\n${details(r)}${reason}\n\nWe will email you when it is approved or rejected.`),
        ...adminIds.map((adminId) => ({
          userId: adminId,
          type: "REFUND_REVIEW_REQUESTED",
          subject: "New refund request to review",
          message: `${r.student_name} requested a refund.\n\n${details(r)}${reason}\n\nPlease approve or reject it in the admin dashboard.`,
          actionPath: ADMIN_HOME,
          dedupeKey: `REFUND_REVIEW_REQUESTED:${r.id}:${adminId}`,
        })),
      ];
    case "APPROVED":
      return [toStudent("REFUND_APPROVED", "Your refund is approved", `Your refund was approved.\n\n${details(r)}${r.admin_note ? `\nNote from the admin: ${r.admin_note}` : ""}\n\nThe money goes back to the card or account you paid with. How long it takes depends on PayHere and your bank.`)];
    case "REJECTED":
      return [toStudent("REFUND_REJECTED", "Your refund request was rejected", `Your refund request was not approved.\n\n${details(r)}\nReason from the admin: ${r.admin_note ?? "Not eligible under the refund policy"}\n\nIf you have questions, reply to this email.`)];
  }
}

// an email problem must never fail the refund action that triggered it
export async function refundEmail(db: D1Database, event: RefundEmailEvent, refundId: string) {
  try {
    const refund = await repo.findRefundForEmail(db, refundId);
    if (!refund) return;
    const adminIds = event === "REQUESTED" ? await repo.activeAdminIds(db) : [];
    await queueAll(db, emailsFor(event, refund, adminIds));
  } catch (err) {
    console.error(`refund email ${event} for ${refundId} not queued: ${String(err)}`);
  }
}
