# OK Hunt: project plan

Approved December 2026. This is the reference for what gets built and why.

## Setup facts
- **Server:** an old computer (over 2 GB RAM) in **Maryland**, running Ubuntu
  Server + Docker Compose.
- **Users:** a small group hunting a ranch in **Oklahoma** (Central Flyway).
  They reach the server over Tailscale from anywhere.
- **Units:** imperial in the UI; metric in the database.

Because the server is ~1,200 miles from the ranch, everything the phones need
at the ranch (map tiles, pins, logs, forecasts) is downloaded to the phone
beforehand (Milestone 4). The server's location doesn't matter beyond that:
forecasts are fetched for the *property's* coordinates, and each property has
its own time zone (`America/Chicago` for Oklahoma).

## Decisions
| # | Decision | Choice |
|---|---|---|
| 1 | Server-side tile proxy + cache | **Yes** |
| 2 | HTTPS | **Tailscale Serve** with tailnet HTTPS certificates (see README) |
| 3 | Login timing | Milestone 2. Milestone 1 uses a built-in "Owner" user so `created_by` is real from the start. |
| 4 | iPhone PWA limits accepted | GPS tracks record only while the app is open; sync runs while the app is open |
| 5 | Region | Oklahoma → Central Flyway "north" freeze locations (Milestone 3) |
| 6 | Hardware | >2 GB RAM is fine. The `postgis/postgis` image is x86-64 only, so tell us if the server is ARM. |
| 7 | Pin types | Fixed list + "Other" |
| 8 | Units | Imperial |

## Stack
React + Vite + TypeScript, MapLibre GL JS, IndexedDB (via the small `idb`
helper) and a hand-written service worker (M4) · Node 22 + Fastify + Zod + postgres.js with plain SQL migrations ·
PostgreSQL 16 + PostGIS · Open-Meteo (weather), suncalc (sun/moon) · Docker
Compose (`db`, `app`, later `worker`) · Tailscale Serve for HTTPS.

## Milestones
1. ✅ **Map + pins:** monorepo, Docker Compose, full schema, USGS satellite/topo
   layers, tile cache, properties with boundaries, pins with types/notes/wind
   directions.
2. ✅ **Accounts + hunt logs:** login (session cookie, admin-created
   accounts), hunt logs with waterfowl fields, weather auto-fill, photos on
   pins/logs. Changes from the plan: passwords use **scrypt** (built into
   Node) instead of argon2, which needs a compiled add-on; both are
   purpose-built password hashes. Harvests are a list inside the hunt log
   instead of their own table, so a log syncs as one record.
3. ✅ **Duck predictor v1:** scheduled forecast worker, cold front detection,
   rules-based scoring with a documented config, time windows, plain-English
   reasons, wind-based blind suggestions, forecast list + "today" card.
4. ✅ **PWA + offline:** installable, offline tile download per property, local
   data + outbox sync, cached forecasts. Changes from the plan: `idb` (a
   1 kB wrapper) instead of Dexie, and a ~120-line service worker instead of
   Workbox. Both do far less than the libraries, but everything they do is
   readable in one file.
5. ✅ **Extras:** trail cam photo log (batch add, dated from the camera's EXIF
   stamp, tags and filters), GPS tracks (recorded while the app is open,
   LineStringM with fix times), stand assignments (morning / evening / all
   day, double bookings warned about rather than refused, so offline edits
   are never lost), and "great duck day" phone alerts through Web Push with
   the server's own VAPID keys (`web-push` library, no account or API key).
6. ✅ **Duck predictor v2:** each logged duck hunt gets a 1–10 outcome (flight
   levels, first light double, and ducks seen on a log scale; harvest left
   out). The server keeps each day's rules-only score (`day_scores`; older
   hunted days rebuilt from Open-Meteo's past weather) and learns an overall
   offset plus per-factor offsets, shrunk toward zero (`priorHunts`) and
   capped (±1 per factor, ±2 total). Applied at read time and to alerts,
   shown as a "Your hunt logs" factor with the rules-only score beside it.
   Known limitation: factors that usually come together (north wind + good
   breeze) can both take credit for one pattern; the total cap limits it.
7. ✅ **Deer and fish forecasts:** same engine style and one weather download
   (now 7 days back, for the water estimate) scored three ways, stored per
   species (`predictions.species`, `day_scores.species`), tabs Ducks / Deer /
   Fish, and an alert switch per forecast (`push_subscriptions.topics`).
   - Deer: rut phase by date from ODWC (statewide peak usually the second
     week of November, peak breeding about Nov 15; second rut about 28 days
     later), a front passing, cooling, warm spells, storm coming, strong
     wind, heavy rain, **moon on** at ±0.25 (overhead/underfoot near dawn or
     dusk; bright moon). Legal hours 30 min before sunrise to 30 min after
     sunset. Stand picks for the morning and the evening wind.
   - Fish: largemouth bass by water temperature estimated from the past
     week's air (weighted toward recent days), warming/cooling trend,
     pre-front falling pressure, post-front bluebird, clouds, chop, rain,
     **solunar on** at +0.25 (major period at sunrise/sunset; new or full
     moon), time windows by water temperature, crappie and catfish tips.
   - Hunt logs: a Fishing choice, deer seen / bucks seen, fish caught, water
     temperature. Stored so deer and fish can learn from logs later (not yet:
     needs a season of logs to define a good "outcome" for each).
