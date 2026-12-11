import type { ActivityRow } from "../entity/audit.entity";
import type { AnalyticsInterval, BucketRow, CurrentCountsRow, RangeTotalsRow, TopMentorRow } from "../entity/analytics.entity";

// the Asia/Colombo bucket (its first day) of a UTC ISO column; weeks start on Monday
const BUCKET: Record<AnalyticsInterval, (col: string) => string> = {
  DAY: (col) => `date(${col}, '+330 minutes')`,
  WEEK: (col) => `date(${col}, '+330 minutes', 'weekday 0', '-6 days')`,
  MONTH: (col) => `strftime('%Y-%m-01', ${col}, '+330 minutes')`,
};

export const currentCounts = (db: D1Database) =>
  db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM users WHERE role = 'STUDENT') AS students,
         (SELECT COUNT(*) FROM users WHERE role = 'MENTOR') AS mentors,
         (SELECT COUNT(*) FROM mentors m JOIN users u ON u.id = m.user_id
          WHERE m.verification_status = 'APPROVED' AND u.account_status = 'ACTIVE') AS approved_mentors,
         (SELECT COUNT(*) FROM mentor_verifications WHERE status = 'PENDING') AS pending_verifications,
         (SELECT COUNT(*) FROM users WHERE account_status = 'SUSPENDED') AS suspended_users`,
    )
    .first<CurrentCountsRow>();

// ?1 and ?2 are the UTC bounds [from, to)
export const rangeTotals = (db: D1Database, fromIso: string, toIso: string) =>
  db
    .prepare(
      `SELECT
         (SELECT COALESCE(SUM(amount_cents), 0) FROM refunds
          WHERE status = 'COMPLETED' AND processed_at >= ?1 AND processed_at < ?2) AS refunded_cents,
         (SELECT COUNT(*) FROM refunds WHERE status = 'PENDING' AND created_at >= ?1 AND created_at < ?2) AS pending_refunds,
         (SELECT COUNT(DISTINCT user_id) FROM audit_logs
          WHERE action = 'LOGIN' AND created_at >= ?1 AND created_at < ?2) AS active_users,
         (SELECT COUNT(*) FROM bookings
          WHERE status = 'NO_SHOW' AND scheduled_start >= ?1 AND scheduled_start < ?2) AS no_shows,
         (SELECT ROUND(AVG(rating), 2) FROM reviews WHERE created_at >= ?1 AND created_at < ?2) AS average_rating`,
    )
    .bind(fromIso, toIso)
    .first<RangeTotalsRow>();

// sign-ups, bookings (on scheduled_start), revenue (on paid_at) and sign-ins per bucket
export async function seriesBuckets(db: D1Database, interval: AnalyticsInterval, fromIso: string, toIso: string): Promise<BucketRow[]> {
  const b = BUCKET[interval];
  const results = await db.batch([
    db
      .prepare(
        `SELECT ${b("created_at")} AS period,
           COUNT(*) FILTER (WHERE role = 'STUDENT') AS new_students,
           COUNT(*) FILTER (WHERE role = 'MENTOR') AS new_mentors
         FROM users WHERE created_at >= ?1 AND created_at < ?2 GROUP BY period`,
      )
      .bind(fromIso, toIso),
    db
      .prepare(
        `SELECT ${b("scheduled_start")} AS period,
           COUNT(*) FILTER (WHERE status <> 'RESCHEDULED') AS bookings,
           COUNT(*) FILTER (WHERE status = 'COMPLETED') AS completed_sessions,
           COUNT(*) FILTER (WHERE status = 'CANCELLED') AS cancelled_bookings
         FROM bookings WHERE scheduled_start >= ?1 AND scheduled_start < ?2 GROUP BY period`,
      )
      .bind(fromIso, toIso),
    db
      .prepare(
        `SELECT ${b("paid_at")} AS period, SUM(amount_cents) AS revenue_cents
         FROM payments WHERE status = 'PAID' AND paid_at >= ?1 AND paid_at < ?2 GROUP BY period`,
      )
      .bind(fromIso, toIso),
    db
      .prepare(
        `SELECT ${b("created_at")} AS period, COUNT(*) AS logins
         FROM audit_logs WHERE action = 'LOGIN' AND created_at >= ?1 AND created_at < ?2 GROUP BY period`,
      )
      .bind(fromIso, toIso),
  ]);
  return results.flatMap((r) => r.results as BucketRow[]);
}

export const topMentors = async (db: D1Database, fromIso: string, toIso: string, limit: number) =>
  (
    await db
      .prepare(
        `SELECT m.id AS mentor_id, m.user_id, u.first_name || ' ' || u.last_name AS name,
           COUNT(*) AS completed_sessions, m.rating_avg, m.rating_count,
           (SELECT COALESCE(SUM(p.amount_cents), 0) FROM payments p JOIN bookings pb ON pb.id = p.booking_id
            WHERE pb.mentor_id = m.id AND p.status = 'PAID' AND p.paid_at >= ?1 AND p.paid_at < ?2) AS revenue_cents
         FROM bookings b
         JOIN mentors m ON m.id = b.mentor_id
         LEFT JOIN users u ON u.id = m.user_id
         WHERE b.status = 'COMPLETED' AND b.scheduled_start >= ?1 AND b.scheduled_start < ?2
         GROUP BY m.id
         ORDER BY completed_sessions DESC, revenue_cents DESC, name
         LIMIT ?3`,
      )
      .bind(fromIso, toIso, limit)
      .all<TopMentorRow>()
  ).results;

export type ActivityGroup = "LOGIN" | "BOOKING" | "PAYMENT" | "ACCOUNT";

const GROUP_SQL: Record<ActivityGroup, string> = {
  LOGIN: "a.action = 'LOGIN'",
  BOOKING: "(a.action LIKE 'BOOKING\\_%' ESCAPE '\\' OR a.action LIKE 'SESSION\\_%' ESCAPE '\\')",
  PAYMENT: "(a.action LIKE 'PAYMENT\\_%' ESCAPE '\\' OR a.action LIKE 'REFUND\\_%' ESCAPE '\\')",
  ACCOUNT:
    "(a.action IN ('REGISTER', 'PROFILE_UPDATED') OR a.action LIKE 'ACCOUNT\\_%' ESCAPE '\\' OR a.action LIKE 'VERIFICATION\\_%' ESCAPE '\\')",
};

export async function listActivity(
  db: D1Database,
  f: { fromIso: string | null; toIso: string | null; userId: string | null; group: ActivityGroup | null },
  limit: number,
  offset: number,
) {
  const where = `WHERE (?1 IS NULL OR a.created_at >= ?1) AND (?2 IS NULL OR a.created_at < ?2)
    AND (?3 IS NULL OR a.user_id = ?3)${f.group ? ` AND ${GROUP_SQL[f.group]}` : ""}`;
  const params = [f.fromIso, f.toIso, f.userId];
  const [rows, count] = await db.batch([
    db
      .prepare(
        `SELECT a.id, a.user_id, a.service_name, a.action, a.entity_type, a.entity_id, a.metadata, a.created_at,
           u.first_name, u.last_name, u.email, u.role
         FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
         ${where}
         ORDER BY a.created_at DESC, a.id LIMIT ?4 OFFSET ?5`,
      )
      .bind(...params, limit, offset),
    db.prepare(`SELECT COUNT(*) AS total FROM audit_logs a ${where}`).bind(...params),
  ]);
  return { rows: rows!.results as ActivityRow[], total: (count!.results[0] as { total: number }).total };
}
