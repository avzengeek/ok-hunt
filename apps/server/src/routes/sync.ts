// Download side of offline sync (see docs/sync.md).
//
//   GET /api/sync?since=<bookmark>
//
// Returns every record changed after the bookmark, INCLUDING deleted ones (so
// phones learn about deletes), plus the new bookmark. Every write to a synced
// table gets the next number from one global counter (server_seq), so "what
// changed since N" is a simple WHERE server_seq > N.
//
// The phone asks with since=0 (everything) each time the app opens and with
// its bookmark in between. The full download on open is cheap for one
// ranch's worth of data, and it also catches the rare row that committed out
// of order while an earlier sync was reading.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { SyncChanges, User } from '@ok-hunt/shared';
import type { Sql } from '../db';
import { userColumns } from '../auth';
import { selectProperties } from './properties';
import { selectPins } from './pins';
import { selectLogs } from './huntLogs';
import { selectPhotos } from './photos';
import { selectTracks } from './tracks';
import { selectAssignments } from './standAssignments';
import { selectSeasons } from './seasons';

const query = z.object({ since: z.coerce.number().int().min(0).default(0) });

export async function syncRoutes(app: FastifyInstance, sql: Sql) {
  app.get('/api/sync', async (req): Promise<SyncChanges> => {
    const { since } = query.parse(req.query);
    const [properties, pins, hunt_logs, photos, tracks, stand_assignments, seasons, users] = await Promise.all([
      sql`${selectProperties(sql)} WHERE p.server_seq > ${since}`,
      sql`${selectPins(sql)} WHERE p.server_seq > ${since}`,
      // A log's waterfowl row is always written together with the log, so the
      // log's own server_seq is enough.
      sql`${selectLogs(sql)} WHERE h.server_seq > ${since}`,
      sql`${selectPhotos(sql)} WHERE ph.server_seq > ${since}`,
      sql`${selectTracks(sql)} WHERE t.server_seq > ${since}`,
      sql`${selectAssignments(sql)} WHERE a.server_seq > ${since}`,
      sql`${selectSeasons(sql)} WHERE s.server_seq > ${since}`,
      sql<(User & { server_seq: string })[]>`
        SELECT ${userColumns(sql)}, u.server_seq FROM users u
        WHERE u.server_seq > ${since} AND u.password_hash IS NOT NULL`,
    ]);
    let seq = since;
    for (const list of [properties, pins, hunt_logs, photos, tracks, stand_assignments, seasons, users]) {
      for (const row of list) seq = Math.max(seq, Number(row.server_seq));
    }
    return { seq, properties, pins, hunt_logs, photos, tracks, stand_assignments, seasons, users } as unknown as SyncChanges;
  });
}
