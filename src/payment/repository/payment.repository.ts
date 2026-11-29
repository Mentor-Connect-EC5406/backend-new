import type { PaymentRow, PaymentStatus } from "../entity/payment.entity";

export async function insertPayment(db: D1Database, row: PaymentRow): Promise<void> {
  await db
    .prepare(
      `INSERT INTO payments
       (id, booking_id, mentor_id, student_id, order_id, amount_cents, currency, status, payhere_payment_id, status_code, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      row.id,
      row.booking_id,
      row.mentor_id,
      row.student_id,
      row.order_id,
      row.amount_cents,
      row.currency,
      row.status,
      row.payhere_payment_id,
      row.status_code,
      row.created_at,
      row.updated_at,
    )
    .run();
}

export async function findById(db: D1Database, id: string): Promise<PaymentRow | null> {
  return db.prepare("SELECT * FROM payments WHERE id = ?").bind(id).first<PaymentRow>();
}

export async function findByOrderId(db: D1Database, orderId: string): Promise<PaymentRow | null> {
  return db.prepare("SELECT * FROM payments WHERE order_id = ?").bind(orderId).first<PaymentRow>();
}

export async function updateStatusByOrderId(
  db: D1Database,
  orderId: string,
  status: PaymentStatus,
  payherePaymentId: string | null,
  statusCode: string,
  updatedAt: string,
): Promise<void> {
  await db
    .prepare(
      `UPDATE payments
       SET status = ?, payhere_payment_id = ?, status_code = ?, updated_at = ?
       WHERE order_id = ?`,
    )
    .bind(status, payherePaymentId, statusCode, updatedAt, orderId)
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
