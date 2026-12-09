-- 001_init.sql — the whole initial schema.
--
-- Milestone 1 only USES properties and pins, but every table from the plan is
-- created now so later milestones add features, not restructure data.
--
-- CONVENTIONS (read these once, they apply to every table below)
--   id          uuid created by the client (phone/browser), never by the DB.
--   created_at  when the record was first created.
--   updated_at  when the user last edited it, from the editing device's clock.
--               Used for last-write-wins when two edits collide.
--   deleted_at  soft delete. NULL = alive. Rows are never physically removed,
--               so offline devices can learn about deletes when they sync.
--   created_by / updated_by  which user did it.
--   server_seq  a number from ONE global sequence, stamped by a trigger on every
--               insert/update. A device that has synced up to N asks
--               "give me every row with server_seq > N" — that's the whole
--               pull-sync algorithm. (See docs/sync.md.)
--
-- GEOMETRY
--   All spatial columns use SRID 4326 = plain longitude/latitude (WGS84), the
--   same coordinates GPS and GeoJSON use. PostGIS's geography casts give us
--   real-world areas/distances when needed.
--
-- UNITS
--   Stored metric (°C, m/s, hPa, mm); the UI converts to imperial. Weather APIs
--   speak metric natively and this avoids rounding errors piling up.

CREATE EXTENSION IF NOT EXISTS postgis;

CREATE SEQUENCE sync_seq;

-- Trigger function shared by every synced table.
CREATE FUNCTION set_server_seq() RETURNS trigger AS $$
BEGIN
  NEW.server_seq := nextval('sync_seq');
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ---------------------------------------------------------------- users
CREATE TABLE users (
  id            uuid PRIMARY KEY,
  username      text NOT NULL UNIQUE,
  display_name  text NOT NULL,
  -- NULL until Milestone 2 adds login. argon2 hash after that.
  password_hash text,
  role          text NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  deleted_at    timestamptz,
  server_seq    bigint NOT NULL DEFAULT 0
);

CREATE TABLE sessions (
  id         text PRIMARY KEY,          -- random token stored in an httpOnly cookie
  user_id    uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);

-- ---------------------------------------------------------------- properties
CREATE TABLE properties (
  id          uuid PRIMARY KEY,
  name        text NOT NULL,
  notes       text NOT NULL DEFAULT '',
  -- MultiPolygon so a property can be several disconnected parcels.
  boundary    geometry(MultiPolygon, 4326),
  -- A point guaranteed to be inside the boundary; where we fetch weather for.
  center      geometry(Point, 4326),
  timezone    text NOT NULL DEFAULT 'America/Chicago',
  -- Points north along the flyway to check for hard freezes (Milestone 3).
  -- [{ "name": "...", "lat": .., "lon": .. }]
  north_locations jsonb NOT NULL DEFAULT '[]',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL,
  deleted_at  timestamptz,
  created_by  uuid REFERENCES users(id),
  updated_by  uuid REFERENCES users(id),
  server_seq  bigint NOT NULL DEFAULT 0
);

-- ---------------------------------------------------------------- pins
CREATE TABLE pins (
  id          uuid PRIMARY KEY,
  property_id uuid NOT NULL REFERENCES properties(id),
  -- One of the keys in packages/shared/src/pinTypes.ts. Plain text (not a DB
  -- enum) so adding a type never needs a migration; the API validates it.
  type        text NOT NULL,
  name        text NOT NULL,
  notes       text NOT NULL DEFAULT '',
  geom        geometry(Point, 4326) NOT NULL,
  -- Wind directions (N, NE, ... NW) the wind can blow FROM and still hunt this
  -- spot well. The duck predictor uses it to recommend blinds.
  good_winds  text[] NOT NULL DEFAULT '{}',
  attributes  jsonb NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL,
  deleted_at  timestamptz,
  created_by  uuid REFERENCES users(id),
  updated_by  uuid REFERENCES users(id),
  server_seq  bigint NOT NULL DEFAULT 0
);
-- GiST = the spatial index type; makes "pins inside this box" fast.
CREATE INDEX pins_geom_idx ON pins USING gist (geom);
CREATE INDEX pins_property_idx ON pins (property_id);

