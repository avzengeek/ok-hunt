// The evening-before plan alert (Milestone 10).
//
// Between 7 and 10 PM at the property, everyone booked on a stand tomorrow
// gets one notification with their plan: the stand, the wind at their sit
// and whether it suits the stand, legal light, and the best forecast. Only
// phones that turned on "Tomorrow's plan" (topic 'plan') get it.
//
// It runs every hour; push_alerts_sent (one row per property, day and
// hunter) makes sure nobody gets it twice.
import type { FastifyBaseLogger } from 'fastify';
import {
  dayPlan, localDay, planMessage,
  type DayForecast, type ForecastSpecies, type Pin, type Prediction, type StandAssignment,
} from '@ok-hunt/shared';
import type { Sql } from './db';
import { sendToUsers, type PushDeps } from './push';
import { selectAssignments } from './routes/standAssignments';
import { selectPins } from './routes/pins';
import { loadWind } from './routes/wind';

const HOUR = 3_600_000;
export const PLAN_HOURS = { from: 19, to: 22 }; // local time, [from, to)

const localHour = (now: Date, timezone: string) =>
  Number(new Intl.DateTimeFormat('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: timezone }).format(now));

/** Send tomorrow's plans that are due. Returns who got one, per property. */
export async function sendPlanAlerts(sql: Sql, push: PushDeps, now = new Date()) {
  const sent: { property_id: string; user_id: string }[] = [];
  const properties = await sql<{ id: string; name: string; timezone: string }[]>`
    SELECT id, name, timezone FROM properties WHERE deleted_at IS NULL`;
  for (const p of properties) {
    const hour = localHour(now, p.timezone);
    if (hour < PLAN_HOURS.from || hour >= PLAN_HOURS.to) continue;
    const tomorrow = localDay(now.getTime(), p.timezone, 1);

    const assignments = await sql<StandAssignment[]>`
      ${selectAssignments(sql)}
      WHERE p.property_id = ${p.id} AND a.deleted_at IS NULL AND a.hunt_date = ${tomorrow}`;
    if (!assignments.length) continue;
    const pins = await sql<Pin[]>`${selectPins(sql)} WHERE p.property_id = ${p.id} AND p.deleted_at IS NULL`;
    const predictions: Partial<Record<ForecastSpecies, Prediction>> = {};
    const rows = await sql<{ species: ForecastSpecies; days: DayForecast[] }[]>`
      SELECT DISTINCT ON (species) species, days FROM predictions
      WHERE property_id = ${p.id} ORDER BY species, generated_at DESC`;
    for (const r of rows) predictions[r.species] = { days: r.days } as unknown as Prediction;
    const wind = await loadWind(sql, p.id, new Date(now.getTime() + 12 * HOUR));

    const plan = dayPlan({ date: tomorrow, predictions, assignments, pins, wind: wind?.hours ?? null });
    for (const userId of new Set(plan.sits.map((s) => s.user_id))) {
      const body = planMessage(plan, userId, p.timezone);
      if (!body) continue;
      const claimed = await sql`
        INSERT INTO push_alerts_sent (property_id, day, kind) VALUES (${p.id}, ${tomorrow}, ${'plan:' + userId})
        ON CONFLICT DO NOTHING RETURNING day`;
      if (!claimed.length) continue;
      await sendToUsers(sql, push, [userId], {
        title: `Tomorrow at ${p.name}`, body, url: `/?plan=1&property=${p.id}`, tag: `plan-${tomorrow}`,
      }, 'plan');
      sent.push({ property_id: p.id, user_id: userId });
    }
  }
  return sent;
}

/** Check every hour (the first check 2 minutes after start). */
export function startPlanAlerts(sql: Sql, push: PushDeps, log: FastifyBaseLogger, everyMs = HOUR) {
  async function check() {
    try {
      const sent = await sendPlanAlerts(sql, push);
      if (sent.length) log.info({ count: sent.length }, "Sent tomorrow's plan alerts");
    } catch (err) {
      log.error(err, 'Plan alerts failed');
    }
  }
  const first = setTimeout(check, 2 * 60_000);
  const timer = setInterval(check, everyMs);
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
