// FORECAST SETTINGS: ducks (top level), deer (`deer`) and fish (`fish`)
//
// Every number the forecasts use lives here, with the reason for it.
// Each day starts at `baseScore`; each factor that applies adds or subtracts
// its points; the total is kept between 1 and 10.
//
// To tune it on your server WITHOUT changing code, put a JSON file with only
// the values you want to change next to docker-compose.yml, e.g.
//     { "coldFront": { "points": 3 }, "deer": { "moon": { "enabled": false } } }
// and point PREDICTOR_CONFIG at it (see README). Anything left out keeps the
// default below.
//
// Units are the ones hunters use: °F, mph, inches, inches of mercury... except
// pressure CHANGES, which are in hPa (millibars), because 1 hPa is a nicer
// step than 0.03 inHg. (Weather maps in hPa: 1013 = normal, 1030 = strong high.)
// None of these are scientific truths: they're a reasonable starting point from
// hunting and fishing experience, meant to be adjusted. The duck forecast
// also learns from your duck hunt logs (Milestone 6).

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

  // ================================================================ DEER
  // Whitetails in Oklahoma. Same idea: start at baseScore, add factors.
  deer: {
    baseScore: 5,

    /** Rut phases by calendar date (MM-DD, inclusive). ODWC: statewide the
     *  rut peaks in the second week of November, with peak breeding around
     *  Nov 15 (from fawn birth dates). Unbred does come back into heat about
     *  28 days later: the "second rut" in mid-December. The northwest runs a
     *  few days later than the southeast; shift these if your bucks do. */
    rut: {
      seeking: { from: '10-20', to: '11-03', points: 0.5, text: 'Pre-rut: bucks are scraping and starting to cruise for does.' },
      chasing: { from: '11-04', to: '11-12', points: 1.5, text: 'Rut chasing phase: bucks on their feet all day.' },
      peak: { from: '11-13', to: '11-22', points: 1, text: 'Peak breeding: many bucks are locked down with does, but cruisers move all day.' },
      post: { from: '11-23', to: '12-05', points: 0, text: 'Post-rut: tired bucks go back to food and cover.' },
      second: { from: '12-06', to: '12-20', points: 0.5, text: 'Second rut: unbred does come back into heat about 28 days later.' },
    },

    /** Cooler than the last two days: deer feed more in the cold.
     *  Points grow with the drop, up to `maxPoints` at `fullAtDropF`. */
    tempDrop: { maxPoints: 1, fullAtDropF: 15, minDropF: 5 },

    /** A front just went through (big temperature drop, pressure fell then
     *  rose). Deer often move hard the first evening or morning after. */
    frontPassed: { points: 1, minTempDropF: 10, pressureFallHpa: 1.5, pressureRiseHpa: 2 },

    /** Pressure falling ahead of a storm: deer often feed before it hits. */
    stormComing: { points: 0.5, fallHpa: 3 },

    /** Unusually warm: deer bed in the shade and move after dark. Counted if
     *  the high is `aboveRecentF` above the past 5 days' highs, or at least
     *  `hotF` from November to February. */
    warmSpell: { points: -1, aboveRecentF: 10, hotF: 75 },

    /** Strong wind: deer hold tight and can't hear danger coming. */
    wind: { strongAboveMph: 20, strongPoints: -1 },

    /** A downpour keeps deer bedded (they often move right after). */
    precip: { heavyMinIn: 0.3, heavyPoints: -0.5 },

    /** The moon: weak evidence, so small points. Some hunters see more
     *  movement when the moon is overhead or underfoot near dawn or dusk;
     *  a bright moon lets deer feed all night, so dawn movement may be short. */
    moon: { enabled: true, transitPoints: 0.25, transitWithinMin: 60, brightPoints: -0.25, minIllumination: 0.9 },

    /** Time windows, relative to the day's score: deer move most in the
     *  first and last couple of hours of light. Midday is dead except in
     *  the rut, when bucks cruise at any hour. */
    windows: { morningAdjust: 0.5, middayAdjust: -1.5, middayRutAdjust: -0.5, eveningAdjust: 0.5, edgeHours: 2.5 },
  },

  // ================================================================ FISH
  // Tuned for largemouth bass in Oklahoma ponds and lakes; crappie and
  // catfish get a tip line each.
  fish: {
    baseScore: 5,

    /** Estimated water temperature (°F) bands, from the past week's air
     *  temperature (see fish.ts). `upTo` is exclusive; the last band has
     *  no limit. 55-68°F is the spring spawn and the fall feed. */
    water: {
      cold: { upTo: 45, points: -1.5 },
      cool: { upTo: 55, points: 0 },
      prime: { upTo: 68, points: 1.5 },
      warm: { upTo: 80, points: 0.5 },
      hot: { points: -0.5 },
    },

    /** Water warming or cooling quickly (°F over 3 days), below `belowF`
     *  (in summer a few degrees doesn't matter). */
    trend: { warmingF: 3, warmingPoints: 0.5, coolingF: 4, coolingPoints: -0.5, belowF: 72 },

    /** Pressure falling through the day ahead of a front: bass feed hard. */
    preFront: { points: 1, fallHpa: 2.5 },

    /** Bluebird day after a front: clear, high pressure, rising. Bass tuck
     *  into cover and bite light. */
    postFront: { points: -1.5, riseHpa: 3, maxCloudPct: 30, minPressureHpa: 1020 },

    /** Clouds: bass roam and hit moving baits longer. */
    overcast: { points: 0.5, minCloudPct: 70 },

    /** Wind: a light chop breaks the surface and stirs bait; a gale makes a
     *  boat hard to handle. */
    wind: { chopMinMph: 5, chopMaxMph: 15, chopPoints: 0.5, strongAboveMph: 20, strongPoints: -1 },

    /** Rain during the day. A light rain is good; a downpour means muddy
     *  runoff and maybe lightning. */
    precip: { lightMinIn: 0.02, lightPoints: 0.25, heavyMinIn: 0.5, heavyPoints: -0.5 },

    /** Solunar theory: fish feed more when the moon is overhead or underfoot
     *  (major periods, ±`majorMin`) and at moonrise/moonset (minor, ±`minorMin`),
     *  and on new and full moon days. Weak evidence, small points. */
    solunar: {
      enabled: true, majorMin: 60, minorMin: 30,
      twilightPoints: 0.25, twilightWithinMin: 60,
      phasePoints: 0.25, phaseWithin: 0.05,
    },

    /** Time windows by water temperature: in cold water the warm afternoon
     *  is best; in hot water, dawn and dusk. */
    windows: {
      coldBelowF: 55, hotAboveF: 80,
      cold: { morning: -1, midday: 0.5, evening: 0 },
      normal: { morning: 0.5, midday: -0.5, evening: 0.5 },
      hot: { morning: 1, midday: -2, evening: 0.5 },
    },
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
