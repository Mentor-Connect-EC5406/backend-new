export type RefundStatus = "PENDING" | "COMPLETED" | "FAILED" | "REJECTED";

export type RefundRow = {
  id: string;
  payment_id: string;
  amount_cents: number;
  reason: string | null;
  admin_note: string | null;
  status: RefundStatus;
  created_at: string;
  processed_at: string | null;
};

export type RefundDetailRow = RefundRow & {
  booking_id: string;
  student_id: string;
  currency: string;
  student_name: string | null;
  student_email: string | null;
};
