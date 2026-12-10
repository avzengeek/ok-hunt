// DUCK FORECAST SETTINGS
//
// Every number the duck forecast uses lives here, with the reason for it.
// Each day starts at `baseScore`; each factor that applies adds or subtracts
// its points; the total is kept between 1 and 10.
//
// To tune it on your server WITHOUT changing code, put a JSON file with only
// the values you want to change next to docker-compose.yml, e.g.
//     { "coldFront": { "points": 3 }, "fullMoon": { "enabled": true } }
// and point PREDICTOR_CONFIG at it (see README). Anything left out keeps the
// default below.
//
// Units are the ones hunters use: °F, mph, inches, inches of mercury... except
// pressure CHANGES, which are in hPa (millibars), because 1 hPa is a nicer
// step than 0.03 inHg. (Weather maps in hPa: 1013 = normal, 1030 = strong high.)
// None of these are scientific truths: they're a reasonable starting point from
// waterfowl hunting experience, meant to be adjusted, and Milestone 6 will add
// a correction learned from your own hunt logs.

export const DEFAULT_PREDICTOR_CONFIG = {
  baseScore: 5,

  /** A cold front: the single strongest push of new birds down the flyway.
   *  Counted when, around the morning hunt, ALL of these are true:
   *  the temperature fell at least `minTempDropF` within 24 hours, the wind
   *  blows from the north half of the compass, and pressure fell (the front
   *  arriving) then rose again (cold, dense air behind it). */
  coldFront: { points: 2.5, minTempDropF: 10, pressureFallHpa: 1.5, pressureRiseHpa: 2 },

  /** Wind from N, NE or NW at first light. Helps migration and keeps
   *  birds moving between water and fields. */
  northWind: { points: 1 },

  /** Cooling trend: today's daytime average vs. the previous two days.
   *  Points grow with the drop, up to `maxPoints` at `fullAtDropF`.
   *  Drops smaller than `minDropF` don't count. */
  tempDrop: { maxPoints: 1, fullAtDropF: 15, minDropF: 3 },

  /** Low clouds: ducks fly lower and keep moving later into the morning. */
  overcast: { points: 1, minCloudPct: 70 },

  /** Morning wind speed. A good breeze moves birds and makes decoys look
   *  alive; dead calm leaves birds sitting; a gale shuts flights down. */
  wind: {
    goodMinMph: 8, goodMaxMph: 25, goodPoints: 1,
    calmBelowMph: 5, calmPoints: -1,
    galeAboveMph: 30, galePoints: -1,
  },

  /** Rain or snow during shooting hours (inches of water). A drizzle or
   *  light snow keeps birds flying; a downpour keeps them down. */
  precip: { lightMinIn: 0.01, heavyMinIn: 0.3, lightPoints: 0.5, heavyPoints: -0.5 },

  /** Hard freeze up the flyway: when water freezes in Kansas, Nebraska and
   *  the Dakotas, those birds have to move south. Counted when any
   *  check-in location had at least `minDays` nights at or below
   *  `maxTempF` during the last `lookbackDays` days. */
  northFreeze: { points: 1.5, maxTempF: 20, minDays: 2, lookbackDays: 3 },

  /** Local ice risk: a long stretch below `belowTempF` can lock up ponds
   *  and sloughs, pushing ducks to big water or rivers. */
  localIce: { points: -2, belowTempF: 28, minHours: 36 },

  /** "Bluebird" day: clear sky, little wind, high steady pressure. Birds
   *  fly high, early and briefly, if at all. */
  bluebird: { points: -1.5, maxCloudPct: 25, maxWindMph: 8, minPressureHpa: 1022, maxPressureChangeHpa: 2 },

  /** Bright moon: ducks may feed at night and fly less at dawn. The
   *  evidence is weak, so it's off unless you switch it on. */
  fullMoon: { enabled: false, points: -0.25, minIllumination: 0.9 },

  /** Time-of-day windows, relative to the day's score. Ducks fly most at
   *  first light, rest midday, and move again before sunset. Midday is
   *  less dead in stormy, cloudy weather. */
  windows: { morningAdjust: 0.5, middayAdjust: -1.5, middayStormyAdjust: -0.5, eveningAdjust: -0.5 },

  /** Score needed for each word (below `fair` is Poor). */
  labels: { fair: 4, good: 6, great: 8 },

  /** LEARNING FROM YOUR HUNT LOGS (Milestone 6). See learning.ts.
   *  Each logged duck hunt gets an "outcome" score from how much the birds
   *  flew and how many you saw; the forecast is nudged toward what your
   *  hunts showed. `priorHunts` is how many hunts' worth of "no change" we
   *  start out believing: with 2 logged hunts the effect is small, with 30
   *  it's close to the full average. Caps stop a few odd days taking over. */
  learning: {
    enabled: true,
    priorHunts: 8,
    minHuntsPerFactor: 3,
    maxFactorAdjust: 1,
    maxTotalAdjust: 2,
    /** How a flight level translates to a 1-10 outcome. */
    flightScores: { none: 1, low: 4, medium: 6.5, high: 9 },
    /** Seeing this many ducks (or more) counts as a 10. */
    ducksSeenForTen: 150,
  },
};

export type PredictorConfig = typeof DEFAULT_PREDICTOR_CONFIG;

type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K] };
export type PredictorConfigOverrides = DeepPartial<PredictorConfig>;

/** Defaults with any overrides laid on top. Unknown keys are ignored. */
export function mergeConfig(overrides: PredictorConfigOverrides = {}): PredictorConfig {
  const merge = (base: Record<string, unknown>, over: Record<string, unknown>): Record<string, unknown> => {
    const out: Record<string, unknown> = { ...base };
    for (const [k, v] of Object.entries(over ?? {})) {
      if (!(k in base)) continue;
      const b = base[k];
      if (b && typeof b === 'object') {
        if (v && typeof v === 'object') out[k] = merge(b as Record<string, unknown>, v as Record<string, unknown>);
      } else if (typeof v === typeof b) {
        out[k] = v;
      }
    }
    return out;
  };
  return merge(DEFAULT_PREDICTOR_CONFIG, overrides as Record<string, unknown>) as PredictorConfig;
}

/** Where to check for a hard freeze, north along the Central Flyway from
 *  Oklahoma. Editable per property. */
export const DEFAULT_NORTH_LOCATIONS = [
  { name: 'Cheyenne Bottoms, KS', lat: 38.47, lon: -98.66 },
  { name: 'Rainwater Basin, NE', lat: 40.55, lon: -98.1 },
  { name: 'Central South Dakota', lat: 44.37, lon: -100.35 },
  { name: 'Devils Lake, ND', lat: 48.11, lon: -98.87 },
];
