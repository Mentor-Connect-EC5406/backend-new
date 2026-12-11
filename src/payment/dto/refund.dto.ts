import { z } from "zod";
import { pageQuerySchema } from "../../util/pagination";
import type { RefundDetailRow } from "../entity/refund.entity";

export const createRefundSchema = z
  .object({
    paymentId: z.string().uuid("must be a valid UUID").optional(),
    bookingId: z.string().uuid("must be a valid UUID").optional(),
    reason: z.string({ error: "is required" }).trim().min(5, "must be at least 5 characters").max(500),
  })
  .refine((v) => Boolean(v.paymentId || v.bookingId), {
    message: "paymentId or bookingId is required",
  });

export const processRefundSchema = z.object({
  adminNote: z.string().trim().max(500).optional(),
});

export const listRefundsQuerySchema = pageQuerySchema.extend({
  status: z.enum(["PENDING", "COMPLETED", "FAILED", "REJECTED"], { error: "must be a refund status" }).optional(),
});

export type CreateRefundRequest = z.infer<typeof createRefundSchema>;
export type ProcessRefundRequest = z.infer<typeof processRefundSchema>;
export type ListRefundsQuery = z.infer<typeof listRefundsQuerySchema>;

export type RefundResponse = {
  id: string;
  paymentId: string;
  bookingId: string;
  studentId: string;
  studentName: string | null;
  studentEmail: string | null;
  amountCents: number;
  currency: string;
  reason: string | null;
  adminNote: string | null;
  status: string;
  createdAt: string;
  processedAt: string | null;
};

export const toRefundResponse = (row: RefundDetailRow): RefundResponse => ({
  id: row.id,
  paymentId: row.payment_id,
  bookingId: row.booking_id,
  studentId: row.student_id,
  studentName: row.student_name,
  studentEmail: row.student_email,
  amountCents: row.amount_cents,
  currency: row.currency,
  reason: row.reason,
  adminNote: row.admin_note,
  status: row.status,
  createdAt: row.created_at,
  processedAt: row.processed_at,
});
