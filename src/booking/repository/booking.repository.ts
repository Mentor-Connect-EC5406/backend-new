import type { AdminBookingRow, BookingDetailRow, BookingRow, MentorRow, SlotRow } from "../entity/booking.entity";
import type { Meeting } from "../service/meeting.service";

export const findById = (db: D1Database, id: string) =>
  db.prepare("SELECT * FROM bookings WHERE id = ?").bind(id).first<BookingRow>();

// a booking with the names, open meeting link and review flag the UI shows
const DETAIL_SQL = `SELECT b.*,
    su.first_name || ' ' || su.last_name AS student_name,
    mu.first_name || ' ' || mu.last_name AS mentor_name,
    CASE WHEN s.status IN ('SCHEDULED', 'IN_PROGRESS') THEN s.meeting_url END AS meeting_url,
    EXISTS (SELECT 1 FROM reviews r WHERE r.booking_id = b.id) AS reviewed
  FROM bookings b
  LEFT JOIN users su ON su.id = b.student_id
  LEFT JOIN mentors m ON m.id = b.mentor_id
  LEFT JOIN users mu ON mu.id = m.user_id
  LEFT JOIN mentoring_sessions s ON s.booking_id = b.id`;

export const findDetail = (db: D1Database, id: string) =>
  db.prepare(`${DETAIL_SQL} WHERE b.id = ?`).bind(id).first<BookingDetailRow>();

export const findSlot = (db: D1Database, id: string) =>
  db
    .prepare("SELECT id, mentor_id, start_time, end_time, status, version FROM availability_slots WHERE id = ?")
    .bind(id)
    .first<SlotRow>();

export const findMentor = (db: D1Database, id: string) =>
  db
    .prepare(
      `SELECT m.id, m.user_id, m.hourly_rate_cents, m.currency, m.verification_status, u.account_status
       FROM mentors m JOIN users u ON u.id = m.user_id WHERE m.id = ?`,
    )
    .bind(id)
    .first<MentorRow>();

// both people of a booking, invited to the calendar event behind the meeting link
export async function findParticipantEmails(db: D1Database, b: BookingRow): Promise<string[]> {
  const row = await db
    .prepare(
      `SELECT su.email AS student_email, mu.email AS mentor_email
       FROM users su, mentors m JOIN users mu ON mu.id = m.user_id
       WHERE su.id = ?1 AND m.id = ?2`,
    )
    .bind(b.student_id, b.mentor_id)
    .first<{ student_email: string; mentor_email: string }>();
  return row ? [row.student_email, row.mentor_email] : [];
}

export const findMentorIdByUser = async (db: D1Database, userId: string) =>
  (await db.prepare("SELECT id FROM mentors WHERE user_id = ?").bind(userId).first<{ id: string }>())?.id ?? null;

const LIST_SQL = {
  student_id: {
    rows: `${DETAIL_SQL} WHERE b.student_id = ?1 AND (?2 IS NULL OR b.status = ?2)
           ORDER BY b.created_at DESC LIMIT ?3 OFFSET ?4`,
    count: "SELECT COUNT(*) AS total FROM bookings WHERE student_id = ?1 AND (?2 IS NULL OR status = ?2)",
  },
  mentor_id: {
    rows: `${DETAIL_SQL} WHERE b.mentor_id = ?1 AND (?2 IS NULL OR b.status = ?2)
           ORDER BY b.created_at DESC LIMIT ?3 OFFSET ?4`,
    count: "SELECT COUNT(*) AS total FROM bookings WHERE mentor_id = ?1 AND (?2 IS NULL OR status = ?2)",
  },
};

export async function listBy(
  db: D1Database,
  column: keyof typeof LIST_SQL,
  ownerId: string,
  status: string | null,
  limit: number,
  offset: number,
) {
  const [rows, count] = await db.batch([
    db.prepare(LIST_SQL[column].rows).bind(ownerId, status, limit, offset),
    db.prepare(LIST_SQL[column].count).bind(ownerId, status),
  ]);
  return {
    rows: rows!.results as BookingDetailRow[],
    total: (count!.results[0] as { total: number }).total,
  };
}

// frees a slot only when no live booking uses it any more
export const releaseSlot = (db: D1Database, slotId: string, now: string) =>
  db
    .prepare(
      `UPDATE availability_slots SET status = 'AVAILABLE', version = version + 1, updated_at = ?1
       WHERE id = ?2 AND status IN ('HELD', 'BOOKED')
         AND NOT EXISTS (SELECT 1 FROM bookings WHERE slot_id = ?2 AND status NOT IN ('CANCELLED', 'RESCHEDULED'))`,
    )
    .bind(now, slotId);

