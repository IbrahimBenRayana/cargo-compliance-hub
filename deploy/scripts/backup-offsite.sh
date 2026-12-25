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

mkdir -p "$STATE_DIR"
exec 9>"$STATE_DIR/lock"
if command -v flock >/dev/null; then flock -n 9 || { echo "[offsite] another run is busy" >&2; exit 1; }; fi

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
    --retry 4 --retry-delay 15 --connect-timeout 30 --max-time 3600 \
    -H 'Expect:' -H 'x-ms-version: 2023-11-03' -H 'x-ms-blob-type: BlockBlob' -H "Content-MD5: $md5" -H 'If-None-Match: *' \
    --output "$WORK/answer" --write-out '%{http_code}')"
  if [ "$code" != 201 ]; then
    echo "[offsite] storage refused $2: HTTP $code $(grep -o '<Code>[^<]*' "$WORK/answer" 2>/dev/null | cut -c7-)" >&2
    return 1
  fi
  echo "$2 $size $(openssl dgst -sha256 -r "$1" | cut -d' ' -f1)" >> "$WORK/complete"
  echo "[offsite] sent $2 ($size bytes)"
}

: > "$WORK/complete"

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
