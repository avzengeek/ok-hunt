-- Milestone 8: backups and monitoring.

-- One row per backup attempt, written by the backup container
-- (ops/backup.sh), read by the app's Server health screen and monitor.
CREATE TABLE backup_runs (
  id            bigserial PRIMARY KEY,
  started_at    timestamptz NOT NULL,
  finished_at   timestamptz NOT NULL DEFAULT now(),
  ok            boolean NOT NULL,
  -- Restored into a scratch database and checked, after the dump.
  verified      boolean NOT NULL DEFAULT false,
  file          text NOT NULL DEFAULT '',
  db_bytes      bigint,
  photo_files   integer,
  -- Free space on the disk the backups are written to.
  disk_free_bytes  bigint,
  disk_total_bytes bigint,
  message       text NOT NULL DEFAULT ''
);
CREATE INDEX backup_runs_time_idx ON backup_runs (started_at DESC);

-- Which "server needs attention" alerts went to admins today, so the
-- hourly check doesn't repeat itself.
CREATE TABLE ops_alerts_sent (
  kind    text NOT NULL,
  day     date NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, day)
);
