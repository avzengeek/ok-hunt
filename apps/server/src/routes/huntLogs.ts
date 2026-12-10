// Hunt logs.
//
//   GET    /api/hunt-logs?property_id=…[&pin_id=…]   newest first
//   GET    /api/hunt-logs/:id
//   PUT    /api/hunt-logs/:id    upsert (last-write-wins), body = HuntLogInput
//   DELETE /api/hunt-logs/:id    soft delete
//
// A log is ONE document to the app: its harvests (a JSON list) and its
// waterfowl details (a separate table, with real columns so the duck
// predictor can do statistics on them) are saved in the same transaction,
// and only if the log itself won last-write-wins.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { deleteInputSchema, huntLogInputSchema, type HuntLog } from '@ok-hunt/shared';
import type { Sql } from '../db';
import { currentUserId } from '../auth';
import { HttpError } from '../errors';

const idParams = z.object({ id: z.uuid() });
const listQuery = z.object({ property_id: z.uuid(), pin_id: z.uuid().optional() });

export function selectLogs(sql: Sql) {
  return sql`
    SELECT h.id, h.property_id, h.pin_id, to_char(h.hunt_date, 'YYYY-MM-DD') AS hunt_date,
           h.start_at, h.end_at, h.species, h.hunter_ids,
           h.wind_dir_deg, h.wind_speed_ms, h.temp_c, h.pressure_hpa, h.cloud_pct, h.precip_mm,
           h.weather_source, h.animals_seen, h.notes, h.harvests,
           h.deer_seen, h.bucks_seen, h.fish_caught, h.water_temp_c,
           -- The waterfowl row as a JSON object, or null when there isn't one.
           CASE WHEN w.hunt_log_id IS NULL THEN NULL ELSE json_build_object(
             'ducks_seen', w.ducks_seen, 'ducks_harvested', w.ducks_harvested, 'species', w.species,
             'flight_first_light', w.flight_first_light, 'flight_mid_morning', w.flight_mid_morning,
             'flight_afternoon', w.flight_afternoon, 'worked_decoys', w.worked_decoys,
             'decoy_spread', w.decoy_spread, 'water_condition', w.water_condition) END AS waterfowl,
           h.created_at, h.updated_at, h.deleted_at, h.created_by, h.updated_by, h.server_seq,
           u.display_name AS created_by_name, p.name AS pin_name
    FROM hunt_logs h
    LEFT JOIN waterfowl_details w ON w.hunt_log_id = h.id
    LEFT JOIN users u ON u.id = h.created_by
    LEFT JOIN pins p ON p.id = h.pin_id AND p.deleted_at IS NULL`;
}

export async function getHuntLog(sql: Sql, id: string): Promise<HuntLog | undefined> {
  const [row] = await sql<HuntLog[]>`${selectLogs(sql)} WHERE h.id = ${id}`;
  return row;
}

