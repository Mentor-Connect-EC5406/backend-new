import type { RefundDetailRow, RefundRow, RefundStatus } from "../entity/refund.entity";

const DETAIL_SELECT = `
  SELECT r.*, p.booking_id, p.student_id, p.currency,
    u.first_name || ' ' || u.last_name AS student_name, u.email AS student_email
  FROM refunds r
  JOIN payments p ON p.id = r.payment_id
  LEFT JOIN users u ON u.id = p.student_id
`;

export async function insertRefund(db: D1Database, row: RefundRow): Promise<void> {
  await db
    .prepare(
      `INSERT INTO refunds (id, payment_id, amount_cents, reason, admin_note, status, created_at, processed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(row.id, row.payment_id, row.amount_cents, row.reason, row.admin_note, row.status, row.created_at, row.processed_at)
    .run();
}

export async function findDetailById(db: D1Database, id: string): Promise<RefundDetailRow | null> {
  return db.prepare(`${DETAIL_SELECT} WHERE r.id = ?`).bind(id).first<RefundDetailRow>();
}

export async function findActiveByPaymentId(db: D1Database, paymentId: string): Promise<RefundRow | null> {
  return db
    .prepare("SELECT * FROM refunds WHERE payment_id = ? AND status IN ('PENDING', 'COMPLETED') LIMIT 1")
    .bind(paymentId)
    .first<RefundRow>();
}

export async function findLatestByBookingId(db: D1Database, bookingId: string): Promise<RefundDetailRow | null> {
  return db
    .prepare(`${DETAIL_SELECT} WHERE p.booking_id = ? ORDER BY r.created_at DESC LIMIT 1`)
    .bind(bookingId)
    .first<RefundDetailRow>();
}

export async function listRefunds(
  db: D1Database,
  studentId: string | null,
  status: RefundStatus | null,
  limit: number,
  offset: number,
): Promise<{ rows: RefundDetailRow[]; total: number }> {
  const filters: string[] = [];
  const params: unknown[] = [];
  if (studentId) {
    filters.push("p.student_id = ?");
    params.push(studentId);
  }
  if (status) {
    filters.push("r.status = ?");
    params.push(status);
  }
  const where = filters.length > 0 ? `WHERE ${filters.join(" AND ")}` : "";

  const countRow = await db
    .prepare(`SELECT COUNT(*) AS count FROM refunds r JOIN payments p ON p.id = r.payment_id ${where}`)
    .bind(...params)
    .first<{ count: number }>();

  const rows = await db
    .prepare(`${DETAIL_SELECT} ${where} ORDER BY r.created_at DESC LIMIT ? OFFSET ?`)
    .bind(...params, limit, offset)
    .all<RefundDetailRow>();

  return { rows: rows.results, total: countRow?.count ?? 0 };
}

export async function updateStatusFromPending(
  db: D1Database,
  id: string,
  status: "COMPLETED" | "REJECTED",
  adminNote: string | null,
  processedAt: string,
): Promise<boolean> {
  const res = await db
    .prepare(
      `UPDATE refunds
       SET status = ?, admin_note = COALESCE(?, admin_note), processed_at = ?
       WHERE id = ? AND status = 'PENDING'`,
    )
    .bind(status, adminNote, processedAt, id)
    .run();
  return (res.meta.changes ?? 0) > 0;
}
