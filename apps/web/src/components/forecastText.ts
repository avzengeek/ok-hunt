// Small text helpers for showing the forecasts.

/** Two-word names for forecast factors, for the compact "today" card. */
export const FACTOR_SHORT: Record<string, string> = {
  cold_front: 'Cold front',
  north_wind: 'North wind',
  temp_drop: 'Cooling',
  overcast: 'Overcast',
  wind_good: 'Good wind',
  wind_calm: 'Calm',
  wind_gale: 'Gale',
  precip_light: 'Light rain',
  precip_heavy: 'Heavy rain',
  north_freeze: 'Freeze up north',
  local_ice: 'Ice risk',
  bluebird: 'Bluebird',
  full_moon: 'Bright moon',
  your_logs: 'Your logs',
  // Deer
  rut_seeking: 'Pre-rut',
  rut_chasing: 'Rut chasing',
  rut_peak: 'Peak rut',
  rut_second: 'Second rut',
  front_passed: 'Front passed',
  warm_spell: 'Warm spell',
  storm_coming: 'Storm coming',
  wind_strong: 'Strong wind',
  moon_transit: 'Moon timing',
  bright_moon: 'Bright moon',
  // Fish
  water_cold: 'Cold water',
  water_cool: 'Cool water',
  water_prime: 'Prime water temp',
  water_warm: 'Warm water',
  water_hot: 'Hot water',
  water_warming: 'Warming',
  water_cooling: 'Cooling water',
  pre_front: 'Falling pressure',
  post_front: 'Post-front',
  wind_chop: 'Light chop',
  solunar_twilight: 'Solunar',
  solunar_phase: 'Moon phase',
};

/** "Today", "Tomorrow", or "Sat, Dec 12". */
export function dayName(date: string, today: string) {
  const tomorrow = new Date(`${today}T12:00:00Z`);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  if (date === today) return 'Today';
  if (date === tomorrow.toISOString().slice(0, 10)) return 'Tomorrow';
  return new Date(`${date}T12:00:00Z`).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
}

/** Clock time in the property's time zone, e.g. "6:58 AM". */
export const clock = (iso: string, timeZone: string) =>
  new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZone });

/** Today's date (YYYY-MM-DD) in a time zone. */
export const todayIn = (timeZone: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

export function ago(iso: string) {
  const min = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (min < 2) return 'just now';
  if (min < 60) return `${min} minutes ago`;
  const h = Math.round(min / 60);
  return h < 36 ? `${h} hour${h === 1 ? '' : 's'} ago` : `${Math.round(h / 24)} days ago`;
}
