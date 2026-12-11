# OK Hunt

A private, self-hosted hunting map for a small group: satellite and topo maps,
property boundaries, pins for stands, blinds, cameras and more, hunt logs,
duck, deer and fish forecasts, trail camera logs, GPS tracks, a stand
schedule and phone alerts. It works with no signal at the ranch. See [docs/PLAN.md](docs/PLAN.md)
for what's done and what's next.

It runs on a home computer with Docker and is reached privately from anywhere
through [Tailscale](https://tailscale.com). Nothing is exposed to the public
internet.

**Status: done through Milestone 10** (Tomorrow screen with an evening plan
alert, season and bag limit tracker, offline property notes; properties can
be several separate fields). Milestones 11 and 12 in `docs/PLAN.md` are
ideas for later, not planned.

---

## How it fits together

```
 phone / laptop ──Tailscale (HTTPS)──▶ home server
                                       ├─ app  (Node: API + web app + tile cache)  ← docker
                                       └─ db   (PostgreSQL + PostGIS)              ← docker
 app ──(first time only)──▶ USGS map tiles, cached on the server's disk
```

| Folder | What's in it |
|---|---|
| `apps/web` | React + MapLibre web app (what you see on the phone) |
| `apps/server` | Node/Fastify API, SQL migrations, map tile proxy |
| `packages/shared` | Types, pin types, validation shared by both |
| `docs/` | Plan, sync rules, data source licenses |

---

## Run it locally (for development)

You need **Node 22+** and **Docker**.

```bash
npm install
```

Create a `.env` file (Docker Compose reads it) and a `.env.local` file (the dev
server reads it):

```bash
cp .env.example .env
```

```bash
echo "DATABASE_URL=postgres://okhunt:$(grep ^POSTGRES_PASSWORD .env | cut -d= -f2)@127.0.0.1:5432/okhunt" > .env.local
```

Start only the database, with its port opened to your machine:

```bash
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d db
```

Then run the server and the web app in two terminals:

```bash
npm run dev:server
```

```bash
npm run dev:web
```

Open **http://localhost:5173**. The server creates the database tables
automatically the first time it starts. Code changes reload by themselves.

> GPS ("Use GPS" and the blue dot) works on `localhost`, but not on a phone
> pointed at `http://<your-laptop-ip>:5173`. Browsers only allow GPS on
> `https://` pages. On the real server, Tailscale provides the https.

### Tests

The API tests run against a real PostGIS database, which they **wipe**, so use
a separate one:

```bash
docker compose exec db createdb -U okhunt okhunt_test
```

```bash
TEST_DATABASE_URL=postgres://okhunt:<password>@127.0.0.1:5432/okhunt_test npm test
```

`npm run typecheck` checks the TypeScript in all three packages.

---

## Run it on the home server (Ubuntu + Docker Compose)

### 1. Install Docker and Tailscale (once)

```bash
curl -fsSL https://get.docker.com | sudo sh
```

```bash
sudo usermod -aG docker $USER
```

Log out and back in so the group change applies. Then install Tailscale and
join your tailnet:

```bash
curl -fsSL https://tailscale.com/install.sh | sh
```

```bash
sudo tailscale up
```

### 2. Get the code and configure it

```bash
git clone https://github.com/avzengeek/ok-hunt.git
```

```bash
cd ok-hunt && cp .env.example .env
```

Edit `.env` and set a long `POSTGRES_PASSWORD` (letters and numbers only).

### 3. Start it

```bash
docker compose up -d --build
```

Check it's healthy. You should see `{"ok":true,...}`:

```bash
curl http://127.0.0.1:8080/api/health
```

All containers restart automatically after a reboot (`restart: unless-stopped`).

**First run:** the first person to open the app creates the admin account
(username, name, password). Do this right after starting it, before you share
the address. Then add the other hunters from **Menu > Hunters**.

### 4. Publish it to your tailnet with HTTPS (Tailscale Serve)

Phones need **https** for GPS, for installing the app, and for using it
offline. Tailscale can provide a real certificate for your server's
tailnet name, so you don't have to manage certificates yourself.

1. In the Tailscale admin console → **DNS**: make sure **MagicDNS** is on, then
   click **Enable HTTPS** (under "HTTPS Certificates").
2. On the server:

   ```bash
   sudo tailscale serve --bg 8080
   ```

3. It prints an address like **`https://homeserver.tail1234.ts.net`**. Open
   it on any device signed in to your tailnet. That's the app.

The setting persists across reboots. `tailscale serve status` shows it, and
`sudo tailscale serve --https=443 off` removes it.

Only devices in your tailnet can reach that address. Your router needs **no**
port forwarding, and the app's port is bound to `127.0.0.1`, so even your home
LAN can't reach it directly.

### 4b. Its own Tailscale name (optional, for a server that runs other apps too)

With step 4, the app's address is the server's own Tailscale name. If the
server also runs other things, you can give the server its own name (for
example `macpro`) and keep `https://okhunt.<tailnet>.ts.net` for the app: a
small Tailscale container in `docker-compose.yml` joins your tailnet as
**okhunt** and passes HTTPS to the app (`ops/tailscale-serve.json`). Phones,
sign-ins and alerts keep working because the address doesn't change.

1. **Make a key:** Tailscale admin console > **Settings > Keys > Generate
   auth key**. Leave **Reusable** and **Ephemeral** off. Copy the key
   (`tskey-auth-...`); it's shown once.
2. **Free the name:** admin console > **Machines**, the server's **...** menu >
   **Edit machine name**. Turn off **Auto-generate from OS hostname** and
   rename it (e.g. `macpro`). The app is unreachable from here until step 5.
3. **Rename Ubuntu to match** (on the server, `ssh you@macpro` now):
   `sudo hostnamectl set-hostname macpro`, then
   `sudo sed -i "s/^127.0.1.1.*/127.0.1.1 macpro/" /etc/hosts`.
4. **Stop the old forwarding** from step 4: `sudo tailscale serve --https=443 off`.
5. **Start the app's Tailscale container:** in `.env` add
   `COMPOSE_PROFILES=tailscale` and `TS_AUTHKEY=<your key>`, then
   `git pull && docker compose up -d`. `docker compose logs tailscale` shows
   it joining.
6. **Stop it expiring:** in **Machines**, on both `okhunt` and `macpro`:
   **...** > **Disable key expiry** (otherwise Tailscale signs them out after
   about six months).

If the new machine shows up as `okhunt-1`, the old name wasn't free yet:
rename it to `okhunt` in the admin console. The key is only used once; its
login is kept in the `tailscale-state` volume, so you can delete
`TS_AUTHKEY` from `.env` afterwards.



Backups run every night on their own, into `./backups` by default. Move them
to a **second disk** and try one: see [docs/SERVER.md](docs/SERVER.md), which
also covers restoring, moving to a new computer, health alerts and power
cuts.

### Updating

```bash
git pull && docker compose up -d --build
```

Database migrations run automatically when the app starts.

### Custom logo (optional, kept out of git)

To use your own logo as the app icon (home screen, browser tab, sign-in
screen), put **one** image named `logo.png` (or `.jpg`, `.webp`, `.svg`) in
a folder called `branding` next to `docker-compose.yml`, then restart:

```bash
mkdir -p branding && cp /path/to/your-logo.png branding/logo.png
docker compose up -d
```

The server makes every icon size from it when it starts. A plain white or
gray box around the logo is removed automatically. The home screen icons
get a khaki background; set `ICON_BACKGROUND=#23271d` (any color) in `.env`
to change it. Delete the file and restart to go back to the built-in icon.
Phones keep an installed app's icon: to see the new one, remove the app
from the home screen and add it again.

`branding/` is in `.gitignore`, so the logo never goes into this public
repo. That matters for a logo you don't own (a team or school logo is a
trademark): keep it on your own server for private use only.

