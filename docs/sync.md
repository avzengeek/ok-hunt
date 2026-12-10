# How offline sync works (and why the data looks the way it does)

The phone works offline and syncs when it has signal. These rules are what
make that safe with several phones editing the same ranch.

## The rules

1. **The device makes the id.** Every record (pin, log, track...) gets a UUID
   on the phone that creates it. A phone with no signal can create a pin and
   immediately know its permanent id. Saving is a `PUT /api/<things>/<id>`,
   so sending the same save twice (a retry on bad signal) changes nothing the
   second time.

2. **Every edit carries `updated_at`**: when the user made it, by the device's
   clock.

3. **Last write wins, per record.** When the server receives an edit, it keeps
   it only if its `updated_at` is at least as new as what it already has.
   Otherwise it answers `{ applied: false, record: <server's newer version> }`
   and the phone adopts the newer version. Edits are whole records, so two
   people editing *different* pins never conflict. Only two edits of the *same*
   pin can, and then the newer one wins.

4. **Deletes are soft and final.** Deleting sets `deleted_at` (a "tombstone")
   instead of removing the row, so other phones find out about the delete when
   they sync. Once deleted, later edits of that record are ignored. Nobody
   accidentally brings back a pin someone deliberately removed.

5. **`server_seq` is the sync bookmark.** A database trigger stamps every write
   with the next number from one global counter. A phone remembers the highest
   number it has seen (N) and asks "send me every row with `server_seq > N`",
   deleted ones included. That's the entire download side of sync.

## Records that are really several things

- **A hunt log** includes its harvests (a JSON list in the same row), its
  deer and fishing counts (plain columns, Milestone 7) and its
  waterfowl details (a separate table, so the predictor can do statistics on
  real columns). The API treats all of it as one document: one `PUT`, saved in
  one transaction, and the details are only written if the log itself wins
  last-write-wins.
- **A photo** is a small record (which pin or log, caption, time) plus an image
  file. The record syncs like everything else; the file uploads separately
  (`PUT /api/photos/<id>/file`), so a photo taken with no signal can show up
  for everyone when the phone reconnects.

## How the phone does it (Milestone 4)

Code: `apps/web/src/offline/` (`db.ts`, `sync.ts`, `store.ts`).

- The phone keeps a copy of the data in IndexedDB, plus an **outbox** of saves
  that haven't reached the server yet. The screens only ever talk to the
  local copy (`store.ts`), so they work the same with or without signal.
- A save writes the record locally *and* adds an outbox entry, in one
  transaction, then starts a sync.
- **Sync** = upload, then download:
  1. Send outbox entries oldest first. On success, keep the server's answer
     (unless newer edits to that record are still waiting). On "no signal",
     "server down" (5xx), 408/429 or 401 (signed out), stop and try later.
     Any other 4xx means the server will never accept that edit: it's
     dropped, the person sees a message, and the local copy is replaced by
     the server's on the next full download.
  2. `GET /api/sync?since=<bookmark>` for everyone else's changes. Records
     with edits still in the outbox are skipped, so the phone never
     overwrites your newer edit with the server's older copy.
- Each time the app opens it downloads everything (`since=0`). It's a few
  hundred kB for a ranch, and it cleans up anything the phone missed (for
  example a record deleted while a rejected edit was pending).
- Sync runs on app open, when the phone comes back online, when the app comes
  back on screen, every 2 minutes while it's open, after each save, and from
  **Menu > Sync now**. iPhones don't support background sync for web apps, so
  sync happens while the app is open.
- **Photos**: the shrunk image is stored in IndexedDB with two outbox entries
  (the record, then the image). The thumbnail shows from the phone's copy
  until the upload succeeds, then that copy is deleted to save space.
- **Sign-in offline**: the last signed-in user is remembered, so the app opens
  with no signal. Nothing is sent until the server accepts the session cookie
  again. Signing out (or a different person signing in) wipes the phone's
  copy; if edits are still waiting, you're warned first.
- **Forecast**: the last downloaded forecast per property is saved and shown
  offline, labeled as the saved copy.

### The service worker (`apps/web/sw/sw.js`)

A background script that sits between the app and the network:

- The app's own files are saved when it installs, so the app opens with no
  signal. Opening the page tries the network for 5 s first, so updates arrive.
- Map tiles: first the **offline download** cache, then recently viewed tiles
  (up to 3,000), then the network. Property lines (OKMAPS) and OpenTopoMap
  are never stored, per their terms.
- Photos you've viewed are kept (up to 400).
- Every build writes a new `sw.js` (with that build's file list), which is how
  phones learn there's an update. They switch to it the next time the app opens.

### Offline map download (`apps/web/src/offline/tiles.ts`)

**Edit property > Download for offline** saves satellite, topo and section
line tiles for the property plus a mile around it at zooms 13 to 16, and an
area 8 miles around at zooms 10 to 12. For a section-sized ranch that's about
300 tiles and 5 MB. **Update** fetches only what's missing; **Remove** deletes
them (except tiles another downloaded property also uses).

## Known limitation: device clocks
Last-write-wins trusts each phone's clock. Phones set their clocks
automatically, so in practice this is fine for a small group. A phone with a
badly wrong clock could win or lose conflicts it shouldn't. The server logs
every rejected edit, so nothing disappears silently.

## Milestone 5 records
- **GPS tracks** and **stand assignments** sync exactly like pins (their own
  stores on the phone, `tracks` and `stand_assignments`, in the same outbox).
  The phone's database went from version 1 to 2 to add them; `upgrade` in
  `offline/db.ts` runs only the steps a phone hasn't run yet.
- A **track** is one record: all its points travel together. On the server it
  is a PostGIS `LineStringM` whose M value is each fix's time; the API sends
  plain `[lng, lat, time]` arrays because GeoJSON has no place for M.
- A track being **recorded** isn't a record yet: its points live in
  `localStorage` until you stop and save, so a reload doesn't lose them.
- **Double bookings are allowed** on purpose. Two phones with no signal can
  both book the same stand; refusing one when it reconnects would quietly
  drop it. Instead both stay, and the app marks them so the hunters decide.
- **Photo tags** are part of the photo record (last-write-wins like a caption).
- **Push subscriptions** never sync: they're server-only, one per phone.