// holds the slot and inserts the booking in one batch; false when the slot was taken meanwhile
export async function insertWithHold(db: D1Database, b: BookingRow, slotVersion: number): Promise<boolean> {
  const [, insert] = await db.batch([
    db
      .prepare(
        `UPDATE availability_slots SET status = 'HELD', version = version + 1, updated_at = ?
         WHERE id = ? AND status = 'AVAILABLE' AND version = ?`,
      )
      .bind(b.created_at, b.slot_id, slotVersion),
    db
      .prepare(
        `INSERT INTO bookings (id, student_id, mentor_id, slot_id, scheduled_start, scheduled_end, topic, price_cents,
                               currency, status, cancellation_reason, rescheduled_from_id, expires_at, created_at, updated_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', NULL, NULL, ?, ?, ?
         FROM availability_slots WHERE id = ? AND status = 'HELD' AND version = ?`,
      )
      .bind(
        b.id, b.student_id, b.mentor_id, b.slot_id, b.scheduled_start, b.scheduled_end, b.topic, b.price_cents,
        b.currency, b.expires_at, b.created_at, b.updated_at, b.slot_id, slotVersion + 1,
      ),
  ]);
  return insert!.meta.changes === 1;
}

// PENDING (not expired) to CONFIRMED, slot BOOKED, session created; safe to repeat
export async function confirm(db: D1Database, b: BookingRow, sessionId: string, meeting: Meeting, now: string) {
  const [update] = await db.batch([
    db
      .prepare(
        `UPDATE bookings SET status = 'CONFIRMED', expires_at = NULL, updated_at = ?1
         WHERE id = ?2 AND status = 'PENDING' AND (expires_at IS NULL OR expires_at > ?1)`,
      )
      .bind(now, b.id),
    db
      .prepare(
        `UPDATE availability_slots SET status = 'BOOKED', version = version + 1, updated_at = ?1
         WHERE id = ?2 AND status = 'HELD' AND (SELECT status FROM bookings WHERE id = ?3) = 'CONFIRMED'`,
      )
      .bind(now, b.slot_id, b.id),
    db
      .prepare(
        `INSERT OR IGNORE INTO mentoring_sessions (id, booking_id, meeting_url, meeting_provider, status, created_at, updated_at)
         SELECT ?1, ?2, ?3, ?5, 'SCHEDULED', ?4, ?4 WHERE (SELECT status FROM bookings WHERE id = ?2) = 'CONFIRMED'`,
      )
      .bind(sessionId, b.id, meeting.url, now, meeting.provider),
  ]);
  return update!.meta.changes === 1;
}

// PENDING or CONFIRMED to CANCELLED, slot back to AVAILABLE, open session CANCELLED
export async function cancel(db: D1Database, b: BookingRow, reason: string | null, now: string) {
  const [update] = await db.batch([
    db
      .prepare(
        `UPDATE bookings SET status = 'CANCELLED', cancellation_reason = ?1, expires_at = NULL, updated_at = ?2
         WHERE id = ?3 AND status IN ('PENDING', 'CONFIRMED')`,
      )
      .bind(reason, now, b.id),
    releaseSlot(db, b.slot_id, now),
    db
      .prepare(
        `UPDATE mentoring_sessions SET status = 'CANCELLED', updated_at = ?1
         WHERE booking_id = ?2 AND status IN ('SCHEDULED', 'IN_PROGRESS')
           AND (SELECT status FROM bookings WHERE id = ?2) = 'CANCELLED'`,
      )
      .bind(now, b.id),
  ]);
  return update!.meta.changes === 1;
}