### Useful commands

| Do this | Command |
|---|---|
| See logs | `docker compose logs -f app` |
| Stop everything | `docker compose down` (data is kept in Docker volumes) |
| Open a database shell | `docker compose exec db psql -U okhunt okhunt` |
| See tile cache size | `docker compose exec app du -sh /data/tiles` |
| See photo storage size | `docker compose exec app du -sh /data/photos` |
| Force a forecast update for every property | `docker compose restart app` (the worker runs 10 seconds after start) |
| Reset a forgotten password (even the admin's) | `docker compose exec app node --import tsx src/resetPassword.ts <username>` |
| Back up right now | `docker compose exec backup /ops/backup.sh once` |
| List / restore backups | `ops/restore.sh`, then `ops/restore.sh db/db-YYYY-MM-DD.dump` |
| See backup logs | `docker compose logs --tail 50 backup` |

> ⚠️ `docker compose down -v` **deletes your data** (the `-v` removes the
> volumes). Your backups in `BACKUP_DIR` are not touched, and `ops/restore.sh`
> brings everything back.

### Other apps on the same server (optional)

These aren't part of OK Hunt. Each script sets up a separate app in its own
folder in your home directory, so it can't affect OK Hunt.

| App | Set up with | Then open |
|---|---|---|
| Homepage (server dashboard) | `bash extras/setup-homepage.sh`, then `sudo tailscale serve --bg --https=8443 3010` | `https://<server>.<tailnet>:8443` |
| Wallabag (save articles to read later, offline) | Make a Tailscale auth key, then `bash extras/setup-wallabag.sh` | `https://wallabag.<tailnet>` |

Wallabag's first login is `wallabag` / `wallabag`: change the password straight
away. Its phone apps (iPhone and Android) ask for the same address.

---

## Using it

- **Sign in:** everyone has their own account. The admin adds hunters under
  **Menu > Hunters** (username + starting password; tell them in person) and
  can reset passwords or disable an account there. Anyone can change their
  own password under **Menu > Change password**, which also signs out their
  other devices. You stay signed in for 90 days of use.
- **Create a property:** on first launch you're asked for a name.
- **Draw its boundary:** property menu (top left), then **Edit property**, then
  **Draw boundary**. Tap each corner, then **Finish**. Acreage is calculated
  for you.
- **Fields that don't touch:** a property can be several separate pieces.
  In **Edit property > Boundary**, tap **Add a piece** and draw the next
  field. Each piece is listed by where it is ("Main piece", "Piece 0.4 mi
  east") with its acres and a **Remove** button. Pieces drawn touching or
  overlapping are joined into one when saved. The forecast still uses one
  spot on the property (fine for fields a few miles apart), and **Download for offline** covers every
  piece.
- **Already made each field its own property?** Open the one to keep, then
  **Edit property > Combine with another property**, pick the other, and
  tap **Combine**. Its boundary becomes more pieces of this property, and
  its pins, hunt logs, tracks, photos and stand bookings move over; then it's
  removed. Needs signal. Repeat for each field. Afterwards, download the
  offline map again so it covers all the pieces.
- **Add a pin:** tap **Add pin**, move the map so the crosshair is on the spot,
  then **Place pin**, or **Use GPS** to drop it where you're standing. Pick a
  type and a name. For blinds, also pick the **good wind directions**: the
  directions the wind can blow *from* and still hunt that spot. The duck and
  deer forecasts use them to suggest blinds and stands.
- **Edit, move or delete a pin:** tap it.
- **Map layers:** the layers button (top right). Choose Satellite, Topo or
  Topo 2, and switch on **Property lines** (Oklahoma tax parcels with owner
  names; zoom in to see them; needs a connection) and **Section lines** (survey
  sections and township/range). An orange dot on the button means an overlay
  is on. Your choices are remembered. **Appearance** (Auto, Light, Dark) is
  in the same sheet.
- **Wind and scent:** in **Map layers**, switch on **Wind and scent**. Thin white
  streaks drift over the property the way the air is moving (faster when
  it's windier), and a strip at the
  bottom shows the wind for the chosen hour; drag its slider through the
  next 48 hours. Every stand and blind gets a **scent cone**: the area
  downwind where your scent drifts (long and narrow in strong wind, a circle
  when it's calm). A red cone means that wind isn't one of the stand's good
  winds. Tap a stand to see **Wind at this spot**: the next mornings and
  evenings with the wind and whether it suits the stand; tap one to see it
  on the map. It uses the forecast already on the phone, so it works with
  no signal. **Limit:** free weather models use a grid about 3 km wide, so
  this is one wind for the whole ranch; it can't show wind bending around
  hills, timber or creek bottoms, or thermals at dawn and dusk. Check with a
  puffer bottle on stand.
- **Tomorrow:** **Menu > Tomorrow** (or **Today**) puts the plan on one
  screen: the three forecasts with the best one outlined, sunrise, sunset and
  legal shooting hours, **who's booked where** with each stand's wind at
  the sit (an hour after sunrise, an hour before sunset), its scent cone and
  whether the wind suits it, and a warning if you're close to a bag limit.
  **Book** opens the stand schedule. Legal hours are estimates from sunrise
  and sunset (ducks: 30 minutes before sunrise to sunset; deer: 30 minutes
  before to 30 minutes after); check the current ODWC regulations. To get it
  as a phone alert the evening before (between 7 and 10 PM, only if you're
  booked on a stand), turn on **Tomorrow's plan** in **Menu > Phone alerts**.
- **Seasons and limits:** **Menu > Seasons and limits > Add a season**. Enter
  each season from that year's ODWC regulations (name, species, dates, bag
  limit per day or per season, any / bucks / does); nothing is built in,
  because they change every year. Harvests are counted from the hunt logs
  (every property) for each hunter, and a hunter one away from, at or over a
  limit is marked. When a log has more than one hunter, pick **Taken by** on
  each harvest so it counts for the right person. Counting goes by the words
  in the harvest ("buck", "doe", "gobbler", "mallard"...), so name harvests
  plainly. It's a helper, not your official record: keep using ODWC's
  e-check.
- **Property notes:** **Menu > Property notes** for gate codes, the
  landowner's number and the rules. They're saved on every phone that has
  synced, so they open with no signal; edits made with no signal sync later.
- **Log a hunt:** tap the pin you hunted, then **Log a hunt**, or use **Menu >
  Hunt logs > New hunt log**. Fill in times, who hunted, and what you were
  after. **Fill from weather** looks up wind, temperature, pressure, clouds and
  rain for that spot and start time (from Open-Meteo); you can change any of
  it. Choosing **Ducks / geese** adds the duck questions (ducks seen and shot,
  species, how much they flew at first light, mid-morning and afternoon,
  whether they worked the decoys, ice on the water, your spread). These teach
  the duck forecast about your property, so the more you log, the better it
  gets. **Deer** adds deer seen and bucks seen; **Fishing** adds fish caught
  and the water temperature, if you measured it (these are saved now so the
  deer and fish forecasts can learn from them later). Add a **Harvest** row
  per species taken (or kept).
- **Photos:** add them to a pin (trail cams, a blind's view) or to a hunt log.
  The phone shrinks each photo to about half a megabyte before uploading.
  Tap a photo to see it full screen or delete it.
- **Forecasts:** the card under the top bar shows today's score (1 to 10:
  Poor, Fair, Good, Great) for ducks, deer or fishing. Tap it, or **Menu >
  Forecasts**, for 7 days, and switch between **Ducks**, **Deer** and
  **Fish** at the top (the card follows your choice). Tap a day to see
  **why** (each reason with its points) and how the morning, midday and
  evening rate. The server downloads fresh weather every 3 hours; **Refresh**
  does it now. A property needs a boundary first, because the forecasts are
  for its center.
  - **Ducks:** cold fronts, north winds, freezes up north, clouds, wind,
    rain, ice and bluebird days; estimated shooting hours; and which of your
    blinds suit that morning's wind (set each blind's **good wind
    directions** for this). Which places up north are checked for a hard
    freeze is set per property under **Edit property**.
  - **Deer:** the rut by date (Oklahoma's peak is about the second week of
    November, with a second rut in mid-December), fronts and cold snaps,
    warm spells, a storm coming, strong wind, heavy rain, and the moon at a
    small weight. Midday rates better during the rut. Shows estimated legal
    hours (30 minutes before sunrise to 30 after sunset) and which stands
    suit the **morning** wind and the **evening** wind.
  - **Fish:** tuned for largemouth bass. The water temperature is
    **estimated** from the past week's air temperature (there's no free
    source for your pond; check it with a thermometer now and then). Prime
    is about 55 to 68°F. Falling pressure before a front helps; the clear
    "bluebird" day after one hurts; clouds, a light chop and a light rain
    help. Also lists the day's solunar periods (moon overhead or underfoot =
    major, moonrise or moonset = minor; small weight) and a tip each for
    crappie and catfish.