-- ---------------------------------------------------------------- hunt logs (Milestone 2)
CREATE TABLE hunt_logs (
  id              uuid PRIMARY KEY,
  property_id     uuid NOT NULL REFERENCES properties(id),
  pin_id          uuid REFERENCES pins(id),
  hunt_date       date NOT NULL,
  start_at        timestamptz,
  end_at          timestamptz,
  species         text[] NOT NULL DEFAULT '{}',   -- 'deer', 'waterfowl', 'turkey', ...
  -- Who was on the hunt. An array instead of a join table so the whole log
  -- syncs as ONE record (simpler offline conflict handling).
  hunter_ids      uuid[] NOT NULL DEFAULT '{}',
  -- Weather at the time of the hunt (auto-filled when online, editable).
  wind_dir_deg    smallint CHECK (wind_dir_deg BETWEEN 0 AND 359),
  wind_speed_ms   real,
  temp_c          real,
  pressure_hpa    real,
  cloud_pct       smallint CHECK (cloud_pct BETWEEN 0 AND 100),
  precip_mm       real,
  weather_source  text CHECK (weather_source IN ('auto', 'manual')),
  animals_seen    text NOT NULL DEFAULT '',
  notes           text NOT NULL DEFAULT '',
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL,
  deleted_at      timestamptz,
  created_by      uuid REFERENCES users(id),
  updated_by      uuid REFERENCES users(id),
  server_seq      bigint NOT NULL DEFAULT 0
);
CREATE INDEX hunt_logs_property_idx ON hunt_logs (property_id, hunt_date);

CREATE TABLE harvests (
  id          uuid PRIMARY KEY,
  hunt_log_id uuid NOT NULL REFERENCES hunt_logs(id),
  species     text NOT NULL,
  count       smallint NOT NULL DEFAULT 1,
  sex         text,
  notes       text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL,
  deleted_at  timestamptz,
  created_by  uuid REFERENCES users(id),
  updated_by  uuid REFERENCES users(id),
  server_seq  bigint NOT NULL DEFAULT 0
);

-- Waterfowl-specific fields, one row per hunt log. Real columns (not JSON)
-- because the predictor v2 does statistics on them.
CREATE TABLE waterfowl_details (
  hunt_log_id      uuid PRIMARY KEY REFERENCES hunt_logs(id),
  ducks_seen       integer,
  ducks_harvested  integer,
  species          text[] NOT NULL DEFAULT '{}',
  flight_first_light  text CHECK (flight_first_light  IN ('none', 'low', 'medium', 'high')),
  flight_mid_morning  text CHECK (flight_mid_morning  IN ('none', 'low', 'medium', 'high')),
  flight_afternoon    text CHECK (flight_afternoon    IN ('none', 'low', 'medium', 'high')),
  worked_decoys    text CHECK (worked_decoys IN ('no', 'some', 'yes')),
  decoy_spread     text NOT NULL DEFAULT '',
  water_condition  text CHECK (water_condition IN ('open', 'partial_ice', 'iced')),
  updated_at       timestamptz NOT NULL,
  server_seq       bigint NOT NULL DEFAULT 0
);

-- ---------------------------------------------------------------- photos (Milestones 2 & 5)
-- One table for pin photos, hunt log photos and trail camera photos.
CREATE TABLE photos (
  id          uuid PRIMARY KEY,
  pin_id      uuid REFERENCES pins(id),
  hunt_log_id uuid REFERENCES hunt_logs(id),
  file_path   text,                 -- relative to the photos volume; NULL until uploaded
  mime_type   text,
  taken_at    timestamptz,          -- from EXIF when available (trail cams)
  width       integer,
  height      integer,
  caption     text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL,
  deleted_at  timestamptz,
  created_by  uuid REFERENCES users(id),
  updated_by  uuid REFERENCES users(id),
  server_seq  bigint NOT NULL DEFAULT 0
);
CREATE INDEX photos_pin_idx ON photos (pin_id, taken_at);

-- ---------------------------------------------------------------- stand assignments (Milestone 5)
CREATE TABLE stand_assignments (
  id          uuid PRIMARY KEY,
  pin_id      uuid NOT NULL REFERENCES pins(id),
  user_id     uuid NOT NULL REFERENCES users(id),
  hunt_date   date NOT NULL,
  start_at    timestamptz,
  end_at      timestamptz,
  note        text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL,
  deleted_at  timestamptz,
  created_by  uuid REFERENCES users(id),
  updated_by  uuid REFERENCES users(id),
  server_seq  bigint NOT NULL DEFAULT 0
);
CREATE INDEX stand_assignments_date_idx ON stand_assignments (hunt_date);

