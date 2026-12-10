// Seasons and bag limits (Milestone 10), and counting harvests against them.
//
// Seasons are typed in by you each year (dates and limits change every year,
// so nothing is built in). They're not tied to a property: a limit is per
// hunter, wherever they hunt. A season syncs like a pin: client-made UUID,
// `updated_at` for last-write-wins, soft delete.
//
// Counting happens on the phone, from the hunt logs it already has, so the
// tracker works with no signal. A harvest counts toward a season when:
//   - its log's date is inside the season,
//   - it's the season's kind of game (see harvestKind),
//   - and, for a buck-only or doe-only limit, it's the right sex.
// Whose harvest is it? The hunter picked on the harvest row; if none was
// picked, the log's only hunter; if the log names nobody, whoever wrote it.
// A log with several hunters and no pick can't be split: it's shown as
// "not assigned" so it's still visible.
import { z } from 'zod';
import { HUNT_SPECIES, HUNT_SPECIES_KEYS, type HuntLog } from './huntLogs';

const isoDateTime = z.iso.datetime({ offset: true });

export const LIMIT_PERIODS = [
  { key: 'season', label: 'Per season' },
  { key: 'day', label: 'Per day' },
] as const;
export const LIMIT_SEXES = [
  { key: 'any', label: 'Any' },
  { key: 'male', label: 'Males only (bucks, drakes, gobblers)' },
  { key: 'female', label: 'Females only (does, hens)' },
] as const;
type LimitPeriod = (typeof LIMIT_PERIODS)[number]['key'];
type LimitSex = (typeof LIMIT_SEXES)[number]['key'];

export const seasonInputSchema = z
  .object({
    updated_at: isoDateTime,
    name: z.string().trim().min(1).max(80),
    /** Which kind of game: a hunt log species key ('deer', 'waterfowl', ...). */
    species: z.enum(HUNT_SPECIES_KEYS),
    start_date: z.iso.date(),
    end_date: z.iso.date(),
    /** null = no limit (just count). */
    bag_limit: z.number().int().min(1).max(1000).nullable().default(null),
    limit_per: z.enum(LIMIT_PERIODS.map((p) => p.key) as [LimitPeriod, ...LimitPeriod[]]).default('season'),
    limit_sex: z.enum(LIMIT_SEXES.map((s) => s.key) as [LimitSex, ...LimitSex[]]).default('any'),
    notes: z.string().max(2000).default(''),
  })
  .refine((s) => s.end_date >= s.start_date, { message: 'The season ends before it starts.', path: ['end_date'] });
export type SeasonInput = z.infer<typeof seasonInputSchema>;

export interface Season extends SeasonInput {
  id: string;
  created_at: string;
  deleted_at: string | null;
  created_by: string | null;
  updated_by: string | null;
  server_seq: string;
}

// ------------------------------------------------------------------ what was shot

/** Words that say what kind of game a harvest row is. Checked in order. */
const KIND_WORDS: [string, RegExp][] = [
  ['deer', /\b(deer|bucks?|does?|whitetails?|mule)\b/],
  ['turkey', /\b(turkeys?|gobblers?|jakes?)\b/],
  ['waterfowl', /\b(ducks?|geese|goose|teal|drakes?|mallards?|gadwalls?|wigeon|widgeon|pintails?|shovelers?|spoonbills?|redheads?|canvasbacks?|scaup|bluebills?|ringnecks?|ring-necked|buffleheads?|goldeneyes?|mergansers?|specklebell(y|ies)|snows)\b/],
  ['dove', /\bdoves?\b/],
  ['quail', /\b(quail|bobwhites?)\b/],
  ['hog', /\b(hogs?|pigs?|boars?|sows?)\b/],
  ['predator', /\b(coyotes?|bobcats?|fox|foxes|raccoons?|predators?)\b/],
  ['fishing', /\b(fish|bass|crappie|catfish|cat|perch|bluegill|sunfish|walleye|trout)\b/],
];

/**
 * The kind of game ('deer', 'waterfowl', ...) a harvest row is, from what
 * was typed ("Buck", "Mallard"); if the words don't say, the log's species
 * when it has just one; otherwise 'other'.
 */
