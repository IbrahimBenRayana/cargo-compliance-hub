#!/usr/bin/env bash
# Nightly copy of everything a new server needs, encrypted and sent off this
# one: the database, the uploaded documents, the settings and the CBP keystore.
#
# This server can add files to the storage and nothing else: it cannot read,
# replace or delete them, and it cannot decrypt them either (it only has the
# public key). See docs/ops/OFFSITE_BACKUP.md for setup and restore.
#
# Each run writes <prefix>/<date>/<time>-*.gpg and, only when every file has
# arrived, <time>-complete. check-offsite-backup.sh looks for that last file
# from outside the server.
#
# `backup-offsite.sh changes`, every 2 minutes, sends what changed in the
# database since, in series: <prefix>-changes/<date>/<time>-<random>/ holds one
# copy of the database's own files (base.tar.gz.gpg) and every change file after
# it, under Postgres's own names. It counts once it holds `ready`.
# restore-database.sh puts them together.
set -Eeuo pipefail
umask 077

CONF="${BACKUP_CONF:-/etc/mycargolens-backup.conf}"
# BACKUP_URL     container address, https://<account>.blob.core.windows.net/<container>
# BACKUP_SAS     its add-only token, without the leading "?"
# BACKUP_PREFIX  prod or staging
# BACKUP_PUBKEY  file with the public key
# shellcheck source=/dev/null
. "$CONF"
: "${BACKUP_URL:?}" "${BACKUP_SAS:?}" "${BACKUP_PREFIX:?}" "${BACKUP_PUBKEY:?}"

APP_DIR="${APP_DIR:-/opt/mycargolens}"
DB_CONTAINER="${BACKUP_DB_CONTAINER:-mycargolens-db}"
DB_NAME="${BACKUP_DB_NAME:-mycargolens}"
DB_USER="${BACKUP_DB_USER:-mycargolens}"
UPLOADS_DIR="${UPLOADS_DIR:-$(docker volume inspect -f '{{.Mountpoint}}' mycargolens_uploads_data)}"
STATE_DIR="${STATE_DIR:-/var/lib/mycargolens-backup}"
SETTINGS="${BACKUP_SETTINGS:-.env docker-compose.yml mqipt}" # in APP_DIR
MAX_BYTES=$((4500 * 1024 * 1024)) # Azure takes up to 5000 MiB in one request

MODE="${1:-full}"
case "$MODE" in full) LOCK=lock;; changes) LOCK=lock-changes;; *) echo "usage: $0 [changes]" >&2; exit 2;; esac

mkdir -p "$STATE_DIR"
exec 9>"$STATE_DIR/$LOCK"
if command -v flock >/dev/null; then flock -n 9 || { echo "[offsite] another run is busy ($MODE)" >&2; exit 1; }; fi

rm -rf "$STATE_DIR/run-$MODE".* # of a run that was killed
if [ "$MODE" = full ]; then rm -rf "$STATE_DIR"/run.*; fi # and of an older version of this script
WORK="$(mktemp -d "$STATE_DIR/run-$MODE.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
trap 'echo "[offsite] FAILED at line $LINENO" >&2' ERR
mkdir "$WORK/gnupg"

DAY="$(date -u +%Y-%m-%d)"
TIME="$(date -u +%H%M%SZ)"

encrypt() { # encrypt <file>, from stdin
  gpg --homedir "$WORK/gnupg" --batch --quiet --no-autostart --compress-algo none --cipher-algo AES256 \
    --recipient-file "$BACKUP_PUBKEY" --output "$1" --encrypt
}