// moves a booking in one batch: new slot taken, old booking RESCHEDULED, new booking inserted, old slot and session released
export async function reschedule(
  db: D1Database,
  old: BookingRow,
  b: BookingRow,
  slotVersion: number,
  session: { id: string; meeting: Meeting } | null,
) {
  const now = b.created_at;
  const slotStatus = old.status === "CONFIRMED" ? "BOOKED" : "HELD";
  const stmts = [
    db
      .prepare(
        `UPDATE availability_slots SET status = ?1, version = version + 1, updated_at = ?2
         WHERE id = ?3 AND status = 'AVAILABLE' AND version = ?4`,
      )
      .bind(slotStatus, now, b.slot_id, slotVersion),
    db
      .prepare(
        `UPDATE bookings SET status = 'RESCHEDULED', expires_at = NULL, updated_at = ?1
         WHERE id = ?2 AND status = ?3
           AND EXISTS (SELECT 1 FROM availability_slots WHERE id = ?4 AND status = ?5 AND version = ?6)`,
      )
      .bind(now, old.id, old.status, b.slot_id, slotStatus, slotVersion + 1),
    db
      .prepare(
        `INSERT INTO bookings (id, student_id, mentor_id, slot_id, scheduled_start, scheduled_end, topic, price_cents,
                               currency, status, cancellation_reason, rescheduled_from_id, expires_at, created_at, updated_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?
         WHERE (SELECT status FROM bookings WHERE id = ?) = 'RESCHEDULED'`,
      )
      .bind(
        b.id, b.student_id, b.mentor_id, b.slot_id, b.scheduled_start, b.scheduled_end, b.topic, b.price_cents,
        b.currency, b.status, b.rescheduled_from_id, b.expires_at, b.created_at, b.updated_at, old.id,
      ),
    releaseSlot(db, old.slot_id, now),
    db
      .prepare(
        `UPDATE mentoring_sessions SET status = 'CANCELLED', updated_at = ?1
         WHERE booking_id = ?2 AND status IN ('SCHEDULED', 'IN_PROGRESS')
           AND (SELECT status FROM bookings WHERE id = ?2) = 'RESCHEDULED'`,
      )
      .bind(now, old.id),
  ];
  if (session) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO mentoring_sessions (id, booking_id, meeting_url, meeting_provider, status, created_at, updated_at)
           SELECT ?1, ?2, ?3, ?5, 'SCHEDULED', ?4, ?4 WHERE EXISTS (SELECT 1 FROM bookings WHERE id = ?2)`,
        )
        .bind(session.id, b.id, session.meeting.url, now, session.meeting.provider),
    );
  }
  const results = await db.batch(stmts);
  return results[2]!.meta.changes === 1;
}

export const findExpired = async (db: D1Database, now: string, limit: number) =>
  (
    await db
      .prepare("SELECT * FROM bookings WHERE status = 'PENDING' AND expires_at <= ? ORDER BY expires_at LIMIT ?")
      .bind(now, limit)
      .all<BookingRow>()
  ).results;

export async function expire(db: D1Database, b: BookingRow, now: string) {
  const [update] = await db.batch([
    db
      .prepare(
        `UPDATE bookings SET status = 'CANCELLED', cancellation_reason = 'Booking expired', updated_at = ?1
         WHERE id = ?2 AND status = 'PENDING' AND expires_at <= ?1`,
      )
      .bind(now, b.id),
    releaseSlot(db, b.slot_id, now),
  ]);
  return update!.meta.changes === 1;
}

// ?1 from and ?2 to on scheduled_start, ?3 status, ?4 user on either side; NULL means any
const ADMIN_WHERE = `WHERE (?1 IS NULL OR b.scheduled_start >= ?1) AND (?2 IS NULL OR b.scheduled_start < ?2)
    AND (?3 IS NULL OR b.status = ?3)
    AND (?4 IS NULL OR b.student_id = ?4 OR b.mentor_id IN (SELECT id FROM mentors WHERE user_id = ?4))`;

export async function listForAdmin(
  db: D1Database,
  f: { fromIso: string | null; toIso: string | null; status: string | null; userId: string | null },
  limit: number,
  offset: number,
) {
  const params = [f.fromIso, f.toIso, f.status, f.userId];
  const [rows, count] = await db.batch([
    db
      .prepare(
        `SELECT b.*,
           su.first_name || ' ' || su.last_name AS student_name, su.email AS student_email,
           m.user_id AS mentor_user_id,
           mu.first_name || ' ' || mu.last_name AS mentor_name, mu.email AS mentor_email,
           s.meeting_provider, s.actual_start, s.actual_end,
           (SELECT p.status FROM payments p WHERE p.booking_id = b.id ORDER BY p.created_at DESC LIMIT 1) AS payment_status
         FROM bookings b
         LEFT JOIN users su ON su.id = b.student_id
         LEFT JOIN mentors m ON m.id = b.mentor_id
         LEFT JOIN users mu ON mu.id = m.user_id
         LEFT JOIN mentoring_sessions s ON s.booking_id = b.id
         ${ADMIN_WHERE}
         ORDER BY b.scheduled_start DESC, b.created_at DESC LIMIT ?5 OFFSET ?6`,
      )
      .bind(...params, limit, offset),
    db.prepare(`SELECT COUNT(*) AS total FROM bookings b ${ADMIN_WHERE}`).bind(...params),
  ]);
  return { rows: rows!.results as AdminBookingRow[], total: (count!.results[0] as { total: number }).total };
}
