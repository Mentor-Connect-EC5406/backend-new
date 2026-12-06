export type PaymentStatus = "PENDING" | "PAID" | "FAILED" | "REFUNDED";

export type PaymentRow = {
  id: string;
  booking_id: string;
  student_id: string;
  amount_cents: number;
  currency: string;
  provider: string;
  provider_checkout_id: string | null;
  transaction_id: string | null;
  status: PaymentStatus;
  paid_at: string | null;
  created_at: string;
  updated_at: string;
};