PLACE="$BACKUP_PREFIX/$DAY/$TIME-"
MAX_TIME=3600
RETRY=4
send() { # send <file> <name>; 9 when the name exists
  local size md5 code
  size="$(wc -c < "$1" | tr -d ' ')"
  if [ "$size" -gt "$MAX_BYTES" ]; then echo "[offsite] $2 is too large for one request ($size bytes)" >&2; return 1; fi
  md5="$(openssl dgst -md5 -binary "$1" | base64)"
  # The token goes through a file: arguments are visible to every process.
  # Azure compares the checksum, and refuses a name that exists.
  printf 'url = "%s/%s%s?%s"\n' "$BACKUP_URL" "$PLACE" "$2" "$BACKUP_SAS" > "$WORK/curl"
  code="$(curl --silent --show-error --config "$WORK/curl" --request PUT --upload-file "$1" \
    --retry "$RETRY" --retry-delay 15 --connect-timeout 30 --max-time "$MAX_TIME" \
    -H 'Expect:' -H 'x-ms-version: 2023-11-03' -H 'x-ms-blob-type: BlockBlob' -H "Content-MD5: $md5" -H 'If-None-Match: *' \
    --output "$WORK/answer" --write-out '%{http_code}')"
  if [ "$MODE" = changes ] && [ "$code" = 409 ]; then return 9; fi
  if [ "$code" != 201 ]; then
    echo "[offsite] storage refused $2: HTTP $code $(grep -o '<Code>[^<]*' "$WORK/answer" 2>/dev/null | cut -c7-)" >&2
    return 1
  fi
  echo "$2 $size $(openssl dgst -sha256 -r "$1" | cut -d' ' -f1)" >> "$WORK/complete"
  [ "$MODE" = changes ] || echo "[offsite] sent $2 ($size bytes)"
}

: > "$WORK/complete"

# ---- Changes ----

SLOT=offsite_changes          # Postgres keeps every change file until this has moved past it
SERIES="$STATE_DIR/series"    # the one that changes go to now
SENT_TO="$STATE_DIR/sent-to"  # where in Postgres's changes the last file sent ends
sql() { docker exec "$DB_CONTAINER" psql -XAtq -v ON_ERROR_STOP=1 -U "$DB_USER" -d "$DB_NAME" -c "$1" < /dev/null; }

ship() { # ship <series>...: every file since the last run, to each of them. A series that already has another file of that name is over
  local few closed name end at code newest="${*: -1}" size="pg_size_bytes(current_setting('wal_segment_size'))"
  few="from pg_replication_slots where slot_name = '$SLOT' and pg_current_wal_lsn() - restart_lsn < 5 * $size"
  while :; do
    # Closes the current file. The restore point makes sure that there is one also when nothing
    # changed: that is how the check sees that this still runs. Not while many are waiting,
    # each takes 16 MB on this server: they go first.
    closed="$(sql "select 1 $few")"
    if [ -n "$closed" ]; then
      sql "select pg_create_restore_point('offsite')" >/dev/null
      sql "select pg_switch_wal()" >/dev/null
    fi
    sql "with s as (select restart_lsn - '0/0' as sent, pg_current_wal_flush_lsn() - '0/0' as written, $size as size from pg_replication_slots where slot_name = '$SLOT')
      select pg_walfile_name('0/0'::pg_lsn + (n * size + 1)), '0/0'::pg_lsn + (n + 1) * size from s, generate_series(div(sent, size), div(written, size) - 1) as n order by n" > "$WORK/files"
    while IFS='|' read -r name end; do
      # shellcheck disable=SC2016 # for the shell in the container
      docker exec "$DB_CONTAINER" sh -c 'cat "$PGDATA/pg_wal/$1"' - "$name" < /dev/null | gzip | encrypt "$WORK/change.gpg"
      for at in "$@"; do
        [ -e "$WORK/over-${at##*/}" ] && continue
        PLACE="$BACKUP_PREFIX-changes/$at/" code=0
        send "$WORK/change.gpg" "$name.gz.gpg" || code=$?
        # The server was put back to an earlier state, or an answer got lost.
        if [ "$code" = 9 ]; then touch "$WORK/over-${at##*/}"; elif [ "$code" != 0 ]; then return 1; fi
      done
      rm "$WORK/change.gpg"
      [ -e "$WORK/over-${newest##*/}" ] && return 0 # not sent anywhere that lasts: stays waiting
      sql "select pg_replication_slot_advance('$SLOT', '$end')" >/dev/null
      echo "$end" > "$SENT_TO"
    done < "$WORK/files"
    # Postgres gave up on it just now. The next run starts again.
    [ -s "$WORK/files" ] || { echo "[offsite] the server no longer has all changes" >&2; return 1; }
    [ -z "$closed" ] || return 0
  done
}

finish() { # makes the new series count, and goes on with it. Until then, everything sent is also in the old one
  local code=0
  PLACE="$BACKUP_PREFIX-changes/$(cat "$SERIES.new")/"
  echo ready > "$WORK/ready"
  send "$WORK/ready" ready || code=$?
  [ "$code" = 0 ] || [ "$code" = 9 ] || return 1 # 9: it was sent, and this was interrupted
  mv "$SERIES.new" "$SERIES"
}

