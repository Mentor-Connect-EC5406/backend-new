-- one meeting link per mentor, used for all of their sessions
ALTER TABLE mentors ADD COLUMN meeting_url TEXT;
ALTER TABLE mentors ADD COLUMN meeting_url_updated_at TEXT;
