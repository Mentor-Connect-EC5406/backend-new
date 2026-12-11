import type { EmailOutboxRow, NotificationRow } from "../entity/notification.entity";

export const insertNotification = (db: D1Database, n: NotificationRow) =>
  db
    .prepare(
      `INSERT INTO notifications (id, user_id, type, title, message, channel, status, retry_count, scheduled_at, sent_at, read_at, created_at, dedupe_key, booking_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`,
    )
    .bind(
      n.id, n.user_id, n.type, n.title, n.message, n.channel, n.status,
      n.retry_count, n.scheduled_at, n.sent_at, n.read_at, n.created_at, n.dedupe_key ?? null, n.booking_id ?? null,
    )
    .run();

export async function listForUser(db: D1Database, userId: string, status: string | null, limit: number, offset: number) {
  const [rows, count] = await db.batch([
    db
      .prepare(
        `SELECT * FROM notifications WHERE user_id = ?1 AND channel = 'IN_APP' AND (?2 IS NULL OR status = ?2)
         ORDER BY created_at DESC LIMIT ?3 OFFSET ?4`,
      )
      .bind(userId, status, limit, offset),
    db
      .prepare("SELECT COUNT(*) AS total FROM notifications WHERE user_id = ?1 AND channel = 'IN_APP' AND (?2 IS NULL OR status = ?2)")
      .bind(userId, status),
  ]);
  return {
    rows: rows!.results as NotificationRow[],
    total: (count!.results[0] as { total: number }).total,
  };
}

export const findForUser = (db: D1Database, id: string, userId: string) =>
  db
    .prepare("SELECT * FROM notifications WHERE id = ? AND user_id = ? AND channel = 'IN_APP'")
    .bind(id, userId)
    .first<NotificationRow>();

export const markRead = (db: D1Database, id: string, now: string) =>
  db
    .prepare("UPDATE notifications SET status = 'READ', read_at = COALESCE(read_at, ?) WHERE id = ?")
    .bind(now, id)
    .run();

export const markAllRead = (db: D1Database, userId: string, now: string) =>
  db
    .prepare("UPDATE notifications SET status = 'READ', read_at = ? WHERE user_id = ? AND channel = 'IN_APP' AND read_at IS NULL")
    .bind(now, userId)
    .run();

// email outbox; returns false when the dedupe key was already queued
export async function insertEmail(db: D1Database, n: NotificationRow): Promise<boolean> {
  const res = await db
    .prepare(
      `INSERT INTO notifications (id, user_id, type, title, message, channel, status, retry_count, dedupe_key, action_path, created_at)
       VALUES (?, ?, ?, ?, ?, 'EMAIL', 'PENDING', 0, ?, ?, ?)
       ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`,
    )
    .bind(n.id, n.user_id, n.type, n.title, n.message, n.dedupe_key ?? null, n.action_path ?? null, n.created_at)
    .run();
  return res.meta.changes === 1;
}

export async function findDueEmails(db: D1Database, now: string, limit: number) {
  const { results } = await db
    .prepare(
      `SELECT n.*, u.email, u.first_name FROM notifications n LEFT JOIN users u ON u.id = n.user_id
       WHERE n.channel = 'EMAIL' AND n.status = 'PENDING' AND (n.scheduled_at IS NULL OR n.scheduled_at <= ?1)
       ORDER BY n.created_at LIMIT ?2`,
    )
    .bind(now, limit)
    .all<EmailOutboxRow>();
  return results;
}

// takes the row for this run, so an overlapping cron run skips it; the lease ends at leaseUntil
export async function claimEmail(db: D1Database, id: string, now: string, leaseUntil: string): Promise<boolean> {
  const res = await db
    .prepare(
      `UPDATE notifications SET scheduled_at = ?3
       WHERE id = ?1 AND channel = 'EMAIL' AND status = 'PENDING' AND (scheduled_at IS NULL OR scheduled_at <= ?2)`,
    )
    .bind(id, now, leaseUntil)
    .run();
  return res.meta.changes === 1;
}

export const markEmailSent = (db: D1Database, id: string, now: string) =>
  db.prepare("UPDATE notifications SET status = 'SENT', sent_at = ?, last_error = NULL WHERE id = ?").bind(now, id).run();

// retryAt null marks the email FAILED
export const markEmailError = (db: D1Database, id: string, retryCount: number, retryAt: string | null, error: string) =>
  db
    .prepare(
      `UPDATE notifications SET retry_count = ?2, scheduled_at = ?3, last_error = ?4,
         status = CASE WHEN ?3 IS NULL THEN 'FAILED' ELSE 'PENDING' END
       WHERE id = ?1`,
    )
    .bind(id, retryCount, retryAt, error)
    .run();

// recipients for admin emails
export async function activeAdminIds(db: D1Database): Promise<string[]> {
  const { results } = await db
    .prepare("SELECT id FROM users WHERE role = 'ADMIN' AND account_status = 'ACTIVE'")
    .all<{ id: string }>();
  return results.map((r) => r.id);
}

export const findMentorUser = (db: D1Database, mentorId: string) =>
  db
    .prepare("SELECT u.id, u.first_name, u.last_name FROM mentors m JOIN users u ON u.id = m.user_id WHERE m.id = ?")
    .bind(mentorId)
    .first<{ id: string; first_name: string; last_name: string }>();