changes() {
  local series="" new status
  RETRY=1 MAX_TIME=60
  # Without a limit, a storage that stays away would fill the server's disk.
  if [ "$(sql 'show max_slot_wal_keep_size')" = -1 ]; then echo "[offsite] set max_slot_wal_keep_size first, see docs/ops/OFFSITE_BACKUP.md" >&2; return 1; fi
  status="$(sql "select coalesce(wal_status, 'lost') from pg_replication_slots where slot_name = '$SLOT'")"
  if [ "$status" = lost ]; then
    echo "[offsite] changes: the storage was away too long, some are lost"
    sql "select pg_drop_replication_slot('$SLOT')" >/dev/null; status=""
  fi
  if [ -z "$status" ]; then
    rm -f "$SERIES" "$SERIES.new" "$SENT_TO"
    sql "select pg_create_physical_replication_slot('$SLOT', true)" >/dev/null
  fi
  if [ -s "$SERIES.new" ]; then finish; fi
  if [ -s "$SENT_TO" ] && [ "$(sql "select restart_lsn < '$(cat "$SENT_TO")' from pg_replication_slots where slot_name = '$SLOT'")" != f ]; then
    echo "[offsite] changes: the database is at an earlier point than what was sent"
    rm -f "$SERIES" "$SENT_TO"
  fi
  if [ -s "$SERIES" ]; then
    series="$(cat "$SERIES")"
    ship "$series"
    if [ -e "$WORK/over-${series##*/}" ]; then rm -f "$SERIES"; series=""; fi
  fi
  if [ -n "$series" ] && [ -z "$(find "$SERIES" -mmin +1430)" ]; then return 0; fi

  # A new series every day. Tried again at each run until it works; the old one goes on until then.
  new="$DAY/$TIME-$(openssl rand -hex 4)"
  docker exec "$DB_CONTAINER" pg_basebackup -U "$DB_USER" --pgdata=- --format=tar --wal-method=fetch --checkpoint=fast < /dev/null | gzip | encrypt "$WORK/base.gpg"
  PLACE="$BACKUP_PREFIX-changes/$new/" MAX_TIME=1800
  send "$WORK/base.gpg" base.tar.gz.gpg
  rm "$WORK/base.gpg"
  MAX_TIME=60
  # To both, so that the old one reaches past the moment at which the new one starts.
  # shellcheck disable=SC2086 # none or one
  ship $series "$new"
  if [ -e "$WORK/over-${new##*/}" ]; then echo "[offsite] changes: $new was interrupted" >&2; return 1; fi
  echo "$new" > "$SERIES.tmp"
  mv "$SERIES.tmp" "$SERIES.new"
  finish
  echo "[offsite] changes: new series $new"
}

if [ "$MODE" = changes ]; then changes; exit; fi

# ---- Nightly copy ----

# pg_dump fails here, not at restore time: pipefail stops the run.
docker exec "$DB_CONTAINER" pg_dump -U "$DB_USER" --format=custom "$DB_NAME" | encrypt "$WORK/database.gpg"
send "$WORK/database.gpg" database.dump.gpg

for f in $SETTINGS; do [ -r "$APP_DIR/$f" ] || { echo "[offsite] missing: $APP_DIR/$f" >&2; exit 1; }; done
# shellcheck disable=SC2086 # a list of names
tar -cf - -C "$APP_DIR" $SETTINGS | encrypt "$WORK/settings.gpg"
send "$WORK/settings.gpg" settings.tar.gpg

# Documents never change once uploaded, so each is sent once. Without the list of
# those already sent, all of them go again.
SENT="$STATE_DIR/uploads-sent-$BACKUP_PREFIX"
touch "$SENT"
(cd "$UPLOADS_DIR" && find . -type f | LC_ALL=C sort) > "$WORK/uploads"
LC_ALL=C comm -13 "$SENT" "$WORK/uploads" > "$WORK/uploads-new"
if [ -s "$WORK/uploads-new" ]; then
  tar -cf - -C "$UPLOADS_DIR" -T "$WORK/uploads-new" | encrypt "$WORK/uploads.gpg"
  send "$WORK/uploads.gpg" uploads.tar.gpg
fi

cp "$WORK/complete" "$WORK/complete-copy"
send "$WORK/complete-copy" complete
LC_ALL=C sort -u "$SENT" "$WORK/uploads-new" > "$WORK/uploads-sent"
mv "$WORK/uploads-sent" "$SENT"
echo "[offsite] done: $BACKUP_PREFIX/$DAY/$TIME"
