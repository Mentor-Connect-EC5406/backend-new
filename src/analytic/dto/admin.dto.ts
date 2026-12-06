import { z } from "zod";
import { adminListQuerySchema, dateRangeQuerySchema, rangeRefine } from "../../util/date-range";
import type { AnalyticsInterval } from "../entity/analytics.entity";

export const analyticsQuerySchema = dateRangeQuerySchema
  .extend({ interval: z.enum(["DAY", "WEEK", "MONTH"], { error: "must be DAY, WEEK or MONTH" }).default("DAY") })
  .superRefine(rangeRefine);

export const listActivityQuerySchema = adminListQuerySchema
  .extend({ group: z.enum(["LOGIN", "BOOKING", "PAYMENT", "ACCOUNT"], { error: "must be LOGIN, BOOKING, PAYMENT or ACCOUNT" }).optional() })
  .superRefine(rangeRefine);

export type AnalyticsQuery = z.infer<typeof analyticsQuerySchema>;
export type ListActivityQuery = z.infer<typeof listActivityQuerySchema>;

export type AnalyticsPoint = {
  period: string;
  newStudents: number;
  newMentors: number;
  bookings: number;
  completedSessions: number;
  cancelledBookings: number;
  revenueCents: number;
  logins: number;
};

export type AnalyticsResponse = {
  interval: AnalyticsInterval;
  from: string;
  to: string;
  currency: string;
  totals: {
    students: number;
    mentors: number;
    approvedMentors: number;
    pendingVerifications: number;
    suspendedUsers: number;
    newStudents: number;
    newMentors: number;
    bookings: number;
    completedSessions: number;
    cancelledBookings: number;
    noShows: number;
    revenueCents: number;
    refundedCents: number;
    pendingRefunds: number;
    activeUsers: number;
    logins: number;
    averageRating: number | null;
  };
  series: AnalyticsPoint[];
  topMentors: {
    mentorId: string;
    userId: string;
    name: string;
    completedSessions: number;
    revenueCents: number;
    ratingAvg: number;
    ratingCount: number;
  }[];
};

export type ActivityResponse = {
  id: string;
  userId: string | null;
  userName: string | null;
  userEmail: string | null;
  role: "STUDENT" | "MENTOR" | "ADMIN" | null;
  action: string;
  entityType: string;
  entityId: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
};
