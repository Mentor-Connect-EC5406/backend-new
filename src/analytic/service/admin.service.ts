import { badRequest } from "../../exception/api-error";
import { addDays, colomboToday, toUtcBounds } from "../../util/date-range";
import { offsetOf, toPage, type Page } from "../../util/pagination";
import type { ActivityResponse, AnalyticsPoint, AnalyticsQuery, AnalyticsResponse, ListActivityQuery } from "../dto/admin.dto";
import type { AnalyticsInterval } from "../entity/analytics.entity";
import type { ActivityRow } from "../entity/audit.entity";
import * as repo from "../repository/analytics.repository";

const DEFAULT_DAYS = 30;
const MAX_BUCKETS = 400;
const TOP_MENTORS = 5;

// first day of the bucket that holds the date (weeks start on Monday)
function bucketStart(date: string, interval: AnalyticsInterval): string {
  if (interval === "DAY") return date;
  if (interval === "MONTH") return `${date.slice(0, 7)}-01`;
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  return addDays(date, -((weekday + 6) % 7));
}

function nextBucket(start: string, interval: AnalyticsInterval): string {
  if (interval === "DAY") return addDays(start, 1);
  if (interval === "WEEK") return addDays(start, 7);
  const d = new Date(`${start}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1);
  return d.toISOString().slice(0, 10);
}

const emptyPoint = (period: string): AnalyticsPoint => ({
  period,
  newStudents: 0,
  newMentors: 0,
  bookings: 0,
  completedSessions: 0,
  cancelledBookings: 0,
  revenueCents: 0,
  logins: 0,
});

// a missing range is the last 30 days up to today (Asia/Colombo)
export async function getAnalytics(db: D1Database, q: AnalyticsQuery): Promise<AnalyticsResponse> {
  const to = q.to ?? (q.from && q.from > colomboToday() ? q.from : colomboToday());
  const from = q.from ?? addDays(to, -(DEFAULT_DAYS - 1));

  const points = new Map<string, AnalyticsPoint>();
  for (let p = bucketStart(from, q.interval); p <= to; p = nextBucket(p, q.interval)) {
    if (points.size >= MAX_BUCKETS) {
      throw badRequest("Validation failed", [{ field: "interval", message: `the range has more than ${MAX_BUCKETS} buckets, use a longer interval` }]);
    }
    points.set(p, emptyPoint(p));
  }

  const { fromIso, toIso } = toUtcBounds(from, to) as { fromIso: string; toIso: string };
  const [counts, range, buckets, mentors] = await Promise.all([
    repo.currentCounts(db),
    repo.rangeTotals(db, fromIso, toIso),
    repo.seriesBuckets(db, q.interval, fromIso, toIso),
    repo.topMentors(db, fromIso, toIso, TOP_MENTORS),
  ]);

  for (const b of buckets) {
    const point = points.get(b.period);
    if (!point) continue;
    point.newStudents += b.new_students ?? 0;
    point.newMentors += b.new_mentors ?? 0;
    point.bookings += b.bookings ?? 0;
    point.completedSessions += b.completed_sessions ?? 0;
    point.cancelledBookings += b.cancelled_bookings ?? 0;
    point.revenueCents += b.revenue_cents ?? 0;
    point.logins += b.logins ?? 0;
  }
  const series = [...points.values()];
  const sum = (key: keyof Omit<AnalyticsPoint, "period">) => series.reduce((n, p) => n + p[key], 0);

  return {
    interval: q.interval,
    from,
    to,
    currency: "LKR",
    totals: {
      students: counts!.students,
      mentors: counts!.mentors,
      approvedMentors: counts!.approved_mentors,
      pendingVerifications: counts!.pending_verifications,
      suspendedUsers: counts!.suspended_users,
      newStudents: sum("newStudents"),
      newMentors: sum("newMentors"),
      bookings: sum("bookings"),
      completedSessions: sum("completedSessions"),
      cancelledBookings: sum("cancelledBookings"),
      noShows: range!.no_shows,
      revenueCents: sum("revenueCents"),
      refundedCents: range!.refunded_cents,
      pendingRefunds: range!.pending_refunds,
      activeUsers: range!.active_users,
      logins: sum("logins"),
      averageRating: range!.average_rating,
    },
    series,
    topMentors: mentors.map((m) => ({
      mentorId: m.mentor_id,
      userId: m.user_id,
      name: m.name ?? "",
      completedSessions: m.completed_sessions,
      revenueCents: m.revenue_cents,
      ratingAvg: m.rating_avg,
      ratingCount: m.rating_count,
    })),
  };
}

const toActivity = (r: ActivityRow): ActivityResponse => ({
  id: r.id,
  userId: r.user_id,
  userName: r.first_name === null ? null : `${r.first_name} ${r.last_name ?? ""}`.trim(),
  userEmail: r.email,
  role: r.role,
  action: r.action,
  entityType: r.entity_type,
  entityId: r.entity_id,
  metadata: r.metadata ? (JSON.parse(r.metadata) as Record<string, unknown>) : null,
  createdAt: r.created_at,
});

export async function listActivity(db: D1Database, q: ListActivityQuery): Promise<Page<ActivityResponse>> {
  const { fromIso, toIso } = toUtcBounds(q.from, q.to);
  const { rows, total } = await repo.listActivity(
    db,
    { fromIso, toIso, userId: q.userId ?? null, group: q.group ?? null },
    q.size,
    offsetOf(q),
  );
  return toPage(rows.map(toActivity), q, total);
}