8. ✅ **Ops:** a `backup` container (same PostGIS image, so `pg_dump` matches)
   dumps the database nightly, copies new photos, restores each dump into a
   scratch database to check it, keeps 14 daily + 12 monthly, and records
   the result in `backup_runs`. `ops/restore.sh` lists and restores.
   Monitoring: **Server health** for admins and an hourly check that alerts
   admins' phones (backup failed / late, disk under 10%, forecasts stale),
   once a day per problem. Guide: [SERVER.md](SERVER.md) (second disk,
   off-site copy, moving servers, power cuts). Not done yet: backups are on
   the same disk as the data until a second disk is added (planned later),
   and powering the Mac Pro back on after a power cut needs a chipset
   register we haven't confirmed.

### Added December 2026 (after Milestone 7)
Free, no API keys, except eBird (a free key you create; its terms get checked
before anything is built). Radar was considered and left out.

9. ✅ **Wind:** **Map layers > Wind and scent** draws moving wind streaks over
   the property (they drift the way the air goes, faster when stronger;
   a still version for "reduce motion") with a
   slider over the next 48 hours. `GET /api/wind` reads the hourly weather
   the forecast job already saved (no new download, no key); the phone keeps
   a copy (IndexedDB `meta` store), so it works offline. **Scent cones** from
   every stand and blind: long and narrow in strong wind, short and wide in
   light wind, a circle when calm (shape in `packages/shared/src/wind.ts`);
   red when the wind isn't one of that stand's good winds. Each stand's pin
   sheet lists its next mornings and evenings (an hour after sunrise, an
   hour before sunset) with a small cone drawing and the fit; tapping one
   shows that hour on the map. The ~3 km grid limit is explained in the
   app (the info button on the wind strip).
10. ✅ **Planning:** **Menu > Tomorrow** (also Today) uses
    `dayPlan()` in `packages/shared/src/plan.ts`: forecast scores best
    first, sunrise / sunset / legal hours from the saved predictions, and
    each booked sit (stand schedule) with the wind at sit time
    (`sitTimes()` in wind.ts) and its fit. The server's `planAlerts.ts`
    checks hourly; between 7 and 10 PM property time it sends each booked
    hunter one "Tomorrow at ..." alert (topic `plan`, once per person per
    day via `push_alerts_sent`). **Seasons** (migration 008, `/api/seasons`,
    synced like everything else) are entered by users; `tallySeason()` in
    `seasons.ts` counts harvests from the logs by keyword per hunter
    (harvests gained an optional `hunter_id`, "Taken by"), with near / at /
    over warnings. **Property notes** moved to their own sheet (Menu >
    Property notes); they already sync to the phone, so they work offline.
    Original brief: a **Tomorrow** screen: the best forecast of the three, who's
    booked where, each booked stand's wind (good / workable / bad) and cone,
    sunrise, sunset and legal hours; optional evening phone alert with the
    plan. **Season tracker:** seasons and limits you enter each year (they
    change yearly, so nothing is hard-coded), harvests counted from the hunt
    logs per hunter and season, with a warning near a limit. **Property
    notes:** gate codes, rules, "don't drive the north pasture when wet",
    saved on the phone for no-signal use.
11. *(Not planned for now.)* **Field tools:** **blood trail helper**: while recording a track, one tap
    drops "shot from", "first blood", "last blood" and "recovered" markers,
    with the distance between them. **Feeder and food plot log**: fills,
    battery changes, plantings; a reminder when a feeder is probably empty
    (from its capacity and how fast it emptied before).
12. *(Not planned for now.)* **Smarter:** **trail camera patterns** (charts from tagged pictures:
    which hours, which cameras, before / after fronts). **Deer and fish
    learning** from hunt logs, like ducks (best after a season of logs).
    **eBird** recent duck sightings near the ranch (optional; needs your free
    eBird key, added only after checking eBird's terms allow it).

## Duck predictor (summary, built in M3)
Each day starts at 5 and factors add or subtract, clamped to 1–10 (Poor / Fair
/ Good / Great). The defaults below will live in one commented config file:

| Factor | Default | Reasoning |
|---|---|---|
| Cold front (≥10°F drop in 24 h + wind to N/NW/NE + pressure rising after falling) | +2.5 | Pushes new birds south. The biggest signal. |
| North-ish wind | +1 | Helps migration and keeps birds moving |
| 24–48 h temperature drop (scaled) | up to +1 | |
| Overcast (>70% cloud) | +1 | Birds fly lower and longer |
| Wind 8–25 mph / calm <5 / >30 | +1 / −1 / −1 | Wind moves birds and animates decoys; gales shut flights down |
| Light / heavy precipitation | +0.5 / −0.5 | |
| Hard freeze up north (≥2 days ≤20°F) | +1.5 | Pushes birds off frozen water |
| Local ice risk (≥36 h <28°F) | −2 | Ponds may lock up |
| Bluebird day (clear, calm, high steady pressure) | −1.5 | |
| Full moon | −0.25, off by default | Weak evidence |

Freeze-check locations for Oklahoma (Central Flyway), editable per property:
central Kansas (Cheyenne Bottoms), south-central Nebraska (Rainwater Basin),
central South Dakota, and northeast North Dakota (Devils Lake).

Shooting hours are shown as an estimate (30 minutes before sunrise to sunset),
with a notice to confirm hours, seasons and limits with the Oklahoma
Department of Wildlife Conservation.

See also: [sync.md](sync.md), [data-sources.md](data-sources.md).