export async function huntLogRoutes(app: FastifyInstance, sql: Sql) {
  app.get('/api/hunt-logs', async (req) => {
    const { property_id, pin_id } = listQuery.parse(req.query);
    return sql<HuntLog[]>`
      ${selectLogs(sql)}
      WHERE h.property_id = ${property_id} AND h.deleted_at IS NULL
        ${pin_id ? sql`AND h.pin_id = ${pin_id}` : sql``}
      ORDER BY h.hunt_date DESC, h.start_at DESC NULLS LAST, h.created_at DESC`;
  });

  app.get('/api/hunt-logs/:id', async (req) => {
    const { id } = idParams.parse(req.params);
    const row = await getHuntLog(sql, id);
    if (!row || row.deleted_at) throw new HttpError(404, 'Hunt log not found');
    return row;
  });

  app.put('/api/hunt-logs/:id', async (req) => {
    const { id } = idParams.parse(req.params);
    const l = huntLogInputSchema.parse(req.body);
    const userId = currentUserId(req);

    const [property] = await sql`SELECT deleted_at FROM properties WHERE id = ${l.property_id}`;
    if (!property || property.deleted_at) throw new HttpError(400, 'That property does not exist (or was deleted).');
    if (l.pin_id) {
      const [pin] = await sql`SELECT property_id FROM pins WHERE id = ${l.pin_id}`;
      if (!pin || pin.property_id !== l.property_id) throw new HttpError(400, 'That pin is not on this property.');
    }

    const applied = await sql.begin(async (tx) => {
      const rows = await tx`
        INSERT INTO hunt_logs (
          id, property_id, pin_id, hunt_date, start_at, end_at, species, hunter_ids,
          wind_dir_deg, wind_speed_ms, temp_c, pressure_hpa, cloud_pct, precip_mm, weather_source,
          animals_seen, notes, harvests, deer_seen, bucks_seen, fish_caught, water_temp_c,
          updated_at, created_by, updated_by)
        VALUES (
          ${id}, ${l.property_id}, ${l.pin_id}, ${l.hunt_date}, ${l.start_at}, ${l.end_at},
          ${l.species}::text[], ${l.hunter_ids}::uuid[],
          ${l.wind_dir_deg}, ${l.wind_speed_ms}, ${l.temp_c}, ${l.pressure_hpa}, ${l.cloud_pct}, ${l.precip_mm},
          ${l.weather_source}, ${l.animals_seen}, ${l.notes}, ${tx.json(l.harvests as never)},
          ${l.deer_seen}, ${l.bucks_seen}, ${l.fish_caught}, ${l.water_temp_c},
          ${l.updated_at}, ${userId}, ${userId})
        ON CONFLICT (id) DO UPDATE SET
          property_id = EXCLUDED.property_id, pin_id = EXCLUDED.pin_id, hunt_date = EXCLUDED.hunt_date,
          start_at = EXCLUDED.start_at, end_at = EXCLUDED.end_at, species = EXCLUDED.species,
          hunter_ids = EXCLUDED.hunter_ids, wind_dir_deg = EXCLUDED.wind_dir_deg,
          wind_speed_ms = EXCLUDED.wind_speed_ms, temp_c = EXCLUDED.temp_c,
          pressure_hpa = EXCLUDED.pressure_hpa, cloud_pct = EXCLUDED.cloud_pct,
          precip_mm = EXCLUDED.precip_mm, weather_source = EXCLUDED.weather_source,
          animals_seen = EXCLUDED.animals_seen, notes = EXCLUDED.notes, harvests = EXCLUDED.harvests,
          deer_seen = EXCLUDED.deer_seen, bucks_seen = EXCLUDED.bucks_seen,
          fish_caught = EXCLUDED.fish_caught, water_temp_c = EXCLUDED.water_temp_c,
          updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by
        WHERE hunt_logs.deleted_at IS NULL
          AND hunt_logs.updated_at <= EXCLUDED.updated_at
        RETURNING id`;
      if (!rows.length) return false;

      const w = l.waterfowl;
      if (!w) {
        await tx`DELETE FROM waterfowl_details WHERE hunt_log_id = ${id}`;
      } else {
        await tx`
          INSERT INTO waterfowl_details (
            hunt_log_id, ducks_seen, ducks_harvested, species, flight_first_light, flight_mid_morning,
            flight_afternoon, worked_decoys, decoy_spread, water_condition, updated_at)
          VALUES (
            ${id}, ${w.ducks_seen}, ${w.ducks_harvested}, ${w.species}::text[], ${w.flight_first_light},
            ${w.flight_mid_morning}, ${w.flight_afternoon}, ${w.worked_decoys}, ${w.decoy_spread},
            ${w.water_condition}, ${l.updated_at})
          ON CONFLICT (hunt_log_id) DO UPDATE SET
            ducks_seen = EXCLUDED.ducks_seen, ducks_harvested = EXCLUDED.ducks_harvested,
            species = EXCLUDED.species, flight_first_light = EXCLUDED.flight_first_light,
            flight_mid_morning = EXCLUDED.flight_mid_morning, flight_afternoon = EXCLUDED.flight_afternoon,
            worked_decoys = EXCLUDED.worked_decoys, decoy_spread = EXCLUDED.decoy_spread,
            water_condition = EXCLUDED.water_condition, updated_at = EXCLUDED.updated_at`;
      }
      return true;
    });
    if (!applied) req.log.warn({ id, updated_at: l.updated_at }, 'Ignored older edit of %s', 'hunt log');
    return { applied, record: await getHuntLog(sql, id) };
  });

  app.delete('/api/hunt-logs/:id', async (req) => {
    const { id } = idParams.parse(req.params);
    const { deleted_at } = deleteInputSchema.parse(req.body ?? {});
    const userId = currentUserId(req);
    const rows = await sql`
      UPDATE hunt_logs SET deleted_at = ${deleted_at}, updated_at = GREATEST(updated_at, ${deleted_at}::timestamptz), updated_by = ${userId}
      WHERE id = ${id} AND deleted_at IS NULL
      RETURNING id`;
    const record = await getHuntLog(sql, id);
    if (!record) throw new HttpError(404, 'Hunt log not found');
    return { applied: rows.length > 0, record };
  });
}
