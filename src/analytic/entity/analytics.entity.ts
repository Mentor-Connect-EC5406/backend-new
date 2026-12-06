export type AnalyticsInterval = "DAY" | "WEEK" | "MONTH";

export type CurrentCountsRow = {
  students: number;
  mentors: number;
  approved_mentors: number;
  pending_verifications: number;
  suspended_users: number;
};

export type RangeTotalsRow = {
  refunded_cents: number;
  pending_refunds: number;
  active_users: number;
  no_shows: number;
  average_rating: number | null;
};

// one bucket of one source; missing columns are 0
export type BucketRow = {
  period: string;
  new_students?: number;
  new_mentors?: number;
  bookings?: number;
  completed_sessions?: number;
  cancelled_bookings?: number;
  revenue_cents?: number;
  logins?: number;
};

export type TopMentorRow = {
  mentor_id: string;
  user_id: string;
  name: string | null;
  completed_sessions: number;
  revenue_cents: number;
  rating_avg: number;
  rating_count: number;
};
