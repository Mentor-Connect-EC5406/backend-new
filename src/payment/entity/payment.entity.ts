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

// a payment for the admin console with both people and the latest refund
export type AdminPaymentRow = PaymentRow & {
  student_name: string | null;
  student_email: string | null;
  mentor_user_id: string | null;
  mentor_name: string | null;
  refund_id: string | null;
  refund_status: "PENDING" | "COMPLETED" | "FAILED" | "REJECTED" | null;
  refund_amount_cents: number | null;
};
