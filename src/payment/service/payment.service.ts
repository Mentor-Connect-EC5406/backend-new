import { recordAudit } from "../../analytic/service/audit.service";
import { ApiError, badRequest, conflict, forbidden, notFound } from "../../exception/api-error";
import { confirmBooking, createBooking } from "../../booking/service/booking.service";
import * as bookingRepo from "../../booking/repository/booking.repository";
import type { CurrentUser } from "../../config/current-user";
import type { Env } from "../../config/env";
import { bookingEmail } from "../../notification/service/booking-email.service";
import { paymentEmail } from "../../notification/service/payment-email.service";
import { toUtcBounds } from "../../util/date-range";
import { md5 } from "../../util/md5";
import { offsetOf, toPage, type Page } from "../../util/pagination";
import { nowIso } from "../../util/time";
import { newId } from "../../util/uuid";
import {
  toAdminPaymentResponse,
  toPaymentResponse,
  type AdminListPaymentsQuery,
  type AdminPaymentResponse,
  type CreatePayhereCheckoutRequest,
  type PayhereCheckoutResponse,
  type PaymentResponse,
} from "../dto/payment.dto";
import type { PaymentRow, PaymentStatus } from "../entity/payment.entity";
import * as repo from "../repository/payment.repository";

const PAYHERE_SANDBOX_URL = "https://sandbox.payhere.lk/pay/checkout";
const PAYHERE_LIVE_URL = "https://www.payhere.lk/pay/checkout";

function requirePayhereConfig(env: Env): { merchantId: string; merchantSecret: string; sandbox: boolean } {
  const merchantId = env.PAYHERE_MERCHANT_ID?.trim();
  const merchantSecret = env.PAYHERE_MERCHANT_SECRET?.trim();
  if (!merchantId || !merchantSecret) {
    throw new ApiError(
      500,
      "INTERNAL_SERVER_ERROR",
      "PayHere is not configured on the server (missing PAYHERE_MERCHANT_ID or PAYHERE_MERCHANT_SECRET)",
    );
  }
  const sandbox = env.PAYHERE_SANDBOX !== "false";
  return { merchantId, merchantSecret, sandbox };
}

export function computePayhereHash(
  merchantId: string,
  orderId: string,
  amountFormatted: string,
  currency: string,
  merchantSecret: string,
): string {
  const secretHash = md5(merchantSecret).toUpperCase();
  return md5(`${merchantId}${orderId}${amountFormatted}${currency}${secretHash}`).toUpperCase();
}

export function computePayhereNotifySig(
  merchantId: string,
  orderId: string,
  payhereAmount: string,
  payhereCurrency: string,
  statusCode: string,
  merchantSecret: string,
): string {
  const secretHash = md5(merchantSecret).toUpperCase();
  return md5(`${merchantId}${orderId}${payhereAmount}${payhereCurrency}${statusCode}${secretHash}`).toUpperCase();
}

export async function createPayhereCheckout(
  env: Env,
  user: CurrentUser,
  req: CreatePayhereCheckoutRequest,
  requestOrigin: string,
): Promise<PayhereCheckoutResponse> {
  const { merchantId, merchantSecret, sandbox } = requirePayhereConfig(env);

  let bookingId: string;
  let mentorId: string;
  let amountCents: number;
  let currency: string;
  let itemTitle: string;

  if (req.bookingId) {
    const booking = await bookingRepo.findById(env.DB, req.bookingId);
    if (!booking) throw notFound("Booking not found");
    if (booking.student_id !== user.id) throw forbidden("Not allowed for this booking");
    if (booking.status === "CANCELLED" || booking.status === "RESCHEDULED" || booking.status === "COMPLETED" || booking.status === "NO_SHOW") {
      throw conflict("This booking cannot be paid");
    }
    const alreadyPaid = await repo.findPaidByBookingId(env.DB, booking.id);
    if (alreadyPaid) throw conflict("This booking has already been paid");

    bookingId = booking.id;
    mentorId = booking.mentor_id;
    amountCents = booking.price_cents;
    currency = booking.currency || "LKR";
    itemTitle = booking.topic ? `Mentoring Session: ${booking.topic}` : "MentorConnect Mentoring Session";
  } else {
    const booking = await createBooking(env, user, { slotId: req.slotId!, topic: req.topic }, { awaitingPayment: true });
    bookingId = booking.id;
    mentorId = booking.mentorId;
    amountCents = booking.priceCents;
    currency = booking.currency || "LKR";
    itemTitle = booking.topic ? `Mentoring Session: ${booking.topic}` : `Session with ${booking.mentorName ?? "Mentor"}`;
  }

  if (amountCents <= 0) {
    throw conflict("This mentoring session is free and does not require payment");
  }

  const student = await repo.findStudentContact(env.DB, user.id);
  const paymentId = newId();
  const orderId = `MC-${paymentId.slice(0, 8).toUpperCase()}`;
  const now = nowIso();

  const row: PaymentRow = {
    id: paymentId,
    booking_id: bookingId,
    student_id: user.id,
    amount_cents: amountCents,
    currency,
    provider: "PAYHERE",
    provider_checkout_id: orderId,
    transaction_id: null,
    status: "PENDING",
    paid_at: null,
    created_at: now,
    updated_at: now,
  };
  await repo.insertPayment(env.DB, row);

  const amountFormatted = (amountCents / 100).toFixed(2);
  const hash = computePayhereHash(merchantId, orderId, amountFormatted, currency, merchantSecret);

  const fallbackFrontUrl = env.ALLOWED_ORIGINS.split(",")[0]?.trim().replace(/\/+$/, "") || "http://localhost:5173";
  const returnUrl = req.returnUrl || `${fallbackFrontUrl}/student/sessions?payment=success&orderId=${orderId}`;
  const cancelUrl = req.cancelUrl || `${fallbackFrontUrl}/student/mentors/${mentorId}?payment=cancelled`;
  const notifyUrl = `${requestOrigin.replace(/\/+$/, "")}/api/payments/payhere/notify`;

  return {
    paymentId,
    bookingId,
    checkoutUrl: sandbox ? PAYHERE_SANDBOX_URL : PAYHERE_LIVE_URL,
    sandbox,
    fields: {
      merchant_id: merchantId,
      return_url: returnUrl,
      cancel_url: cancelUrl,
      notify_url: notifyUrl,
      order_id: orderId,
      items: itemTitle.slice(0, 100),
      currency,
      amount: amountFormatted,
      first_name: student?.first_name || "Student",
      last_name: student?.last_name || "User",
      email: student?.email || "student@mentorconnect.lk",
      phone: student?.phone || "0771234567",
      address: "Colombo",
      city: "Colombo",
      country: "Sri Lanka",
      hash,
    },
  };
}

