import { recordAudit } from "../../analytic/service/audit.service";
import { conflict, forbidden, notFound } from "../../exception/api-error";
import { createNotification } from "../../notification/service/notification.service";
import { refundEmail } from "../../notification/service/refund-email.service";
import { offsetOf, toPage, type Page } from "../../util/pagination";
import { nowIso } from "../../util/time";
import { newId } from "../../util/uuid";
import type { CurrentUser } from "../../config/current-user";
import type { Env } from "../../config/env";
import * as bookingRepo from "../../booking/repository/booking.repository";
import * as rescheduleRepo from "../../booking/repository/reschedule-request.repository";
import * as paymentRepo from "../repository/payment.repository";
import * as repo from "../repository/refund.repository";
import {
  toRefundResponse,
  type CreateRefundRequest,
  type ListRefundsQuery,
  type ProcessRefundRequest,
  type RefundResponse,
} from "../dto/refund.dto";

export async function requestRefund(env: Env, user: CurrentUser, req: CreateRefundRequest): Promise<RefundResponse> {
  const payment = req.paymentId
    ? await paymentRepo.findById(env.DB, req.paymentId)
    : await paymentRepo.findLatestByBookingId(env.DB, req.bookingId!);

  if (!payment) throw notFound("Payment not found");
  if (payment.student_id !== user.id) throw forbidden("Not allowed for this payment");
  if (payment.status !== "PAID") throw conflict("Only paid payments can be refunded");

  const existing = await repo.findActiveByPaymentId(env.DB, payment.id);
  if (existing) throw conflict("A refund has already been requested or completed for this payment");

  const id = newId();
  const now = nowIso();
  await repo.insertRefund(env.DB, {
    id,
    payment_id: payment.id,
    amount_cents: payment.amount_cents,
    reason: req.reason,
    admin_note: null,
    status: "PENDING",
    created_at: now,
    processed_at: null,
  });
  await recordAudit(env.DB, {
    userId: user.id,
    service: "payment",
    action: "REFUND_REQUESTED",
    entityType: "REFUND",
    entityId: id,
    metadata: { paymentId: payment.id, amountCents: payment.amount_cents },
  });

  await createNotification(env.DB, {
    userId: user.id,
    type: "REFUND_REQUESTED",
    title: "Refund requested",
    message: `Your refund request for order ${payment.provider_checkout_id ?? payment.id} is pending review`,
  });
  await refundEmail(env.DB, "REQUESTED", id);

  return toRefundResponse((await repo.findDetailById(env.DB, id))!);
}

export async function listRefunds(env: Env, user: CurrentUser, q: ListRefundsQuery): Promise<Page<RefundResponse>> {
  const studentId = user.role === "ADMIN" ? null : user.id;
  const { rows, total } = await repo.listRefunds(env.DB, studentId, q.status ?? null, q.size, offsetOf(q));
  return toPage(rows.map(toRefundResponse), q, total);
}

export async function getRefundByBooking(env: Env, user: CurrentUser, bookingId: string): Promise<RefundResponse | null> {
  const row = await repo.findLatestByBookingId(env.DB, bookingId);
  if (!row) return null;
  if (user.role !== "ADMIN" && row.student_id !== user.id) throw forbidden("Not allowed for this refund");
  return toRefundResponse(row);
}

export async function approveRefund(
  env: Env,
  admin: CurrentUser,
  id: string,
  req: ProcessRefundRequest,
): Promise<RefundResponse> {
  const existing = await repo.findDetailById(env.DB, id);
  if (!existing) throw notFound("Refund not found");
  if (existing.status !== "PENDING") throw conflict("Refund is not PENDING");

  const now = nowIso();
  const updated = await repo.updateStatusFromPending(env.DB, id, "COMPLETED", req.adminNote ?? null, now);
  if (!updated) throw conflict("Refund is not PENDING");

  await paymentRepo.markRefundedById(env.DB, existing.payment_id, now);
  const booking = await bookingRepo.findById(env.DB, existing.booking_id);
  if (booking && (booking.status === "PENDING" || booking.status === "CONFIRMED")) {
    await bookingRepo.cancel(env.DB, booking, "Refund approved", now);
    await rescheduleRepo.resolveOpen(env.DB, booking.id, "CANCELLED", now);
  }
  await recordAudit(env.DB, {
    userId: existing.student_id,
    service: "payment",
    action: "REFUND_APPROVED",
    entityType: "REFUND",
    entityId: id,
    metadata: { by: admin.id, paymentId: existing.payment_id, amountCents: existing.amount_cents },
  });
  await createNotification(env.DB, {
    userId: existing.student_id,
    type: "REFUND_PROCESSED",
    title: "Refund approved & processed",
    message: `Your refund of ${existing.currency} ${(existing.amount_cents / 100).toFixed(2)} has been approved`,
  });
  await refundEmail(env.DB, "APPROVED", id);

  return toRefundResponse((await repo.findDetailById(env.DB, id))!);
}

export async function rejectRefund(
  env: Env,
  admin: CurrentUser,
  id: string,
  req: ProcessRefundRequest,
): Promise<RefundResponse> {
  const existing = await repo.findDetailById(env.DB, id);
  if (!existing) throw notFound("Refund not found");
  if (existing.status !== "PENDING") throw conflict("Refund is not PENDING");

  const now = nowIso();
  const updated = await repo.updateStatusFromPending(env.DB, id, "REJECTED", req.adminNote ?? null, now);
  if (!updated) throw conflict("Refund is not PENDING");
  await recordAudit(env.DB, {
    userId: existing.student_id,
    service: "payment",
    action: "REFUND_REJECTED",
    entityType: "REFUND",
    entityId: id,
    metadata: { by: admin.id, paymentId: existing.payment_id },
  });

  await createNotification(env.DB, {
    userId: existing.student_id,
    type: "REFUND_REJECTED",
    title: "Refund rejected",
    message: req.adminNote
      ? `Your refund request was rejected: ${req.adminNote}`
      : "Your refund request was rejected after policy review",
  });
  await refundEmail(env.DB, "REJECTED", id);

  return toRefundResponse((await repo.findDetailById(env.DB, id))!);
}