- A pin shows its last five hunts. **Menu > Hunt logs** lists every hunt on
  the property, newest first.
- **Install it on your phone:** open the https address. iPhone: Safari, then
  **Share > Add to Home Screen**. Android: Chrome, then **⋮ > Add to Home
  screen** (or **Install app**). It then opens full screen like a normal app.
- **No signal at the ranch:** everything you've opened on the phone keeps
  working: the map, pins, hunt logs, photos and the last forecasts you opened. Pins,
  logs and photos you add are saved on the phone and sent when you have
  signal again. A chip on the map says when you're offline or have edits
  waiting; **Menu > Sync now** shows the details. Looking up past weather and
  refreshing the forecast need signal.
- **Download the map before you go:** **Edit property > Download for
  offline**, on Wi-Fi. That saves satellite, topo and section lines around the
  property so they show with no signal. Property lines (tax parcels) always
  need a connection, because the state's terms don't allow storing them.
- **Trail cameras:** tap a trail camera pin, then **Add camera pictures**.
  Pick everything new from the SD card at once (on iPhone, from Files with an
  SD card reader; on Android, from the card or Downloads). Each picture is
  dated by the time the **camera** stamped on it, read as the property's time
  zone, so check the camera's clock is right. You can tag the whole batch
  (say, all **Hogs**) before adding. Tap a picture to see it full size, swipe
  or use the arrows to flip through, and tap tags (Buck, Doe, Hogs...) for
  what's in it. The chips above the pictures filter by tag.
