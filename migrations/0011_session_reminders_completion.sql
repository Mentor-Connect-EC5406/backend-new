-- 1 hour reminder sent once, completion reminders to the mentor, when the mentor marked it done
ALTER TABLE bookings ADD COLUMN reminder_sent_at TEXT;
ALTER TABLE bookings ADD COLUMN completion_reminder_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bookings ADD COLUMN completion_reminded_at TEXT;
ALTER TABLE bookings ADD COLUMN completed_at TEXT;

-- the mentor's notes for the student, written when the session is marked done
ALTER TABLE mentoring_sessions ADD COLUMN notes TEXT;

-- lets the bell open the session page
ALTER TABLE notifications ADD COLUMN booking_id TEXT;

CREATE INDEX idx_bookings_confirmed_start ON bookings (status, scheduled_start);
