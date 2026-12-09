# How offline sync works (and why the data looks the way it does)

The full offline mode arrives in Milestone 4, but the data model and API
already follow these rules, so it won't need a rewrite.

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

- **A hunt log** includes its harvests (a JSON list in the same row) and its
  waterfowl details (a separate table, so the predictor can do statistics on
  real columns). The API treats all of it as one document: one `PUT`, saved in
  one transaction, and the details are only written if the log itself wins
  last-write-wins.
- **A photo** is a small record (which pin or log, caption, time) plus an image
  file. The record syncs like everything else; the file uploads separately
  (`PUT /api/photos/<id>/file`), so a photo taken with no signal can show up
  for everyone when the phone reconnects.

## Milestone 4 plan

- The phone keeps a copy of the data in IndexedDB, plus an **outbox** of saves
  that haven't reached the server yet.
- The UI always reads and writes the local copy, so it works the same with or
  without signal.
- Sync runs on app open, when the phone comes back online, every few minutes
  while the app is open, and from a "Sync now" button. iPhones don't support
  background sync for web apps, so sync happens while the app is open.
- Photos upload separately, one by one, and can be retried safely.

## Known limitation: device clocks
Last-write-wins trusts each phone's clock. Phones set their clocks
automatically, so in practice this is fine for a small group. A phone with a
badly wrong clock could win or lose conflicts it shouldn't. The server logs
every rejected edit, so nothing disappears silently.
