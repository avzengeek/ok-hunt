-- Milestone 2: login, hunt logs, photos.

-- ---------------------------------------------------------------- sessions
-- The cookie holds a random token; we store only its SHA-256 hash, so a
-- copy of the database (a backup, say) can't be used to log in as anyone.
DELETE FROM sessions;
ALTER TABLE sessions RENAME COLUMN id TO token_hash;
ALTER TABLE sessions ADD COLUMN last_seen_at timestamptz NOT NULL DEFAULT now();
CREATE INDEX sessions_user_idx ON sessions (user_id);

-- ---------------------------------------------------------------- harvests
-- Harvests move INTO the hunt log as a JSON list. A log and what was shot on
-- it are edited together on one screen, so syncing them as ONE record keeps
-- offline conflicts simple (no half-synced log with missing harvests).
-- The table was never used, so nothing is lost.
DROP TABLE harvests;
ALTER TABLE hunt_logs ADD COLUMN harvests jsonb NOT NULL DEFAULT '[]';

CREATE INDEX hunt_logs_pin_idx ON hunt_logs (pin_id);

-- ---------------------------------------------------------------- photos
ALTER TABLE photos ADD COLUMN property_id uuid REFERENCES properties(id);
ALTER TABLE photos ADD COLUMN size_bytes integer;
CREATE INDEX photos_log_idx ON photos (hunt_log_id);
