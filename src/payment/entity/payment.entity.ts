export type PaymentStatus = "PENDING" | "PAID" | "FAILED" | "CANCELLED";

export type PaymentRow = {
  id: string;
  booking_id: string | null;
  mentor_id: string;
  student_id: string;
  order_id: string;
  amount_cents: number;
  currency: string;
  status: PaymentStatus;
  payhere_payment_id: string | null;
  status_code: string | null;
  created_at: string;
  updated_at: string;
};
