#!/bin/bash
# Nightly backups of the database and photos, with a restore TEST every time.
#
# Runs inside the "backup" container (docker-compose.yml), which uses the same
# PostGIS image as the database, so pg_dump / pg_restore match its version.
#
#   backup.sh          wait for BACKUP_TIME each day, back up, repeat (the container's job)
#   backup.sh once     back up right now and exit (try it after setting up)
#
# WHAT IT DOES
#   1. Database: pg_dump in PostgreSQL's "custom" format (compressed, and can
#      restore one table at a time if ever needed) to db/db-YYYY-MM-DD.dump.
#      Written under a temporary name first, so a half-written file never
#      looks like a good backup.
#   2. Photos: copies any photo file not already in photos/. Photo files never
#      change once uploaded (a new photo gets a new name), so copying only new
#      ones keeps one complete copy without re-copying gigabytes every night.
#   3. Restore test: restores the new dump into a scratch database, checks
#      the tables came back with rows, then drops it. A backup that has never
#      been restored is only a hope; this one is restored every night.
#   4. Clean-up: keeps the last BACKUP_KEEP_DAYS daily dumps plus the one from
#      the 1st of each month for BACKUP_KEEP_MONTHS months.
#   5. Records the result in the backup_runs table; the app shows it under
#      Menu > Server health and alerts admins' phones if backups stop.
#
# The backup folder is a folder on the HOST (BACKUP_DIR in .env). Put it on a
# DIFFERENT disk from the one Docker keeps its data on, or a dead disk takes
# the backups with it. See docs/SERVER.md.
set -euo pipefail

BACKUP_DIR=/backups
PHOTOS_DIR=/data/photos
KEEP_DAYS=${BACKUP_KEEP_DAYS:-14}
KEEP_MONTHS=${BACKUP_KEEP_MONTHS:-12}
BACKUP_TIME=${BACKUP_TIME:-03:30}
CHECK_DB=okhunt_restore_check
export PGHOST=${PGHOST:-db} PGUSER=${PGUSER:-okhunt} PGDATABASE=${PGDATABASE:-okhunt}
# Hide harmless notices like "database ... does not exist, skipping".
export PGOPTIONS="-c client_min_messages=warning"

log() { echo "$(date '+%F %T') $*"; }

# SQL string literal: double any single quotes.
q() { printf "'%s'" "${1//\'/\'\'}"; }

# Save the result for the app. A failure here (say the app hasn't created
# the table yet on a brand-new server) is logged but doesn't fail the backup.
record() { # ok verified file db_bytes photo_files message
  local free total
  read -r total free < <(df -B1 --output=size,avail "$BACKUP_DIR" | tail -1)
  psql -q -X -v ON_ERROR_STOP=1 -c "INSERT INTO backup_runs
      (started_at, ok, verified, file, db_bytes, photo_files, disk_free_bytes, disk_total_bytes, message)
    VALUES ($(q "$STARTED"), $1, $2, $(q "$3"), ${4:-NULL}, ${5:-NULL}, $free, $total, $(q "$6"))" \
    || log "WARNING: could not record the result in the database"
}

