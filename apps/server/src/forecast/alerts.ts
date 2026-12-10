// "Great duck day coming" alerts, sent after the forecast worker scores a
// property.
//
// RULES
//   - Only for TOMORROW and the DAY AFTER. Today is too late to plan for (the
//     worker may run at 3 pm), and forecasts further out change too much.
//   - Only days rated Great (score >= labels.great in the predictor config).
//   - Each property + day is announced once, ever: the worker runs every 3
//     hours and would otherwise repeat itself. If a day drops out of Great
//     and comes back, there's no second alert (better quiet than noisy).
//   - Everyone with alerts turned on gets it (it's one ranch, one group).
import type { DayForecast } from '@ok-hunt/shared';
import type { Sql } from '../db';
import { sendToUsers, type PushDeps, type SendReport } from '../push';

/** Days worth announcing out of a fresh forecast (days[0] is today). */
export function alertWorthyDays(days: DayForecast[]): DayForecast[] {
  return days.slice(1, 3).filter((d) => d.label === 'Great');
}

/** "Tomorrow", or the weekday name ("Saturday"). */
function dayName(date: string, today: string) {
  const t = Date.parse(`${today}T12:00:00Z`);
  const d = Date.parse(`${date}T12:00:00Z`);
  if (d - t === 86400_000) return 'Tomorrow';
  return new Date(d).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
}

/** The notification text for one great day. */
export function alertMessage(propertyName: string, propertyId: string, day: DayForecast, today: string) {
  const name = dayName(day.date, today);
  // The single biggest reason it scores well, e.g. "Hard freeze up north…".
  const best = [...day.factors].sort((a, b) => b.points - a.points)[0];
  const s = day.summary;
  const wind = s.wind_from && s.wind_mph !== null ? ` ${s.wind_from} wind ${Math.round(s.wind_mph)} mph at first light.` : '';
  return {
    title: `${name} looks great for ducks`,
    body: `${propertyName}: ${day.score}/10.${best && best.points > 0 ? ` ${best.text}` : ''}${wind}`,
    url: `/?forecast=${propertyId}`,
    tag: `great-${day.date}`,
  };
}

/** Send any new great-day alerts for one property. Returns what was sent. */
export async function sendGreatDayAlerts(sql: Sql, push: PushDeps, propertyId: string, days: DayForecast[]) {
  const worthy = alertWorthyDays(days);
  if (!worthy.length || !days.length) return [];
  const [{ n }] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM push_subscriptions`;
  // Nobody listening: don't use up the alert, so a hunter who turns alerts
  // on later still hears about the day.
  if (n === 0) return [];
  const [p] = await sql<{ name: string }[]>`SELECT name FROM properties WHERE id = ${propertyId}`;

  const sent: { date: string; report: SendReport }[] = [];
  for (const day of worthy) {
    // Claim the alert first. If the row already exists this returns nothing
    // and we skip: that makes "once per day" hold even if two workers ran.
    const claimed = await sql`
      INSERT INTO push_alerts_sent (property_id, day, kind) VALUES (${propertyId}, ${day.date}, 'great_day')
      ON CONFLICT DO NOTHING RETURNING day`;
    if (!claimed.length) continue;
    const report = await sendToUsers(sql, push, 'all', alertMessage(p.name, propertyId, day, days[0].date));
    sent.push({ date: day.date, report });
  }
  return sent;
}
