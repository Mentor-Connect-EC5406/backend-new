export type BookingStatus = "PENDING" | "CONFIRMED" | "COMPLETED" | "CANCELLED" | "RESCHEDULED" | "NO_SHOW";

export type BookingRow = {
  id: string;
  student_id: string;
  mentor_id: string;
  slot_id: string;
  scheduled_start: string;
  scheduled_end: string;
  topic: string | null;
  price_cents: number;
  currency: string;
  status: BookingStatus;
  cancellation_reason: string | null;
  rescheduled_from_id: string | null;
  expires_at: string | null;
  created_at: string;
  updated_at: string;
  // set by the cron and by completion, absent on a row built in code
  reminder_sent_at?: string | null;
  completion_reminder_count?: number;
  completion_reminded_at?: string | null;
  completed_at?: string | null;
};

export type BookingDetailRow = BookingRow & {
  student_name: string | null;
  mentor_name: string | null;
  mentor_meeting_url: string | null;
  session_status: SessionRow["status"] | null;
  session_notes: string | null;
  payment_status: string | null;
  reviewed: number;
};

// a booking for the admin console: both people, the session times, notes, the mentor's current link and the latest payment
export type AdminBookingRow = BookingRow & {
  student_name: string | null;
  student_email: string | null;
  mentor_user_id: string | null;
  mentor_name: string | null;
  mentor_email: string | null;
  meeting_url: string | null;
  session_notes: string | null;
  meeting_provider: string | null;
  actual_start: string | null;
  actual_end: string | null;
  payment_status: "PENDING" | "PAID" | "FAILED" | "REFUNDED" | null;
};

export type SessionRow = {
  id: string;
  booking_id: string;
  meeting_url: string | null;
  meeting_provider: string | null;
  actual_start: string | null;
  actual_end: string | null;
  notes: string | null;
  status: "SCHEDULED" | "IN_PROGRESS" | "COMPLETED" | "CANCELLED";
  created_at: string;
  updated_at: string;
};

export type ReviewRow = {
  id: string;
  booking_id: string;
  student_id: string;
  mentor_id: string;
  rating: number;
  comment: string | null;
  created_at: string;
};

// read from the mentor module tables
export type SlotRow = {
  id: string;
  mentor_id: string;
  start_time: string;
  end_time: string;
  status: "AVAILABLE" | "HELD" | "BOOKED" | "BLOCKED";
  version: number;
};

export type MentorRow = {
  id: string;
  user_id: string;
  hourly_rate_cents: number;
  currency: string;
  verification_status: "PENDING" | "APPROVED" | "REJECTED";
  account_status: string;
};

export type MentorReviewRow = ReviewRow & { author: string | null };
