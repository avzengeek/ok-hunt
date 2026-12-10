// Small date helpers for the phone's own time zone (the ranch is in one zone,
// and so are the hunters' phones while they're there).

const pad = (n: number) => String(n).padStart(2, '0');

/** "2026-12-10" for a Date, in the phone's time zone. */
export const localDate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** "Today", "Tomorrow", or e.g. "Sat, Dec 12" for a YYYY-MM-DD date. */
export function dayLabel(date: string, today = localDate(new Date())) {
  if (date === today) return 'Today';
  const t = new Date(`${today}T12:00:00`);
  t.setDate(t.getDate() + 1);
  if (date === localDate(t)) return 'Tomorrow';
  return new Date(`${date}T12:00:00`).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
}

/** "1.2 mi" or "350 ft": distances as US hunters say them. */
export function distanceText(meters: number) {
  const miles = meters / 1609.344;
  return miles >= 0.1 ? `${miles.toFixed(miles < 10 ? 1 : 0)} mi` : `${Math.round(meters * 3.28084)} ft`;
}

/** "1 h 05 min" or "12 min". */
export function durationText(ms: number) {
  const min = Math.round(ms / 60_000);
  return min >= 60 ? `${Math.floor(min / 60)} h ${pad(min % 60)} min` : `${min} min`;
}
