#!/bin/bash
# Put a backup back: the database from one dump, plus every backed-up photo.
#
# Run on the SERVER, from the folder with docker-compose.yml:
#
#   ops/restore.sh                       list the backups you can restore
#   ops/restore.sh db/db-2026-12-10.dump restore that one
#
# What it does:
#   1. stops the app, so nobody saves anything halfway through
#   2. replaces the database with the dump (everything since that backup is lost)
#   3. copies photos from the backup back into the app's photo storage
#      (missing ones only; nothing there is deleted)
#   4. starts the app again
#
# Also how you move to a new server: set it up (docs/SERVER.md), copy the
# backup folder across, point BACKUP_DIR at it, and run this.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ ! -f .env ]; then echo "Run this from the ok-hunt folder (no .env here)."; exit 1; fi

if [ $# -eq 0 ]; then
  echo "Backups available (newest last):"
  docker compose run --rm --no-deps --entrypoint sh backup -c 'ls -1 /backups/db/ 2>/dev/null | grep "^db-" | sed "s|^|  db/|"' \
    || echo "  (none found: is BACKUP_DIR in .env right?)"
  echo
  echo "Restore one with:  ops/restore.sh db/db-YYYY-MM-DD.dump"
  exit 0
fi

DUMP=$1
case "$DUMP" in db/db-*.dump) ;; *) echo "Give a file like db/db-2026-12-10.dump"; exit 1 ;; esac

echo "This REPLACES the database with $DUMP. Anything saved since that backup is lost."
read -r -p "Type yes to continue: " answer
[ "$answer" = "yes" ] || { echo "Nothing changed."; exit 1; }

echo "Stopping the app..."
docker compose stop app

# The "restore" service (docker-compose.yml, profile "restore") is the backup
# image with the photo storage mounted writable.
docker compose --profile restore run --rm restore bash -c '
  set -euo pipefail
  test -f "/backups/$0" || { echo "No such backup: $0"; exit 1; }
  echo "Replacing the database..."
  # Close any leftover connections, then start from an empty database.
  psql -X -d postgres -qc "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '"'"'okhunt'"'"' AND pid <> pg_backend_pid()" >/dev/null
  dropdb --maintenance-db=postgres --if-exists okhunt
  createdb --maintenance-db=postgres okhunt
  pg_restore --exit-on-error --no-owner -d okhunt "/backups/$0"
  echo "Copying photos back..."
  if [ -d /backups/photos ]; then cp -Rn /backups/photos/. /data/photos/; fi
  chown -R 1000:1000 /data/photos
  echo "Database and photos restored."
' "$DUMP"

echo "Starting the app..."
docker compose start app
echo "Done. Open the app and check your pins and logs are there."
