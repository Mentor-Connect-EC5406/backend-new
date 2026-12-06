-- a student asks the mentor to move a confirmed session; only the mentor can pick the new time
CREATE TABLE reschedule_requests (
    id                 TEXT PRIMARY KEY CHECK (length(id) = 36),
    booking_id         TEXT NOT NULL REFERENCES bookings (id) ON DELETE CASCADE,
    student_id         TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    mentor_id          TEXT NOT NULL REFERENCES mentors (id) ON DELETE CASCADE,
    note               TEXT,
    preferred_slot_ids TEXT NOT NULL DEFAULT '[]',
    status             TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')),
    response_note      TEXT,
    new_booking_id     TEXT REFERENCES bookings (id) ON DELETE SET NULL,
    created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX idx_reschedule_mentor  ON reschedule_requests (mentor_id, status);
CREATE INDEX idx_reschedule_student ON reschedule_requests (student_id, status);
CREATE INDEX idx_reschedule_booking ON reschedule_requests (booking_id);

-- one open request per booking
CREATE UNIQUE INDEX uq_reschedule_open ON reschedule_requests (booking_id) WHERE status = 'PENDING';
