-- email outbox: EMAIL rows in notifications are sent by the cron through Amazon SES
ALTER TABLE notifications ADD COLUMN dedupe_key TEXT;
ALTER TABLE notifications ADD COLUMN action_path TEXT;
ALTER TABLE notifications ADD COLUMN last_error TEXT;

-- one email per event and recipient
CREATE UNIQUE INDEX uq_notifications_dedupe ON notifications (dedupe_key) WHERE dedupe_key IS NOT NULL;
