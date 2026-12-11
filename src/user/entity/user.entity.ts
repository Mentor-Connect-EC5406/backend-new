export type UserRow = {
  id: string;
  external_auth_id: string;
  email: string;
  first_name: string;
  last_name: string;
  phone: string | null;
  profile_image_key: string | null;
  role: "STUDENT" | "MENTOR" | "ADMIN";
  account_status: "ACTIVE" | "SUSPENDED" | "DEACTIVATED";
  created_at: string;
  updated_at: string;
  last_login_at: string | null;
  login_count: number;
};

export type AdminStudentProfileRow = {
  university: string | null;
  faculty: string | null;
  degree: string | null;
  academic_year: number | null;
  bio: string | null;
  interests: string | null;
};

export type AdminMentorProfileRow = {
  id: string;
  title: string | null;
  organization: string | null;
  industry: string | null;
  bio: string | null;
  experience_years: number;
  hourly_rate_cents: number;
  rating_avg: number;
  rating_count: number;
  verification_status: "PENDING" | "APPROVED" | "REJECTED";
  meeting_url: string | null;
};

export type AdminUserStatsRow = {
  bookings: number;
  completed_sessions: number;
  cancelled_bookings: number;
  no_shows: number;
  amount_cents: number;
};
