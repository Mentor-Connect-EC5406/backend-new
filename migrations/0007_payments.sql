CREATE TABLE payments (
  id                 TEXT PRIMARY KEY CHECK (length(id) = 36),
  booking_id         TEXT REFERENCES bookings (id) ON DELETE SET NULL,
  mentor_id          TEXT NOT NULL,
  student_id         TEXT NOT NULL,
  order_id           TEXT NOT NULL UNIQUE,
  amount_cents       INTEGER NOT NULL CHECK (amount_cents >= 0),
  currency           TEXT NOT NULL DEFAULT 'LKR',
  status             TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'PAID', 'FAILED', 'CANCELLED')),
  payhere_payment_id TEXT,
  status_code        TEXT,
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX idx_payments_student ON payments (student_id, created_at DESC);
CREATE INDEX idx_payments_booking ON payments (booking_id);
CREATE INDEX idx_payments_order   ON payments (order_id);