backup_once() {
  STARTED=$(date -u +%FT%TZ)
  local day file tmp
  day=$(date +%F)
  mkdir -p "$BACKUP_DIR/db" "$BACKUP_DIR/photos"
  file="db/db-$day.dump"
  tmp="$BACKUP_DIR/db/.partial-$day.dump"

  # If anything below fails, record the failure (with the step) and stop.
  STEP="starting"
  trap 'log "Backup FAILED while $STEP"; record false false "" "" "" "Failed while $STEP."; rm -f "$tmp"; exit 1' ERR

  # ---- 1. database ----
  STEP="dumping the database"
  log "Dumping the database"
  pg_dump -Fc -f "$tmp"
  mv "$tmp" "$BACKUP_DIR/$file"
  local db_bytes
  db_bytes=$(stat -c %s "$BACKUP_DIR/$file")

  # ---- 2. photos: copy the new ones ----
  STEP="copying photos"
  local copied=0 total=0 rel
  if [ -d "$PHOTOS_DIR" ]; then
    while IFS= read -r -d '' rel; do
      total=$((total + 1))
      if [ ! -e "$BACKUP_DIR/photos/$rel" ]; then
        mkdir -p "$(dirname "$BACKUP_DIR/photos/$rel")"
        cp -p "$PHOTOS_DIR/$rel" "$BACKUP_DIR/photos/$rel.partial"
        mv "$BACKUP_DIR/photos/$rel.partial" "$BACKUP_DIR/photos/$rel"
        copied=$((copied + 1))
      fi
    done < <(cd "$PHOTOS_DIR" && find . -type f -printf '%P\0')
  fi
  log "Photos: $copied new, $total in all"

  # ---- 3. restore test ----
  STEP="testing a restore"
  log "Restoring into a scratch database to check the dump"
  dropdb --if-exists "$CHECK_DB"
  createdb "$CHECK_DB"
  pg_restore --exit-on-error --no-owner -d "$CHECK_DB" "$BACKUP_DIR/$file"
  # The same number of applied migrations as the live database, and at least
  # one user (a database with no users is not a real backup of this app).
  local live_migrations restored_migrations restored_users summary
  live_migrations=$(psql -X -tAc "SELECT count(*) FROM schema_migrations")
  restored_migrations=$(psql -X -d "$CHECK_DB" -tAc "SELECT count(*) FROM schema_migrations")
  restored_users=$(psql -X -d "$CHECK_DB" -tAc "SELECT count(*) FROM users")
  summary=$(psql -X -d "$CHECK_DB" -tAc "SELECT
      (SELECT count(*) FROM pins) || ' pins, ' || (SELECT count(*) FROM hunt_logs) || ' hunt logs, ' ||
      (SELECT count(*) FROM photos) || ' photos, ' || (SELECT count(*) FROM tracks) || ' tracks'")
  dropdb "$CHECK_DB"
  if [ "$restored_migrations" != "$live_migrations" ] || [ "$restored_users" -lt 1 ]; then
    STEP="checking the restored copy ($restored_migrations of $live_migrations migrations, $restored_users users)"
    false
  fi
  log "Restore test passed: $summary"

  # ---- 4. clean-up ----
  STEP="removing old backups"
  local keep_after month_after f d removed=0
  keep_after=$(date -d "-$KEEP_DAYS days" +%F)
  month_after=$(date -d "-$KEEP_MONTHS months" +%F)
  for f in "$BACKUP_DIR"/db/db-*.dump; do
    d=$(basename "$f" .dump); d=${d#db-}
    if [[ "$d" > "$keep_after" ]]; then continue; fi                   # recent: keep
    if [[ "$d" == *-01 && "$d" > "$month_after" ]]; then continue; fi  # 1st of a month: keep
    rm -f "$f"; removed=$((removed + 1))
  done
  [ "$removed" -gt 0 ] && log "Removed $removed old dump(s)"

  trap - ERR
  record true true "$file" "$db_bytes" "$total" "Restore test passed: $summary. $copied new photo(s) copied."
  log "Backup done: $file ($db_bytes bytes)"
}

# Seconds until the next BACKUP_TIME (in the container's TZ).
seconds_until_next() {
  local now next
  now=$(date +%s)
  next=$(date -d "today $BACKUP_TIME" +%s)
  [ "$next" -le "$now" ] && next=$(date -d "tomorrow $BACKUP_TIME" +%s)
  echo $((next - now))
}

if [ "${1:-}" = "once" ]; then
  backup_once
  exit 0
fi

log "Backups run daily at $BACKUP_TIME ($(date +%Z)) into $BACKUP_DIR"
# The server may have been off at backup time: if the newest dump is more
# than a day old (or there is none), back up a minute after starting.
newest=$(ls -1 "$BACKUP_DIR"/db/db-*.dump 2>/dev/null | sort | tail -1 || true)
if [ -z "$newest" ] || [ $(( $(date +%s) - $(stat -c %Y "$newest") )) -gt 90000 ]; then
  sleep 60
  # In a subshell, so one failed night doesn't stop the container.
  ( backup_once ) || true
fi
while true; do
  sleep "$(seconds_until_next)"
  ( backup_once ) || true
done
