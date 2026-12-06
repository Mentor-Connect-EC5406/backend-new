import type { RescheduleRequestRow } from "../dto/reschedule-request.dto";

export const findById = (db: D1Database, id: string) =>
  db.prepare("SELECT * FROM reschedule_requests WHERE id = ?").bind(id).first<RescheduleRequestRow>();

// false when the booking already has an open request
export async function insert(db: D1Database, r: Omit<RescheduleRequestRow, "status" | "response_note" | "new_booking_id">) {
  try {
    await db
      .prepare(
        `INSERT INTO reschedule_requests (id, booking_id, student_id, mentor_id, note, preferred_slot_ids, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'PENDING', ?, ?)`,
      )
      .bind(r.id, r.booking_id, r.student_id, r.mentor_id, r.note, r.preferred_slot_ids, r.created_at, r.updated_at)
      .run();
    return true;
  } catch (e) {
    if (String(e).includes("UNIQUE")) return false;
    throw e;
  }
}

// closes the open request of a booking; false when none was open
export async function resolveOpen(
  db: D1Database,
  bookingId: string,
  status: "APPROVED" | "REJECTED" | "CANCELLED",
  now: string,
  extra: { responseNote?: string | null; newBookingId?: string | null } = {},
) {
  const res = await db
    .prepare(
      `UPDATE reschedule_requests SET status = ?, response_note = ?, new_booking_id = ?, updated_at = ?
       WHERE booking_id = ? AND status = 'PENDING'`,
    )
    .bind(status, extra.responseNote ?? null, extra.newBookingId ?? null, now, bookingId)
    .run();
  return res.meta.changes > 0;
}

export async function listBy(
  db: D1Database,
  column: "student_id" | "mentor_id",
  ownerId: string,
  status: string | null,
  bookingId: string | null,
  size: number,
  offset: number,
) {
  const where = [`${column} = ?`];
  const params: unknown[] = [ownerId];
  if (status) {
    where.push("status = ?");
    params.push(status);
  }
  if (bookingId) {
    where.push("booking_id = ?");
    params.push(bookingId);
  }
  const clause = where.join(" AND ");
  const [rows, count] = await db.batch([
    db.prepare(`SELECT * FROM reschedule_requests WHERE ${clause} ORDER BY created_at DESC LIMIT ? OFFSET ?`).bind(...params, size, offset),
    db.prepare(`SELECT COUNT(*) AS n FROM reschedule_requests WHERE ${clause}`).bind(...params),
  ]);
  return { rows: rows.results as RescheduleRequestRow[], total: (count.results[0] as { n: number }).n };
}