- **Stand schedule:** tap a stand or blind, and under **Who's hunting here**
  choose a hunter, a day and morning, evening or all day, then **Book**. If
  someone already has it then, you'll see a warning first (you can still
  book, for example to share a big blind). **Menu > Stand schedule** shows
  every booking from today on; double bookings are marked.
- **GPS tracks:** the footprints button next to **Add pin** starts recording
  your path; a bar at the top shows the distance and has **Stop**. Then name
  it and choose Walk, Blood trail (drawn in red) or Other. The app has to stay
  open on screen to record (the screen is kept on); locking the phone or
  switching apps pauses recording, and it carries on when you come back,
  even if the phone reloaded the app. **Menu > GPS tracks** lists them, can
  hide them from the map, and **Show on map** zooms to one.
- **Phone alerts:** **Menu > Phone alerts**, switch on **Alerts on this
  phone**, then choose **Great duck days**, **Great deer days** and/or
  **Great fishing days**. You get a notification when tomorrow or the day
  after rates Great on any property, once per day for each forecast. Turn it
  on separately on each phone (phones that had duck alerts keep them).
  iPhone needs iOS 16.4 or later and the app added to the home screen (not a
  Safari tab). **Send a test** checks it works. It's free: the server makes
  its own keys and sends through Apple's and Google's standard notification
  service, which every phone already uses; the message is encrypted so only
  your phone can read it.