-- ---------------------------------------------------------------- GPS tracks (Milestone 5)
CREATE TABLE tracks (
  id          uuid PRIMARY KEY,
  property_id uuid REFERENCES properties(id),
  name        text NOT NULL DEFAULT '',
  kind        text NOT NULL DEFAULT 'walk' CHECK (kind IN ('walk', 'blood_trail', 'other')),
  -- LineStringM: each vertex carries an "M" (measure) value; we store the
  -- GPS fix time there as Unix seconds, so a track keeps its timing.
  geom        geometry(LineStringM, 4326),
  started_at  timestamptz,
  ended_at    timestamptz,
  notes       text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL,
  deleted_at  timestamptz,
  created_by  uuid REFERENCES users(id),
  updated_by  uuid REFERENCES users(id),
  server_seq  bigint NOT NULL DEFAULT 0
);

-- ---------------------------------------------------------------- forecasts (Milestone 3)
-- Written only by the server's scheduled worker, never by phones, so these
-- don't need the client-UUID / soft-delete conventions.
CREATE TABLE forecast_snapshots (
  id          bigserial PRIMARY KEY,
  property_id uuid REFERENCES properties(id),
  location_name text NOT NULL,          -- 'property' or a north location's name
  location    geometry(Point, 4326) NOT NULL,
  source      text NOT NULL,            -- 'open-meteo', 'nws'
  fetched_at  timestamptz NOT NULL DEFAULT now(),
  hourly      jsonb NOT NULL            -- raw hourly arrays as returned by the API
);
CREATE INDEX forecast_snapshots_lookup_idx ON forecast_snapshots (property_id, location_name, fetched_at DESC);

CREATE TABLE predictions (
  id           bigserial PRIMARY KEY,
  property_id  uuid NOT NULL REFERENCES properties(id),
  generated_at timestamptz NOT NULL DEFAULT now(),
  forecast_fetched_at timestamptz NOT NULL,
  config_hash  text NOT NULL,           -- which scoring config produced it
  days         jsonb NOT NULL           -- per-day scores, windows, reasons, blind picks
);
CREATE INDEX predictions_property_idx ON predictions (property_id, generated_at DESC);

-- ---------------------------------------------------------------- triggers
-- Stamp server_seq on every write to a synced table.
CREATE TRIGGER users_seq             BEFORE INSERT OR UPDATE ON users             FOR EACH ROW EXECUTE FUNCTION set_server_seq();
CREATE TRIGGER properties_seq        BEFORE INSERT OR UPDATE ON properties        FOR EACH ROW EXECUTE FUNCTION set_server_seq();
CREATE TRIGGER pins_seq              BEFORE INSERT OR UPDATE ON pins              FOR EACH ROW EXECUTE FUNCTION set_server_seq();
CREATE TRIGGER hunt_logs_seq         BEFORE INSERT OR UPDATE ON hunt_logs         FOR EACH ROW EXECUTE FUNCTION set_server_seq();
CREATE TRIGGER harvests_seq          BEFORE INSERT OR UPDATE ON harvests          FOR EACH ROW EXECUTE FUNCTION set_server_seq();
CREATE TRIGGER waterfowl_details_seq BEFORE INSERT OR UPDATE ON waterfowl_details FOR EACH ROW EXECUTE FUNCTION set_server_seq();
CREATE TRIGGER photos_seq            BEFORE INSERT OR UPDATE ON photos            FOR EACH ROW EXECUTE FUNCTION set_server_seq();
CREATE TRIGGER stand_assignments_seq BEFORE INSERT OR UPDATE ON stand_assignments FOR EACH ROW EXECUTE FUNCTION set_server_seq();
CREATE TRIGGER tracks_seq            BEFORE INSERT OR UPDATE ON tracks            FOR EACH ROW EXECUTE FUNCTION set_server_seq();
CREATE INDEX properties_seq_idx ON properties (server_seq);
CREATE INDEX pins_seq_idx ON pins (server_seq);
