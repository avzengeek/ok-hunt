// Server health: is everything that should happen on its own actually
// happening? Shown to admins under Menu > Server health, and checked every
// hour so admins' phones get an alert when something needs attention.
//
// WHAT'S CHECKED
//   - Backups: the last one worked, passed its restore test, and is less
//     than 36 hours old (they run nightly; 36 h allows one late night).
//   - Disk space: where photos and tiles are stored, and where backups go.
//     Warned below 10% free or 2 GB, whichever is bigger.
//   - Forecasts: every property's forecast was updated in the last 9 hours
//     (the worker runs every 3; 9 means three runs in a row failed).
//
// Each problem alerts admins at most once a day (ops_alerts_sent).
import { statfs } from 'node:fs/promises';
import type { FastifyBaseLogger } from 'fastify';
import type { Disk, Health, Problem } from '@ok-hunt/shared';
import type { Sql } from './db';
import { sendToUsers, type PushDeps } from './push';

const HOUR = 3600_000;
export const LIMITS = { backupMaxAgeHours: 36, forecastMaxAgeHours: 9, diskMinFreeFraction: 0.1, diskMinFreeBytes: 2e9 };

const startedAt = new Date();

async function diskOf(path: string): Promise<Disk | null> {
  try {
    const s = await statfs(path);
    return { free_bytes: s.bavail * s.bsize, total_bytes: s.blocks * s.bsize };
  } catch {
    return null;
  }
}

const lowDisk = (d: Disk) =>
  d.free_bytes < Math.max(LIMITS.diskMinFreeBytes, d.total_bytes * LIMITS.diskMinFreeFraction);
const gb = (n: number) => `${(n / 1e9).toFixed(1)} GB`;

export async function collectHealth(sql: Sql, dataDir: string, now = new Date()): Promise<Health> {
  type BackupRow = NonNullable<Health['backup']['last']> & { started_at: Date; disk_free_bytes: number | null; disk_total_bytes: number | null };
  const [last] = await sql<BackupRow[]>`
    SELECT started_at, ok, verified, file, db_bytes::float8 AS db_bytes, photo_files, message,
           disk_free_bytes::float8 AS disk_free_bytes, disk_total_bytes::float8 AS disk_total_bytes
    FROM backup_runs ORDER BY started_at DESC LIMIT 1`;
  const [lastOk] = await sql<{ started_at: Date }[]>`
    SELECT started_at FROM backup_runs WHERE ok AND verified ORDER BY started_at DESC LIMIT 1`;
  const [{ bytes }] = await sql<{ bytes: number }[]>`SELECT pg_database_size(current_database())::float8 AS bytes`;
  const [counts] = await sql<Health['counts'][]>`
    SELECT (SELECT count(*) FROM pins WHERE deleted_at IS NULL)::int AS pins,
           (SELECT count(*) FROM hunt_logs WHERE deleted_at IS NULL)::int AS hunt_logs,
           (SELECT count(*) FROM photos WHERE deleted_at IS NULL)::int AS photos,
           (SELECT count(*) FROM tracks WHERE deleted_at IS NULL)::int AS tracks,
           (SELECT count(*) FROM users WHERE deleted_at IS NULL)::int AS users`;
  // Only properties that CAN have a forecast (they have a boundary).
  const forecasts = await sql<{ property: string; updated_at: Date | null }[]>`
    SELECT p.name AS property, max(f.generated_at) AS updated_at
    FROM properties p LEFT JOIN predictions f ON f.property_id = p.id
    WHERE p.deleted_at IS NULL AND p.center IS NOT NULL
    GROUP BY p.id, p.name ORDER BY p.name`;

  const dataDisk = await diskOf(dataDir);
  const backupDisk = last?.disk_total_bytes ? { free_bytes: Number(last.disk_free_bytes), total_bytes: Number(last.disk_total_bytes) } : null;

  // ---- What needs attention ----
  const problems: Problem[] = [];
  const age = (t: Date | string) => (now.getTime() - new Date(t).getTime()) / HOUR;
  if (!last) {
    problems.push({ kind: 'backup_none', text: 'No backup has run yet. Check the backup container is running (see docs/SERVER.md).' });
  } else if (!last.ok || !last.verified) {
    problems.push({ kind: 'backup_failed', text: `The last backup failed: ${last.message || 'no details'} Check "docker compose logs backup".` });
  } else if (age(last.started_at) > LIMITS.backupMaxAgeHours) {
    problems.push({ kind: 'backup_old', text: `No backup for ${Math.round(age(last.started_at))} hours. Check the backup container is running.` });
  }
  if (dataDisk && lowDisk(dataDisk)) {
    problems.push({ kind: 'disk_data', text: `The server's disk is nearly full (${gb(dataDisk.free_bytes)} free). Photos and map tiles can't be saved once it fills.` });
  }
  if (backupDisk && lowDisk(backupDisk)) {
    problems.push({ kind: 'disk_backup', text: `The backup disk is nearly full (${gb(backupDisk.free_bytes)} free). Keep fewer backups or use a bigger disk.` });
  }
  const stale = forecasts.filter((f) => !f.updated_at || age(f.updated_at) > LIMITS.forecastMaxAgeHours);
  if (stale.length) {
    problems.push({ kind: 'forecast_stale', text: `Forecasts haven't updated in over ${LIMITS.forecastMaxAgeHours} hours (${stale.map((f) => f.property).join(', ')}). The weather service may be down, or the server offline.` });
  }

  return {
    checked_at: now.toISOString(),
    started_at: startedAt.toISOString(),
    problems,
    backup: {
      last: last ? {
        started_at: new Date(last.started_at).toISOString(), ok: last.ok, verified: last.verified, file: last.file,
        db_bytes: last.db_bytes, photo_files: last.photo_files, message: last.message,
      } : null,
      last_ok_at: lastOk ? lastOk.started_at.toISOString() : null,
      disk: backupDisk,
    },
    data_disk: dataDisk,
    database_bytes: bytes,
    counts,
    forecasts: forecasts.map((f) => ({ property: f.property, updated_at: f.updated_at ? f.updated_at.toISOString() : null })),
  };
}

