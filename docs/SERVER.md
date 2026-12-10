# Running the server: backups, restores, health, power cuts

The README's "Run it on the home server" gets the app running. This page
covers keeping it safe: backups, putting a backup back, moving to a new
computer, the health screen, and coming back after a power cut.

## What is worth backing up

| What | Where | Backed up? |
|---|---|---|
| Database: pins, logs, tracks, users, forecasts... | Docker volume `db-data` | **Yes**, nightly dump |
| Photos (pins, logs, trail cameras) | Docker volume `photos` | **Yes**, new files copied nightly |
| Map tile cache | Docker volume `tile-cache` | No: it re-downloads itself |
| Settings | `.env`, `predictor.json` | Keep your own copy (it has the database password) |

## Backups

The `backup` container (started with everything else by `docker compose up -d`)
runs [ops/backup.sh](../ops/backup.sh) every night at `BACKUP_TIME` (03:30
Oklahoma time by default). Each night it:

1. dumps the database to `db/db-YYYY-MM-DD.dump`,
2. copies photos that aren't backed up yet into `photos/`,
3. **restores the new dump into a scratch database and checks it**, so you
   find out the night a backup goes bad, not the day you need it,
4. deletes old dumps, keeping the last 14 days plus the 1st of each month for
   12 months (`BACKUP_KEEP_DAYS`, `BACKUP_KEEP_MONTHS` in `.env`),
5. records the result, shown under **Menu > Server health**.

If the server was off at backup time, it backs up a minute after it starts.

### Put backups on a different disk (do this)

Backups on the same disk as the data don't survive that disk dying, which is
the most likely failure on an old computer. The 2010 Mac Pro has four drive
bays; a second drive (or a USB drive left plugged in) is ideal.

1. Find the drive. `lsblk -f` lists disks and partitions; the backup drive
   is the one that isn't mounted at `/`:

   ```bash
   lsblk -f
   ```

2. **Only if the drive is new or you want to wipe it**, format it (this
   erases it; double-check the name, here `sdb1`):

   ```bash
   sudo mkfs.ext4 -L okhunt-backup /dev/sdb1
   ```

3. Mount it at `/mnt/backup` on every boot. Find its UUID:

   ```bash
   sudo blkid /dev/sdb1
   ```

   Add this line to `/etc/fstab` (`sudo nano /etc/fstab`), with your UUID.
   `nofail` lets the server still boot if the drive is missing:

   ```
   UUID=your-uuid-here  /mnt/backup  ext4  defaults,nofail  0  2
   ```

   Then:

   ```bash
   sudo mkdir -p /mnt/backup && sudo mount -a && sudo mkdir -p /mnt/backup/ok-hunt
   ```

4. In `.env`, set:

   ```
   BACKUP_DIR=/mnt/backup/ok-hunt
   ```

5. Restart and run a backup now to check it works:

   ```bash
   docker compose up -d
   ```

   ```bash
   docker compose exec backup /ops/backup.sh once
   ```

   It ends with `Restore test passed` and `Backup done`. **Menu > Server
   health** should show the backup and the backup drive's size. If the size
   is the main disk's, the drive wasn't mounted.

### A copy somewhere else (recommended)

A fire or theft takes both drives. Now and then, copy the backup folder to
another computer on your tailnet, e.g. from a Mac or Linux laptop:

```bash
rsync -a kaichen@okhunt:/mnt/backup/ok-hunt/ ~/ok-hunt-backups/
```

Only new files are copied after the first time. Keep `.env` with it (you need
the database password to run a new server, though not to restore a dump).

## Putting a backup back

From the `ok-hunt` folder on the server:

```bash
ops/restore.sh
```

lists the backups. Then, for example:

```bash
ops/restore.sh db/db-2026-12-10.dump
```

It asks you to type `yes`, stops the app, replaces the database with that
dump (**anything saved after it is lost**), copies photos back (it never
deletes any), and starts the app. Phones then download the restored data
the next time they sync.

## Moving to a new server

1. Set up the new computer with the README's steps 1 to 3 (Docker,
   Tailscale, `git clone`, `.env` with the **same** settings), but don't
   open the app yet.
2. Copy the backup folder over (from the backup drive, or your laptop copy),
   and point `BACKUP_DIR` at it.
3. Restore the newest dump:

   ```bash
   ops/restore.sh
   ```

   ```bash
   ops/restore.sh db/db-YYYY-MM-DD.dump
   ```

4. Do README step 4 (Tailscale Serve). If the new machine has a different
   tailnet name, the app's address changes: everyone opens the new address
   and adds it to their home screen again (their pins and logs come from the
   server; anything only on a phone's outbox should be synced first).

## Health and alerts

**Menu > Server health** (admins only) shows the last backup and whether its
restore test passed, free space on the server's disk and the backup disk,
the database size, what's saved, and when each property's forecast last
updated. A red box lists anything that needs attention.

The server runs the same checks every hour. When something is wrong, admins
who have **Phone alerts** on get a notification (each problem at most once a
day). It warns when:

- no backup has run, the last one failed, or there's been none for 36 hours
- either disk has under 10% free (or 2 GB, whichever is more)
- a property's forecast hasn't updated for 9 hours (the weather service is
  down, or the server lost its internet connection)

It can't tell you the server itself is **off**: then nothing runs to send the
alert. You'll notice because the app says it can't reach the server, and
**Server health** shows "Running since" the last restart.

Logs, if you need them:

```bash
docker compose logs --tail 50 backup
```

```bash
docker compose logs --tail 100 app
```

## After a power cut

- **Docker and the app:** Docker starts on boot, and every container has
  `restart: unless-stopped`, so the app comes back by itself once the
  computer is on. A backup missed while it was off runs a minute after start.
- **The computer turning itself back on:** on a Mac, this is a power setting
  that macOS normally switches on during every startup ("Start up
  automatically after a power failure"); Ubuntu doesn't, so by default the
  Mac Pro stays off when the power comes back. It can be set from Linux by
  changing a register on the chipset with `setpci` at every boot, but the
  exact register differs between Mac models and I haven't been able to
  confirm the right one for the 2010 Mac Pro. Run this and send me the
  output, and we'll work it out and test it together (pulling the plug once):

  ```bash
  lspci -nn | grep -i -E "isa|lpc"
  ```

- **A small UPS** (battery backup) in front of the server avoids most of this,
  and protects the disks from sudden power loss. Ubuntu can shut down
  cleanly when its battery runs low (the `apcupsd` or `nut` packages).
