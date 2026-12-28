#!/usr/bin/env bash
# Put the database back as it was minutes before the server was lost: the last
# nightly copy plus every change sent since. Run by the owner of the Azure
# account, after `az login`, on the computer that has the private key and docker.
#
#   ACCOUNT=<storage account> bash deploy/scripts/restore-database.sh prod database.dump.gpg
#
# UNTIL='2027-01-15 14:05:00+00' stops at that moment instead, for example just
# before something was deleted by mistake.
#
# The result is encrypted for the same key. It takes the place of the nightly
# TIME-database.dump.gpg in the restore steps of docs/ops/OFFSITE_BACKUP.md.
# The opened database is only ever in memory, without a network.
set -euo pipefail
umask 077
: "${ACCOUNT:?}" "${1:?which server: prod or staging}" "${2:?the file to write}"
PREFIX="$1"; RESULT="$2"; UNTIL="${UNTIL:-}"
[ ! -e "$RESULT" ] || { echo "$RESULT exists already" >&2; exit 1; }
[ -z "$UNTIL" ] || [[ "$UNTIL" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}\ [0-9]{2}:[0-9]{2}:[0-9]{2}\+00$ ]] || { echo "UNTIL must look like 2027-01-15 14:05:00+00" >&2; exit 1; }
DB="mcl-restore-$$"
WORK="$(mktemp -d /tmp/mclr.XXXXXX)"
trap 'docker rm -f "$DB" >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
trap 'exit 130' INT TERM
fail() { echo "FAILED: $1" >&2; exit 1; }
store() { local what="$1"; shift; az storage blob "$what" --account-name "$ACCOUNT" --only-show-errors "$@"; }
CONTAINER="${CONTAINER:-nightly}"

# 1. The last complete nightly copy that can take changes
before="9999"
if [ -n "$UNTIL" ]; then before="${UNTIL:0:10}/${UNTIL:11:2}${UNTIL:14:2}${UNTIL:17:2}Z"; fi
names="$(store list --container-name "$CONTAINER" --prefix "$PREFIX/" --num-results '*' --query "[?ends_with(name, '-complete') || ends_with(name, '-base.tar.gz.gpg')].name" --output tsv | LC_ALL=C sort)"
start=""
while read -r name; do
  time="${name#"$PREFIX/"}"; time="${time%-complete}"
  if [[ "$name" == *-complete && "$time" < "$before" ]] && grep -qxF "$PREFIX/$time-base.tar.gz.gpg" <<< "$names"; then start="$time"; fi
done <<< "$names"
[ -n "$start" ] || fail "no complete copy of $PREFIX that changes can go on top of${UNTIL:+ from before $UNTIL}"
store download --container-name "$CONTAINER" --name "$PREFIX/$start-complete" --file "$WORK/complete" --no-progress --output none
store download --container-name "$CONTAINER" --name "$PREFIX/$start-base.tar.gz.gpg" --file "$WORK/base" --no-progress --output none
[ "$(openssl dgst -sha256 -r "$WORK/base" | cut -d' ' -f1)" = "$(awk '$1=="base.tar.gz.gpg" {print $3}' "$WORK/complete")" ] || fail "the nightly copy is not as it was sent"
echo "Starting from the copy of $start" >&2

# 2. The changes sent since. One can be there twice: then the last one counts.
mkdir "$WORK/get" "$WORK/changes"
day="${start%%/*}"
while [[ ! "$day" > "$(date -u +%Y-%m-%d)" ]]; do
  store download-batch --source "$CONTAINER" --pattern "$PREFIX-changes/$day/*" --destination "$WORK/get" --output none
  day="$(date -u -d "$day +1 day" +%Y-%m-%d 2>/dev/null || date -j -u -v+1d -f %Y-%m-%d "$day" +%Y-%m-%d)"