- **The forecast learns from your duck hunts:** every hunt log with duck
  details (how much the birds flew at first light, mid-morning and
  afternoon, and how many ducks you saw) is compared with what the forecast
  said that day. If your hunts keep beating or trailing it, or certain
  conditions (north winds, bluebird days...) work better or worse on your
  property than the general rules say, future days are nudged to match. A
  day's **Why** list then has a **Your hunt logs** line, with the score from
  the weather rules alone next to it, and the bottom of the forecast shows
  everything your logs changed. With a few hunts the effect is small; it
  grows over a season and is capped at 2 points. Ducks shot don't count
  (that's shooting, not birds), and several people logging the same morning
  count as one day.
- **Server health (admins):** **Menu > Server health** shows the last backup
  and its restore test, free disk space and when forecasts last updated.
  Admins with phone alerts on are notified when a backup fails or is late, a
  disk is nearly full, or forecasts stop updating. See
  [docs/SERVER.md](docs/SERVER.md).
- **Updates:** after the server is updated, phones pick up the new version the
  next time the app is opened (sometimes it takes a second open).

## Tuning the forecasts

Every weight and threshold is in
[packages/shared/src/predictor/config.ts](packages/shared/src/predictor/config.ts),
with a comment explaining each one. To change some on your server without
touching code:

1. Create `predictor.json` next to `docker-compose.yml` with only what you
   want to change, for example:

   ```json
   { "coldFront": { "points": 3 }, "fullMoon": { "enabled": true } }
   ```

   Duck settings are at the top level; deer settings go under `"deer"` and
   fish under `"fish"`, for example
   `{ "deer": { "moon": { "enabled": false } }, "fish": { "solunar": { "enabled": false } } }`
   switches the moon off for both. To move the rut dates for your area:
   `{ "deer": { "rut": { "chasing": { "from": "11-06", "to": "11-14" } } } }`.

2. In `docker-compose.yml`, uncomment the `PREDICTOR_CONFIG` line and the
   `predictor.json` volume line.
3. Restart the app:

   ```bash
   docker compose up -d
   ```

To switch off learning from duck hunt logs: `{ "learning": { "enabled": false } }`.
`learning.priorHunts` sets how cautious it is (higher = needs more hunts
before it changes much).

Changes apply from the next forecast update. Misspelled settings, or values
of the wrong kind, are ignored and keep the default, so a typo can't break
the forecast. Every saved forecast records a fingerprint of the settings that
made it.

While developing, `FORECAST_WORKER=off` stops the automatic 3-hourly weather
downloads.

## Map and data sources

Details and license terms are in [docs/data-sources.md](docs/data-sources.md).
In short: satellite imagery and topo come from **USGS The National Map**
(public domain US government data). "Topo 2" is **OpenTopoMap** (© OpenStreetMap
contributors, CC-BY-SA), shown online only and never bulk-downloaded, per its
usage policy. The **Property lines** overlay is the State of Oklahoma's
view-only parcel service (OKMAPS), shown live and never stored. **Section
lines** come from the BLM (public domain). Google and Esri imagery are deliberately **not** used: their
terms don't allow this kind of app.
