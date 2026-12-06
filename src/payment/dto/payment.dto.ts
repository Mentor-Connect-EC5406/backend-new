import { z } from "zod";
import { adminListQuerySchema, rangeRefine } from "../../util/date-range";
import type { AdminPaymentRow, PaymentRow } from "../entity/payment.entity";

export const createPayhereCheckoutSchema = z
  .object({
    bookingId: z.string().uuid("must be a valid UUID").optional(),
    slotId: z.string().uuid("must be a valid UUID").optional(),
    topic: z.string().trim().max(200).optional(),
    returnUrl: z.string().url("must be a valid URL").optional(),
    cancelUrl: z.string().url("must be a valid URL").optional(),
  })
  .refine((v) => Boolean(v.bookingId || v.slotId), {
    message: "bookingId or slotId is required",
  });

export type CreatePayhereCheckoutRequest = z.infer<typeof createPayhereCheckoutSchema>;

export type PayhereCheckoutResponse = {
  paymentId: string;
  bookingId: string | null;
  checkoutUrl: string;
  sandbox: boolean;
  fields: {
    merchant_id: string;
    return_url: string;
    cancel_url: string;
    notify_url: string;
    order_id: string;
    items: string;
    currency: string;
    amount: string;
    first_name: string;
    last_name: string;
    email: string;
    phone: string;
    address: string;
    city: string;
    country: string;
    hash: string;
  };
};

export type PaymentResponse = {
  id: string;
  bookingId: string;
  studentId: string;
  orderId: string | null;
  amountCents: number;
  currency: string;
  provider: string;
  status: string;
  transactionId: string | null;
  paidAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export const toPaymentResponse = (row: PaymentRow): PaymentResponse => ({
  id: row.id,
  bookingId: row.booking_id,
  studentId: row.student_id,
  orderId: row.provider_checkout_id,
  amountCents: row.amount_cents,
  currency: row.currency,
  provider: row.provider,
  status: row.status,
  transactionId: row.transaction_id,
  paidAt: row.paid_at,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export const adminListPaymentsQuerySchema = adminListQuerySchema
  .extend({
    status: z.enum(["PENDING", "PAID", "FAILED", "REFUNDED"], { error: "must be PENDING, PAID, FAILED or REFUNDED" }).optional(),
  })
  .superRefine(rangeRefine);

export type AdminListPaymentsQuery = z.infer<typeof adminListPaymentsQuerySchema>;

export type AdminPaymentResponse = {
  id: string;
  bookingId: string;
  studentId: string;
  studentName: string | null;
  studentEmail: string | null;
  mentorUserId: string | null;
  mentorName: string | null;
  orderId: string | null;
  amountCents: number;
  currency: string;
  provider: string;
  transactionId: string | null;
  status: string;
  paidAt: string | null;
  createdAt: string;
  refund: { id: string; status: string; amountCents: number } | null;
};

export const toAdminPaymentResponse = (r: AdminPaymentRow): AdminPaymentResponse => ({
  id: r.id,
  bookingId: r.booking_id,
  studentId: r.student_id,
  studentName: r.student_name,
  studentEmail: r.student_email,
  mentorUserId: r.mentor_user_id,
  mentorName: r.mentor_name,
  orderId: r.provider_checkout_id,
  amountCents: r.amount_cents,
  currency: r.currency,
  provider: r.provider,
  transactionId: r.transaction_id,
  status: r.status,
  paidAt: r.paid_at,
  createdAt: r.created_at,
  refund: r.refund_id ? { id: r.refund_id, status: r.refund_status!, amountCents: r.refund_amount_cents! } : null,
});