/** Alert admins about new problems (each kind at most once a day). Returns the kinds alerted. */
export async function alertAdmins(sql: Sql, push: PushDeps, problems: Problem[], today: string): Promise<string[]> {
  if (!problems.length) return [];
  const admins = await sql<{ id: string }[]>`SELECT id FROM users WHERE role = 'admin' AND deleted_at IS NULL`;
  if (!admins.length) return [];
  const sent: string[] = [];
  for (const p of problems) {
    const claimed = await sql`
      INSERT INTO ops_alerts_sent (kind, day) VALUES (${p.kind}, ${today}) ON CONFLICT DO NOTHING RETURNING kind`;
    if (!claimed.length) continue;
    await sendToUsers(sql, push, admins.map((a) => a.id), {
      title: 'OK Hunt server needs attention',
      body: p.text,
      url: '/?health=1',
      tag: `ops-${p.kind}`,
    });
    sent.push(p.kind);
  }
  return sent;
}

/** Check every hour (first check 5 minutes after start, so a restart that
 *  fixes something doesn't alert about it). */
export function startMonitor(sql: Sql, push: PushDeps, dataDir: string, log: FastifyBaseLogger, everyMs = HOUR) {
  async function check() {
    try {
      const health = await collectHealth(sql, dataDir);
      for (const p of health.problems) log.warn({ kind: p.kind }, p.text);
      const today = health.checked_at.slice(0, 10);
      const sent = await alertAdmins(sql, push, health.problems, today);
      if (sent.length) log.info({ kinds: sent }, 'Server health alert sent to admins');
    } catch (err) {
      log.error(err, 'Health check failed');
    }
  }
  const first = setTimeout(check, 5 * 60_000);
  const timer = setInterval(check, everyMs);
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
