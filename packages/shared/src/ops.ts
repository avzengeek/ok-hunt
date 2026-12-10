// Server health, as GET /api/admin/health returns it (Milestone 8).
// Made by apps/server/src/monitor.ts; shown under Menu > Server health.

export interface Problem {
  /** Stable key, e.g. "backup_old", used to alert once a day. */
  kind: string;
  /** One plain sentence: what's wrong and what to do. */
  text: string;
}

export interface Disk { free_bytes: number; total_bytes: number }

export interface Health {
  checked_at: string;
  started_at: string;
  problems: Problem[];
  backup: {
    last: { started_at: string; ok: boolean; verified: boolean; file: string; db_bytes: number | null; photo_files: number | null; message: string } | null;
    last_ok_at: string | null;
    disk: Disk | null;
  };
  /** The disk holding the app's photos and tile cache. */
  data_disk: Disk | null;
  database_bytes: number;
  counts: { pins: number; hunt_logs: number; photos: number; tracks: number; users: number };
  forecasts: { property: string; updated_at: string | null }[];
}