export async function handlePayhereNotify(env: Env, form: Record<string, string>): Promise<void> {
  const { merchantId, merchantSecret } = requirePayhereConfig(env);
  const orderId = form.order_id ?? "";
  const payhereAmount = form.payhere_amount ?? "";
  const payhereCurrency = form.payhere_currency ?? "";
  const statusCode = form.status_code ?? "";
  const md5sig = (form.md5sig ?? "").toUpperCase();
  const payherePaymentId = form.payment_id ?? null;

  if (!orderId || !md5sig) {
    throw badRequest("Missing PayHere notification fields");
  }

  const expectedSig = computePayhereNotifySig(
    merchantId,
    orderId,
    payhereAmount,
    payhereCurrency,
    statusCode,
    merchantSecret,
  );
  if (md5sig !== expectedSig) {
    throw forbidden("Invalid PayHere signature");
  }

  const existing = await repo.findByOrderId(env.DB, orderId);
  if (!existing) throw notFound("Payment order not found");

  const now = nowIso();
  // PayHere status codes: 2 = success, 0 = pending, -1 = canceled, -2 = failed, -3 = chargedback
  if (statusCode === "0") {
    return;
  }

  const status: PaymentStatus = statusCode === "2" ? "PAID" : "FAILED";
  const paidAt = status === "PAID" ? now : null;
  const changed = await repo.updateStatusFromPendingByOrderId(env.DB, orderId, status, payherePaymentId, paidAt, now);

  if (changed) {
    await recordAudit(env.DB, {
      userId: existing.student_id,
      service: "payment",
      action: status === "PAID" ? "PAYMENT_PAID" : "PAYMENT_FAILED",
      entityType: "PAYMENT",
      entityId: existing.id,
      metadata: { bookingId: existing.booking_id, amountCents: existing.amount_cents, statusCode },
    });
    await paymentEmail(env.DB, status, existing.id);
  }

  // a verified payment confirms the booking and creates the meeting link, the mentor does not accept it
  if (changed && status === "PAID") {
    const booking = await bookingRepo.findById(env.DB, existing.booking_id);
    if (booking?.status === "PENDING") await confirmBooking(env, booking, "PAYMENT");
  }
}

export async function getPayment(env: Env, user: CurrentUser, id: string): Promise<PaymentResponse> {
  const row = await repo.findById(env.DB, id);
  if (!row) throw notFound("Payment not found");
  if (user.role !== "ADMIN" && row.student_id !== user.id) {
    throw forbidden("Not allowed for this payment");
  }
  return toPaymentResponse(row);
}

export async function getPaymentByBooking(env: Env, user: CurrentUser, bookingId: string): Promise<PaymentResponse | null> {
  const booking = await bookingRepo.findById(env.DB, bookingId);
  if (!booking) throw notFound("Booking not found");
  if (user.role === "STUDENT" && booking.student_id !== user.id) throw forbidden("Not allowed for this booking");
  const row = await repo.findLatestByBookingId(env.DB, bookingId);
  return row ? toPaymentResponse(row) : null;
}

// every payment for the admin console, filtered on created_at
export async function listAdminPayments(env: Env, q: AdminListPaymentsQuery): Promise<Page<AdminPaymentResponse>> {
  const { fromIso, toIso } = toUtcBounds(q.from, q.to);
  const { rows, total } = await repo.listForAdmin(
    env.DB,
    { fromIso, toIso, status: q.status ?? null, userId: q.userId ?? null },
    q.size,
    offsetOf(q),
  );
  return toPage(rows.map(toAdminPaymentResponse), q, total);
}
