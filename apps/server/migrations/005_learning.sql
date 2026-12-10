-- Milestone 6: the duck forecast learns from hunt logs.
--
-- To learn, we need to know what the forecast SAID on each day someone
-- hunted. predictions only keeps two weeks, so each day's score is kept
-- here for good: one small row per property per day.
--   source 'forecast': the worker's last run on that day (closest to what
--                      really happened, since it includes the morning's
--                      observed weather)
--   source 'history':  rebuilt later from past weather, for hunts logged
--                      before this table existed
-- `score` is the general rules' score, BEFORE learning, so learning never
-- feeds on its own output.
CREATE TABLE day_scores (
  property_id uuid NOT NULL REFERENCES properties(id),
  day         date NOT NULL,
  score       real NOT NULL,
  factors     text[] NOT NULL,
  source      text NOT NULL CHECK (source IN ('forecast', 'history')),
  config_hash text NOT NULL,
  computed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (property_id, day)
);
