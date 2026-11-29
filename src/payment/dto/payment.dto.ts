import { z } from "zod";
import type { PaymentRow } from "../entity/payment.entity";

export const createPayhereCheckoutSchema = z
  .object({
    bookingId: z.string().uuid("must be a valid UUID").optional(),
    slotId: z.string().uuid("must be a valid UUID").optional(),
    mentorId: z.string().uuid("must be a valid UUID").optional(),
    topic: z.string().trim().max(200).optional(),
    returnUrl: z.string().url("must be a valid URL").optional(),
    cancelUrl: z.string().url("must be a valid URL").optional(),
  })
  .refine((v) => Boolean(v.bookingId || v.slotId || v.mentorId), {
    message: "bookingId, slotId, or mentorId is required",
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
  bookingId: string | null;
  mentorId: string;
  studentId: string;
  orderId: string;
  amountCents: number;
  currency: string;
  status: string;
  payherePaymentId: string | null;
  createdAt: string;
  updatedAt: string;
};

export const toPaymentResponse = (row: PaymentRow): PaymentResponse => ({
  id: row.id,
  bookingId: row.booking_id,
  mentorId: row.mentor_id,
  studentId: row.student_id,
  orderId: row.order_id,
  amountCents: row.amount_cents,
  currency: row.currency,
  status: row.status,
  payherePaymentId: row.payhere_payment_id,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});