done
(cd "$WORK/get" && find . -name '*.gz.gpg' | LC_ALL=C sort) > "$WORK/list"
last="" last_time=""
while read -r file; do
  time="${file#"./$PREFIX-changes/"}"; segment="${time##*-}"; segment="${segment%.gz.gpg}"; time="${time%-*}"
  [[ "$time" < "$start" ]] && continue
  [[ "$segment" =~ ^[0-9A-F]{24}$ ]] || fail "unexpected file $file"
  mv "$WORK/get/$file" "$WORK/changes/$segment.gz.gpg"
  last="$segment"; last_time="$time"
done < "$WORK/list"
[ -n "$last" ] || fail "no changes were sent after that copy. Use its database.dump.gpg instead"
echo "$(find "$WORK/changes" -type f | wc -l | tr -d ' ') files with changes, the last sent at $last_time" >&2

# 3. Open them into memory. The same kind of processor as the server: some indexes depend on it.
docker run -d --name "$DB" --network none --platform "${PLATFORM:-linux/amd64}" --tmpfs /restore:exec --entrypoint sleep "${IMAGE:-postgres:16.14-alpine}" infinity >/dev/null
into() { docker exec -i -u postgres "$DB" sh -c "$1"; }
docker exec "$DB" sh -c 'mkdir -m 700 /restore/data /restore/changes && chown postgres /restore/data /restore/changes'
gpg --quiet --decrypt "$WORK/base" | into 'tar -xzf - -C /restore/data' || fail "the nightly copy could not be opened"
for file in "$WORK/changes/"*; do
  segment="$(basename "$file" .gz.gpg)"
  gpg --quiet --decrypt "$file" | into "cat > /restore/changes/$segment.gz" || fail "$segment could not be opened"
done

# 4. Postgres plays them back
into 'cat >> /restore/data/postgresql.auto.conf && touch /restore/data/recovery.signal' <<C
restore_command = 'gunzip -c /restore/changes/%f.gz > "%p"'
recovery_target_action = 'promote'
max_slot_wal_keep_size = -1
${UNTIL:+recovery_target_time = '$UNTIL'}
C
into 'pg_ctl -D /restore/data -l /restore/log -w -t 3600 start >/dev/null' < /dev/null || { into 'tail -20 /restore/log' < /dev/null >&2; fail "Postgres could not play the changes back"; }
sql() { docker exec -u postgres "$DB" psql -XAtq -v ON_ERROR_STOP=1 -U "${DB_USER:-mycargolens}" -d "${DB_NAME:-mycargolens}" -c "$1"; }
for _ in $(seq 7200); do [ "$(sql 'select pg_is_in_recovery()')" = t ] || break; sleep 0.5; done

# Postgres stops without a word at a missing or damaged file. The new timeline says where it stopped.
if [ -z "$UNTIL" ]; then
  stopped="$(into 'cat "$(ls /restore/data/pg_wal/*.history | sort | tail -1)"' < /dev/null | awk 'NF {at=$2} END {print at}')"
  reached="$(sql "select (('$stopped'::pg_lsn - '0/0') >= (('x${last:8:8}'::bit(32)::bigint * 256 + 'x${last:16:8}'::bit(32)::bigint) * 16777216))")"
  [ "$reached" = t ] || echo "LOOK: a file with changes is missing or damaged. The database is as it was at $stopped, and what came after is not in it." >&2
fi
echo "The last change in it: $(sql "select coalesce(pg_last_xact_replay_timestamp()::text, 'none')")" >&2

# 5. Reads every row, and gives a file that any server can take
owner="$(gpg --list-packets --batch "$WORK/base" 2>/dev/null | sed -n 's/^:pubkey enc packet:.*keyid \([0-9A-F]*\).*/\1/p' | head -1)"
docker exec -u postgres "$DB" pg_dump -U "${DB_USER:-mycargolens}" --format=custom "${DB_NAME:-mycargolens}" \
  | gpg --batch --quiet --trust-model always --compress-algo none --encrypt --recipient "$owner" --output "$RESULT" || { rm -f "$RESULT"; fail "the result could not be written"; }
echo "Written: $RESULT" >&2
[ "${reached:-t}" = t ] || exit 3
