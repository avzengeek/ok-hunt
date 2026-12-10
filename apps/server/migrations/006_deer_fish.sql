-- Milestone 7: deer and fish forecasts.

-- One prediction row per property, per forecast, per run. Rows from before
-- this migration are duck forecasts.
ALTER TABLE predictions ADD COLUMN species text NOT NULL DEFAULT 'duck'
  CHECK (species IN ('duck', 'deer', 'fish'));
DROP INDEX predictions_property_idx;
CREATE INDEX predictions_property_idx ON predictions (property_id, species, generated_at DESC);

-- Daily scores are kept per forecast too, so deer and fish can learn from
-- hunt logs later the way ducks do now.
ALTER TABLE day_scores ADD COLUMN species text NOT NULL DEFAULT 'duck'
  CHECK (species IN ('duck', 'deer', 'fish'));
ALTER TABLE day_scores DROP CONSTRAINT day_scores_pkey;
ALTER TABLE day_scores ADD PRIMARY KEY (property_id, species, day);

-- Each phone picks which "great day" alerts it wants. Phones that already
-- had alerts on keep getting duck alerts, as before.
ALTER TABLE push_subscriptions ADD COLUMN topics text[] NOT NULL DEFAULT '{duck}';

-- New hunt log fields: deer counts, fishing catch and water temperature.
ALTER TABLE hunt_logs
  ADD COLUMN deer_seen    integer CHECK (deer_seen >= 0),
  ADD COLUMN bucks_seen   integer CHECK (bucks_seen >= 0),
  ADD COLUMN fish_caught  integer CHECK (fish_caught >= 0),
  ADD COLUMN water_temp_c real;
