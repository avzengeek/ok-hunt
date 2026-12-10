-- Milestone 5: trail camera log, GPS tracks, stand assignments, alerts.
--
-- The tracks and stand_assignments tables were already made in 001 (with
-- their server_seq triggers), so they only need small additions here.

-- ---------------------------------------------------------------- trail cameras
-- Tags on a photo ("buck", "hogs", ...) so a camera's pictures can be
-- filtered. A plain text array: a photo has a handful of tags at most, and
-- the list of allowed tags lives in the shared code (TRAIL_CAM_TAGS).
ALTER TABLE photos ADD COLUMN tags text[] NOT NULL DEFAULT '{}';

-- ---------------------------------------------------------------- GPS tracks
-- A track always belongs to a property (001 allowed none).
DELETE FROM tracks WHERE property_id IS NULL;
ALTER TABLE tracks ALTER COLUMN property_id SET NOT NULL;
CREATE INDEX tracks_property_idx ON tracks (property_id);
CREATE INDEX tracks_seq_idx ON tracks (server_seq);

-- ---------------------------------------------------------------- stand assignments
CREATE INDEX stand_assignments_pin_idx ON stand_assignments (pin_id);
CREATE INDEX stand_assignments_seq_idx ON stand_assignments (server_seq);

-- ---------------------------------------------------------------- settings
-- Small values the server makes for itself on first run (today: the Web
-- Push keys). Kept in the database so a backup of the database restores them.
CREATE TABLE app_settings (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- push alerts
-- One row per phone (or browser) that turned alerts on. The endpoint is a
-- URL at Apple's or Google's push service; p256dh and auth are the phone's
-- keys, used to encrypt each message so only that phone can read it.
-- Server-only (phones never sync these), so no soft delete / server_seq.
CREATE TABLE push_subscriptions (
  endpoint     text PRIMARY KEY,
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  p256dh       text NOT NULL,
  auth         text NOT NULL,
  user_agent   text NOT NULL DEFAULT '',
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_sent_at timestamptz
);
CREATE INDEX push_subscriptions_user_idx ON push_subscriptions (user_id);

-- Which "great day" alerts already went out, so the 3-hourly forecast
-- doesn't send the same alert eight times a day.
CREATE TABLE push_alerts_sent (
  property_id uuid NOT NULL REFERENCES properties(id),
  day         date NOT NULL,
  kind        text NOT NULL,
  sent_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (property_id, day, kind)
);

-- A sit is a morning, an evening or the whole day; that's how hunters plan,
-- so it's simpler than exact start/end times (which stay, unused for now).
ALTER TABLE stand_assignments ADD COLUMN period text NOT NULL DEFAULT 'all'
  CHECK (period IN ('am', 'pm', 'all'));
