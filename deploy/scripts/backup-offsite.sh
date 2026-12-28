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
# database since: <prefix>-changes/<date>/<time>-<Postgres's own file name>.
# restore-database.sh puts these on top of the nightly copy.
set -euo pipefail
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
case "$MODE" in full) LOCK=lock; MAX_TIME=3600;; changes) LOCK=lock-changes; MAX_TIME=90; BACKUP_PREFIX="$BACKUP_PREFIX-changes";; *) echo "usage: $0 [changes]" >&2; exit 2;; esac

mkdir -p "$STATE_DIR"
exec 9>"$STATE_DIR/$LOCK"
if command -v flock >/dev/null; then flock -n 9 || { echo "[offsite] another run is busy ($MODE)" >&2; exit 1; }; fi

WORK="$(mktemp -d "$STATE_DIR/run.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
trap 'echo "[offsite] FAILED at line $LINENO" >&2' ERR
mkdir "$WORK/gnupg"

DAY="$(date -u +%Y-%m-%d)"
TIME="$(date -u +%H%M%SZ)"

encrypt() { # encrypt <file>, from stdin
  gpg --homedir "$WORK/gnupg" --batch --quiet --no-autostart --compress-algo none --cipher-algo AES256 \
    --recipient-file "$BACKUP_PUBKEY" --output "$1" --encrypt
}

send() { # send <file> <name>
  local size md5 code
  size="$(wc -c < "$1" | tr -d ' ')"
  if [ "$size" -gt "$MAX_BYTES" ]; then echo "[offsite] $2 is too large for one request ($size bytes)" >&2; return 1; fi
  md5="$(openssl dgst -md5 -binary "$1" | base64)"
  # The token goes through a file: arguments are visible to every process.
  # Azure compares the checksum, and refuses a name that exists.
  printf 'url = "%s/%s/%s/%s-%s?%s"\n' "$BACKUP_URL" "$BACKUP_PREFIX" "$DAY" "$TIME" "$2" "$BACKUP_SAS" > "$WORK/curl"
  code="$(curl --silent --show-error --config "$WORK/curl" --request PUT --upload-file "$1" \
    --retry 4 --retry-delay 15 --connect-timeout 30 --max-time "$MAX_TIME" \
    -H 'Expect:' -H 'x-ms-version: 2023-11-03' -H 'x-ms-blob-type: BlockBlob' -H "Content-MD5: $md5" -H 'If-None-Match: *' \
    --output "$WORK/answer" --write-out '%{http_code}')"
  if [ "$code" != 201 ]; then
    echo "[offsite] storage refused $2: HTTP $code $(grep -o '<Code>[^<]*' "$WORK/answer" 2>/dev/null | cut -c7-)" >&2
    return 1
  fi
  echo "$2 $size $(openssl dgst -sha256 -r "$1" | cut -d' ' -f1)" >> "$WORK/complete"
  [ "$MODE" = changes ] || echo "[offsite] sent $2 ($size bytes)"
}

sql() { docker exec "$DB_CONTAINER" psql -XAtq -v ON_ERROR_STOP=1 -U "$DB_USER" -d "$DB_NAME" -c "$1"; }

# Postgres keeps every change file until this slot has moved past it, so nothing
# is skipped when a run fails or the storage is away for a while.
SLOT=offsite_changes
slot="$(sql "select coalesce(wal_status, 'lost') from pg_replication_slots where slot_name = '$SLOT'")"
NEEDS_FULL="$STATE_DIR/needs-full" # the changes sent have no nightly copy to go on top of yet

changes() {
  local name end few
  if [ -z "$slot" ] || [ "$slot" = lost ]; then
    # Without a limit, a storage that stays away would fill the server's disk.
    if [ "$(sql 'show max_slot_wal_keep_size')" = -1 ]; then echo "[offsite] set max_slot_wal_keep_size first, see docs/ops/OFFSITE_BACKUP.md" >&2; return 1; fi
    echo "[offsite] changes: starting$([ -z "$slot" ] || echo " again, some were lost"). A full copy follows"
    touch -t 200001010000 "$NEEDS_FULL"
    if [ -n "$slot" ]; then sql "select pg_drop_replication_slot('$SLOT')" >/dev/null; fi
    sql "select pg_create_physical_replication_slot('$SLOT', true)" >/dev/null
  fi
  # Closes the current file. The restore point makes sure that there is one also
  # when nothing changed: that is how the check sees that this still runs.
  # Not while many are waiting: each takes 16 MB on this server, however little is in it.
  few="from pg_replication_slots where slot_name = '$SLOT' and pg_current_wal_lsn() - restart_lsn < 5 * pg_size_bytes(current_setting('wal_segment_size'))"
  sql "select pg_create_restore_point('offsite') $few" >/dev/null
  sql "select pg_switch_wal() $few" >/dev/null
  sql "with s as (select restart_lsn - '0/0' as sent, pg_current_wal_flush_lsn() - '0/0' as written, pg_size_bytes(current_setting('wal_segment_size')) as size from pg_replication_slots where slot_name = '$SLOT')
    select pg_walfile_name('0/0'::pg_lsn + (n * size + 1)), '0/0'::pg_lsn + (n + 1) * size from s, generate_series(div(sent, size), div(written, size) - 1) as n order by n" > "$WORK/files"
  while IFS='|' read -r name end; do
    # shellcheck disable=SC2016 # for the shell in the container
    docker exec "$DB_CONTAINER" sh -c 'cat "$PGDATA/pg_wal/$1"' - "$name" < /dev/null | gzip | encrypt "$WORK/change.gpg"
    send "$WORK/change.gpg" "$name.gz.gpg"
    rm "$WORK/change.gpg"
    sql "select pg_replication_slot_advance('$SLOT', '$end')" < /dev/null >/dev/null
  done < "$WORK/files"
  # Once an hour until it works.
  if [ -n "$(find "$NEEDS_FULL" -mmin +60 2>/dev/null)" ]; then
    touch "$NEEDS_FULL"
    bash "$0" 9>&-
    rm "$NEEDS_FULL"
  fi
}

: > "$WORK/complete"
if [ "$MODE" = changes ]; then changes; exit; fi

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

# Changes only fit on a copy of the database's own files.
if [ -n "$slot" ]; then
  docker exec "$DB_CONTAINER" pg_basebackup -U "$DB_USER" --pgdata=- --format=tar --wal-method=fetch --checkpoint=fast | gzip | encrypt "$WORK/base.gpg"
  send "$WORK/base.gpg" base.tar.gz.gpg
fi

cp "$WORK/complete" "$WORK/complete-copy"
send "$WORK/complete-copy" complete
LC_ALL=C sort -u "$SENT" "$WORK/uploads-new" > "$WORK/uploads-sent"
mv "$WORK/uploads-sent" "$SENT"
echo "[offsite] done: $BACKUP_PREFIX/$DAY/$TIME"