export function harvestKind(text: string, logSpecies: string[]): string {
  const t = text.toLowerCase();
  for (const [kind, re] of KIND_WORDS) if (re.test(t)) return kind;
  return logSpecies.length === 1 ? logSpecies[0] : 'other';
}

/** Who a harvest belongs to (see the top of this file); null = can't tell. */
export function harvestHunter(log: Pick<HuntLog, 'hunter_ids' | 'created_by'>, pickedId: string | null | undefined): string | null {
  if (pickedId) return pickedId;
  if (log.hunter_ids.length === 1) return log.hunter_ids[0];
  if (log.hunter_ids.length === 0) return log.created_by;
  return null;
}

// ------------------------------------------------------------------ the tally

export interface HunterTally {
  /** null = harvests on logs with several hunters and no one picked. */
  hunter_id: string | null;
  /** Counted over the whole season so far. */
  total: number;
  /** Counted on `today` only. */
  today: number;
  /** The most on any one day (for daily limits). */
  best_day: number;
}

export type SeasonState = 'upcoming' | 'open' | 'closed';
export type LimitWarning = 'over' | 'at' | 'near' | null;

export interface SeasonTally {
  season: Season;
  state: SeasonState;
  /** Most first. */
  hunters: HunterTally[];
}

type LogForTally = Pick<HuntLog, 'hunt_date' | 'species' | 'harvests' | 'waterfowl' | 'hunter_ids' | 'created_by' | 'deleted_at'>;

/** Count each hunter's harvests for a season, as of `today` (YYYY-MM-DD). */
export function tallySeason(season: Season, logs: LogForTally[], today: string): SeasonTally {
  const state: SeasonState = today < season.start_date ? 'upcoming' : today > season.end_date ? 'closed' : 'open';
  // hunter -> day -> count
  const counts = new Map<string | null, Map<string, number>>();
  const add = (hunter: string | null, day: string, n: number) => {
    const days = counts.get(hunter) ?? new Map<string, number>();
    days.set(day, (days.get(day) ?? 0) + n);
    counts.set(hunter, days);
  };

  for (const log of logs) {
    if (log.deleted_at || log.hunt_date < season.start_date || log.hunt_date > season.end_date) continue;
    let rows = 0;
    for (const h of log.harvests) {
      if (harvestKind(h.species, log.species) !== season.species) continue;
      if (season.limit_sex !== 'any' && h.sex !== season.limit_sex) continue;
      add(harvestHunter(log, h.hunter_id), log.hunt_date, h.count);
      rows += h.count;
    }
    // A duck log with "Ducks shot" filled in but no harvest rows still counts
    // (only when the limit isn't by sex: the number doesn't say which).
    const shot = log.waterfowl?.ducks_harvested ?? 0;
    if (season.species === 'waterfowl' && season.limit_sex === 'any' && rows === 0 && shot > 0) {
      add(harvestHunter(log, null), log.hunt_date, shot);
    }
  }

  const hunters: HunterTally[] = [...counts].map(([hunter_id, days]) => ({
    hunter_id,
    total: [...days.values()].reduce((a, b) => a + b, 0),
    today: days.get(today) ?? 0,
    best_day: Math.max(0, ...days.values()),
  }));
  hunters.sort((a, b) => b.total - a.total);
  return { season, state, hunters };
}

/**
 * Is this hunter at or close to the limit? For a daily limit, it's today
 * that matters. "Near" = one away (only for limits of 2 or more).
 */
export function limitWarning(season: Season, t: HunterTally): LimitWarning {
  if (season.bag_limit === null) return null;
  const n = season.limit_per === 'day' ? t.today : t.total;
  if (n > season.bag_limit) return 'over';
  if (n === season.bag_limit) return 'at';
  if (season.bag_limit >= 2 && n === season.bag_limit - 1) return 'near';
  return null;
}

/** "Deer", "Ducks / geese", ... */
export const speciesLabel = (key: string) => HUNT_SPECIES.find((s) => s.key === key)?.label ?? key;
