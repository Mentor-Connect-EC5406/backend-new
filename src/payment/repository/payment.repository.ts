import type { PaymentRow, PaymentStatus } from "../entity/payment.entity";

export async function insertPayment(db: D1Database, row: PaymentRow): Promise<void> {
  await db
    .prepare(
      `INSERT INTO payments
       (id, booking_id, student_id, amount_cents, currency, provider, provider_checkout_id, transaction_id, status, paid_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      row.id,
      row.booking_id,
      row.student_id,
      row.amount_cents,
      row.currency,
      row.provider,
      row.provider_checkout_id,
      row.transaction_id,
      row.status,
      row.paid_at,
      row.created_at,
      row.updated_at,
    )
    .run();
}

export async function findById(db: D1Database, id: string): Promise<PaymentRow | null> {
  return db.prepare("SELECT * FROM payments WHERE id = ?").bind(id).first<PaymentRow>();
}

export async function findByOrderId(db: D1Database, orderId: string): Promise<PaymentRow | null> {
  return db.prepare("SELECT * FROM payments WHERE provider_checkout_id = ?").bind(orderId).first<PaymentRow>();
}

export async function findLatestByBookingId(db: D1Database, bookingId: string): Promise<PaymentRow | null> {
  return db
    .prepare("SELECT * FROM payments WHERE booking_id = ? ORDER BY created_at DESC LIMIT 1")
    .bind(bookingId)
    .first<PaymentRow>();
}

export async function findPaidByBookingId(db: D1Database, bookingId: string): Promise<PaymentRow | null> {
  return db
    .prepare("SELECT * FROM payments WHERE booking_id = ? AND status = 'PAID' LIMIT 1")
    .bind(bookingId)
    .first<PaymentRow>();
}

export async function updateStatusFromPendingByOrderId(
  db: D1Database,
  orderId: string,
  status: PaymentStatus,
  transactionId: string | null,
  paidAt: string | null,
  updatedAt: string,
): Promise<boolean> {
  // only a PENDING payment changes, so a late or repeated notify cannot turn PAID into FAILED
  const res = await db
    .prepare(
      `UPDATE payments
       SET status = ?, transaction_id = COALESCE(?, transaction_id), paid_at = COALESCE(?, paid_at), updated_at = ?
       WHERE provider_checkout_id = ? AND status = 'PENDING'`,
    )
    .bind(status, transactionId, paidAt, updatedAt, orderId)
    .run();
  return res.meta.changes === 1;
}

export async function markRefundedById(db: D1Database, id: string, updatedAt: string): Promise<void> {
  await db
    .prepare("UPDATE payments SET status = 'REFUNDED', updated_at = ? WHERE id = ? AND status = 'PAID'")
    .bind(updatedAt, id)
    .run();
}

export type StudentContact = {
  first_name: string;
  last_name: string;
  email: string;
  phone: string | null;
};

export async function findStudentContact(db: D1Database, userId: string): Promise<StudentContact | null> {
  return db
    .prepare("SELECT first_name, last_name, email, phone FROM users WHERE id = ?")
    .bind(userId)
    .first<StudentContact>();
}

export type MentorPricing = {
  id: string;
  hourly_rate_cents: number;
  currency: string;
  name: string;
};

export async function findMentorPricing(db: D1Database, mentorId: string): Promise<MentorPricing | null> {
  return db
    .prepare(
      `SELECT m.id, m.hourly_rate_cents, m.currency, (u.first_name || ' ' || u.last_name) AS name
       FROM mentors m
       JOIN users u ON u.id = m.user_id
       WHERE m.id = ? AND m.verification_status = 'APPROVED' AND u.account_status = 'ACTIVE'`,
    )
    .bind(mentorId)
    .first<MentorPricing>();
}
