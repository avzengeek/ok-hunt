-- Milestone 10: seasons and bag limits.
--
-- A season is typed in by you each year (dates and limits change), and
-- isn't tied to a property: a bag limit is per hunter, wherever they hunt.
-- It syncs to phones like pins (server_seq trigger, soft delete), so the
-- season tracker works offline. Harvests are counted on the phone from the
-- hunt logs; nothing about the count is stored.
CREATE TABLE seasons (
  id          uuid PRIMARY KEY,
  name        text NOT NULL,
  -- A hunt log species key: 'deer', 'waterfowl', 'turkey', ...
  species     text NOT NULL,
  start_date  date NOT NULL,
  end_date    date NOT NULL CHECK (end_date >= start_date),
  bag_limit   integer CHECK (bag_limit > 0),
  limit_per   text NOT NULL DEFAULT 'season',   -- 'season' or 'day'
  limit_sex   text NOT NULL DEFAULT 'any',      -- 'any', 'male' or 'female'
  notes       text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL,
  deleted_at  timestamptz,
  created_by  uuid REFERENCES users(id),
  updated_by  uuid REFERENCES users(id),
  server_seq  bigint NOT NULL DEFAULT 0
);
CREATE INDEX seasons_seq_idx ON seasons (server_seq);
CREATE TRIGGER seasons_seq BEFORE INSERT OR UPDATE ON seasons FOR EACH ROW EXECUTE FUNCTION set_server_seq();

-- Harvest rows (in hunt_logs.harvests, JSON) gain an optional hunter_id:
-- nothing to change here, the JSON just has one more key from now on.
