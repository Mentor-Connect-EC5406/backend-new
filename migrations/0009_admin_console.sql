-- admin console: sign-in tracking and activity log queries
ALTER TABLE users ADD COLUMN last_login_at TEXT;
ALTER TABLE users ADD COLUMN login_count INTEGER NOT NULL DEFAULT 0;
-- the token session last counted as a sign-in, so other requests with it are not logged again
ALTER TABLE users ADD COLUMN last_login_key TEXT;

ALTER TABLE audit_logs ADD COLUMN dedupe_key TEXT;
CREATE UNIQUE INDEX uq_audit_dedupe ON audit_logs (dedupe_key) WHERE dedupe_key IS NOT NULL;

-- (user_id, created_at) is already idx_audit_user from 0001
CREATE INDEX idx_audit_created        ON audit_logs (created_at DESC);
CREATE INDEX idx_audit_action_created ON audit_logs (action, created_at DESC);

CREATE INDEX idx_users_created    ON users (created_at);
CREATE INDEX idx_payments_created ON payments (created_at);
CREATE INDEX idx_payments_paid    ON payments (status, paid_at);