export type BookingEmailRow = {
  id: string;
  status: string;
  scheduled_start: string;
  topic: string | null;
  cancellation_reason: string | null;
  student_id: string;
  student_name: string;
  mentor_user_id: string;
  mentor_name: string;
  // the mentor's current link
  meeting_url: string | null;
  // 1 when CONFIRMED, the latest payment (if any) PAID and the session not over
  link_open: number;
};

// CONFIRMED, latest payment (if any) PAID, session not finished or cancelled
const LINK_OPEN = `b.status = 'CONFIRMED'
  AND COALESCE((SELECT p.status FROM payments p WHERE p.booking_id = b.id ORDER BY p.created_at DESC LIMIT 1), 'PAID') = 'PAID'
  AND EXISTS (SELECT 1 FROM mentoring_sessions s WHERE s.booking_id = b.id AND s.status IN ('SCHEDULED', 'IN_PROGRESS'))`;

// a booking with both parties and the mentor's meeting link, for booking emails
export const findBookingForEmail = (db: D1Database, bookingId: string) =>
  db
    .prepare(
      `SELECT b.id, b.status, b.scheduled_start, b.topic, b.cancellation_reason, b.student_id,
         su.first_name || ' ' || su.last_name AS student_name,
         m.user_id AS mentor_user_id, mu.first_name || ' ' || mu.last_name AS mentor_name,
         m.meeting_url, (${LINK_OPEN}) AS link_open
       FROM bookings b
       JOIN users su ON su.id = b.student_id
       JOIN mentors m ON m.id = b.mentor_id
       JOIN users mu ON mu.id = m.user_id
       WHERE b.id = ?`,
    )
    .bind(bookingId)
    .first<BookingEmailRow>();

// CONFIRMED bookings starting in (from, to] whose student has no reminder of this type yet
export async function findBookingsToRemind(db: D1Database, type: string, from: string, to: string, limit: number) {
  const { results } = await db
    .prepare(
      `SELECT b.id FROM bookings b
       WHERE b.status = 'CONFIRMED' AND b.scheduled_start > ?2 AND b.scheduled_start <= ?3
         AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.dedupe_key = ?1 || ':' || b.id || ':' || b.student_id)
       ORDER BY b.scheduled_start LIMIT ?4`,
    )
    .bind(type, from, to, limit)
    .all<{ id: string }>();
  return results.map((r) => r.id);
}

export type OpenBookingRow = {
  id: string;
  scheduled_start: string;
  student_id: string;
  mentor_name: string;
};

// the mentor's bookings whose student can see the link now and that have not ended
export async function findOpenBookingsOfMentor(db: D1Database, mentorId: string, now: string, limit: number) {
  const { results } = await db
    .prepare(
      `SELECT b.id, b.scheduled_start, b.student_id, mu.first_name || ' ' || mu.last_name AS mentor_name
       FROM bookings b
       JOIN mentors m ON m.id = b.mentor_id
       JOIN users mu ON mu.id = m.user_id
       WHERE b.mentor_id = ?1 AND b.scheduled_end > ?2 AND ${LINK_OPEN}
       ORDER BY b.scheduled_start LIMIT ?3`,
    )
    .bind(mentorId, now, limit)
    .all<OpenBookingRow>();
  return results;
}

export type PaymentEmailRow = {
  id: string;
  student_id: string;
  amount_cents: number;
  currency: string;
  provider_checkout_id: string | null;
  booking_id: string | null;
  scheduled_start: string | null;
  mentor_id: string | null;
  mentor_name: string | null;
};

// payment with its booking and mentor; booking_id holds a mentor id when the payment has no booking
export const findPaymentForEmail = (db: D1Database, paymentId: string) =>
  db
    .prepare(
      `SELECT p.id, p.student_id, p.amount_cents, p.currency, p.provider_checkout_id,
         b.id AS booking_id, b.scheduled_start, m.id AS mentor_id,
         mu.first_name || ' ' || mu.last_name AS mentor_name
       FROM payments p
       LEFT JOIN bookings b ON b.id = p.booking_id
       LEFT JOIN mentors m ON m.id = COALESCE(b.mentor_id, p.booking_id)
       LEFT JOIN users mu ON mu.id = m.user_id
       WHERE p.id = ?`,
    )
    .bind(paymentId)
    .first<PaymentEmailRow>();

export type RefundEmailRow = {
  id: string;
  amount_cents: number;
  reason: string | null;
  admin_note: string | null;
  currency: string;
  order_id: string | null;
  student_id: string;
  student_name: string;
  booking_id: string;
  scheduled_start: string | null;
  mentor_name: string | null;
};

// refund with its payment, student, booking and mentor
export const findRefundForEmail = (db: D1Database, refundId: string) =>
  db
    .prepare(
      `SELECT r.id, r.amount_cents, r.reason, r.admin_note, p.currency, p.provider_checkout_id AS order_id,
         p.student_id, su.first_name || ' ' || su.last_name AS student_name,
         p.booking_id, b.scheduled_start, mu.first_name || ' ' || mu.last_name AS mentor_name
       FROM refunds r
       JOIN payments p ON p.id = r.payment_id
       JOIN users su ON su.id = p.student_id
       LEFT JOIN bookings b ON b.id = p.booking_id
       LEFT JOIN mentors m ON m.id = b.mentor_id
       LEFT JOIN users mu ON mu.id = m.user_id
       WHERE r.id = ?`,
    )
    .bind(refundId)
    .first<RefundEmailRow>();

export const rescheduleEmail = (db: D1Database, id: string, at: string) =>
  db.prepare("UPDATE notifications SET scheduled_at = ? WHERE id = ?").bind(at, id).run();
