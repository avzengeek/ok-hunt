// Hunt logs: what happened on a hunt. One log = one record that syncs as a
// unit, including its harvests and waterfowl details (see docs/sync.md).
import { z } from 'zod';

export const HUNT_SPECIES = [
  { key: 'waterfowl', label: 'Ducks / geese' },
  { key: 'deer', label: 'Deer' },
  { key: 'turkey', label: 'Turkey' },
  { key: 'dove', label: 'Dove' },
  { key: 'quail', label: 'Quail' },
  { key: 'hog', label: 'Hog' },
  { key: 'predator', label: 'Coyote / predator' },
  { key: 'fishing', label: 'Fishing' },
  { key: 'other', label: 'Other' },
] as const;
export const HUNT_SPECIES_KEYS = HUNT_SPECIES.map((s) => s.key) as [string, ...string[]];

// Central Flyway regulars in Oklahoma.
export const DUCK_SPECIES = [
  { key: 'mallard', label: 'Mallard' },
  { key: 'gadwall', label: 'Gadwall' },
  { key: 'gw_teal', label: 'Green-winged teal' },
  { key: 'bw_teal', label: 'Blue-winged teal' },
  { key: 'wigeon', label: 'Wigeon' },
  { key: 'pintail', label: 'Pintail' },
  { key: 'shoveler', label: 'Shoveler' },
  { key: 'wood_duck', label: 'Wood duck' },
  { key: 'redhead', label: 'Redhead' },
  { key: 'canvasback', label: 'Canvasback' },
  { key: 'scaup', label: 'Scaup' },
  { key: 'ringneck', label: 'Ring-necked duck' },
  { key: 'bufflehead', label: 'Bufflehead' },
  { key: 'goldeneye', label: 'Goldeneye' },
  { key: 'merganser', label: 'Merganser' },
  { key: 'canada_goose', label: 'Canada goose' },
  { key: 'snow_goose', label: 'Snow / Ross goose' },
  { key: 'white_front', label: 'White-fronted goose' },
] as const;
export const DUCK_SPECIES_KEYS = DUCK_SPECIES.map((s) => s.key) as [string, ...string[]];

export const FLIGHT_LEVELS = ['none', 'low', 'medium', 'high'] as const;
export const WORKED_DECOYS = ['no', 'some', 'yes'] as const;
export const WATER_CONDITIONS = [
  { key: 'open', label: 'Open' },
  { key: 'partial_ice', label: 'Some ice' },
  { key: 'iced', label: 'Iced over' },
] as const;
export const HARVEST_SEXES = ['male', 'female', 'unknown'] as const;

const isoDateTime = z.iso.datetime({ offset: true });
const count = z.number().int().min(0).max(10000).nullable().default(null);
const flight = z.enum(FLIGHT_LEVELS).nullable().default(null);

export const harvestSchema = z.object({
  species: z.string().trim().min(1).max(60),
  count: z.number().int().min(1).max(1000).default(1),
  sex: z.enum(HARVEST_SEXES).nullable().default(null),
  notes: z.string().max(1000).default(''),
  /** Who took it (Milestone 10, for bag limits). null = the log's hunter. */
  hunter_id: z.uuid().nullable().default(null),
});
export type Harvest = z.infer<typeof harvestSchema>;

export const waterfowlSchema = z.object({
  ducks_seen: count,
  ducks_harvested: count,
  species: z.array(z.enum(DUCK_SPECIES_KEYS)).max(DUCK_SPECIES.length).default([]),
  flight_first_light: flight,
  flight_mid_morning: flight,
  flight_afternoon: flight,
  worked_decoys: z.enum(WORKED_DECOYS).nullable().default(null),
  decoy_spread: z.string().max(500).default(''),
  water_condition: z.enum(WATER_CONDITIONS.map((w) => w.key) as [string, ...string[]]).nullable().default(null),
});
export type WaterfowlDetails = z.infer<typeof waterfowlSchema>;

/** Weather as stored: metric, any field may be unknown. */
export const weatherFieldsSchema = z.object({
  wind_dir_deg: z.number().int().min(0).max(359).nullable().default(null),
  wind_speed_ms: z.number().min(0).max(100).nullable().default(null),
  temp_c: z.number().min(-60).max(60).nullable().default(null),
  pressure_hpa: z.number().min(850).max(1100).nullable().default(null),
  cloud_pct: z.number().int().min(0).max(100).nullable().default(null),
  precip_mm: z.number().min(0).max(500).nullable().default(null),
});
export type WeatherFields = z.infer<typeof weatherFieldsSchema>;

export const huntLogInputSchema = z
  .object({
    updated_at: isoDateTime,
    property_id: z.uuid(),
    pin_id: z.uuid().nullable().default(null),
    hunt_date: z.iso.date(),
    start_at: isoDateTime.nullable().default(null),
    end_at: isoDateTime.nullable().default(null),
    species: z.array(z.enum(HUNT_SPECIES_KEYS)).max(HUNT_SPECIES.length).default([]),
    hunter_ids: z.array(z.uuid()).max(30).default([]),
    weather_source: z.enum(['auto', 'manual']).nullable().default(null),
    animals_seen: z.string().max(5000).default(''),
    notes: z.string().max(10000).default(''),
    harvests: z.array(harvestSchema).max(50).default([]),
    /** null = not a waterfowl hunt (no duck details). */
    waterfowl: waterfowlSchema.nullable().default(null),
    // Milestone 7: counts for deer hunts and fishing trips, so the deer and
    // fish forecasts can learn from logs later, like the duck one does.
    deer_seen: count,
    bucks_seen: count,
    fish_caught: count,
    /** Measured water temperature, °C like the other weather (the app shows °F). */
    water_temp_c: z.number().min(-2).max(45).nullable().default(null),
  })
  .extend(weatherFieldsSchema.shape)
  .refine((l) => !l.start_at || !l.end_at || l.end_at >= l.start_at, {
    message: 'The end time is before the start time.',
    path: ['end_at'],
  });
export type HuntLogInput = z.infer<typeof huntLogInputSchema>;

export interface HuntLog extends Omit<HuntLogInput, 'updated_at'> {
  id: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  created_by: string | null;
  updated_by: string | null;
  created_by_name: string | null;
  server_seq: string;
  /** Name of the linked pin, for lists. */
  pin_name: string | null;
}

/** What GET /api/weather/at returns. */
export interface WeatherAt extends WeatherFields {
  /** The hour the values are for (ISO, UTC). */
  time: string;
  source: 'open-meteo-forecast' | 'open-meteo-archive';
}
