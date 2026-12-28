#!/usr/bin/env bash
# Put the database back as it was minutes before the server was lost: the last
# copy of its files plus every change sent since. Run by the owner of the Azure
# account, after `az login`, on the computer that has the private key and docker.
#
#   ACCOUNT=<storage account> bash deploy/scripts/restore-database.sh prod database.dump.gpg
#
# UNTIL='2027-01-15 14:05:00+00' stops at that moment instead, for example just
# before something was deleted by mistake.
#
# The result is encrypted for the same key. It takes the place of the nightly
# TIME-database.dump.gpg in the restore steps of docs/ops/OFFSITE_BACKUP.md.
# The opened database is kept in memory, without a network. Ends with 3, and says
# LOOK, when there is a result but something is missing at its end.
set -euo pipefail
umask 077
: "${ACCOUNT:?}" "${1:?which server: prod or staging}" "${2:?the file to write}"
PREFIX="$1"; RESULT="$2"; UNTIL="${UNTIL:-}"
[ ! -e "$RESULT" ] || { echo "$RESULT exists already" >&2; exit 1; }
[ -z "$UNTIL" ] || [[ "$UNTIL" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}\ [0-9]{2}:[0-9]{2}:[0-9]{2}\+00$ ]] || { echo "UNTIL must look like 2027-01-15 14:05:00+00" >&2; exit 1; }
DB="mcl-restore-$$"
WORK="$(mktemp -d /tmp/mclr.XXXXXX)"
trap 'docker rm -f -v "$DB" >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
trap 'exit 130' INT TERM
fail() { echo "FAILED: $1" >&2; exit 1; }
LOOK=""
look() { echo "LOOK: $1" >&2; LOOK=1; }
CONTAINER="${CONTAINER:-nightly}"

# 1. Which series: the last one that counts, see backup-offsite.sh. The storage's own clock decides, not the server's.
az storage blob list --account-name "$ACCOUNT" --only-show-errors --container-name "$CONTAINER" --prefix "$PREFIX-changes/" --num-results '*' \
  --query "[].[properties.creationTime, name]" --output tsv | LC_ALL=C sort > "$WORK/all"
before="9"; if [ -n "$UNTIL" ]; then before="${UNTIL:0:10}T${UNTIL:11:8}"; fi
base="$(awk -F'\t' -v before="$before" '$1 < before && $2 ~ /\/ready$/ {last=$2} END {print last}' "$WORK/all")"
[ -n "$base" ] || fail "nothing of $PREFIX that changes can go on top of${UNTIL:+ from before $UNTIL}. Use a nightly database.dump.gpg"
series="${base%/ready}"; base="$series/base.tar.gz.gpg"
awk -F'\t' -v s="$series/" 'index($2, s) == 1 {n=substr($2, length(s) + 1); if (n ~ /^[0-9A-F]+\.gz\.gpg$/ && length(n) == 31) print substr(n, 1, 24) "\t" $1}' "$WORK/all" | LC_ALL=C sort > "$WORK/segments"
[ -s "$WORK/segments" ] || fail "no changes in $series"
last="$(tail -1 "$WORK/segments" | cut -f1)"; last_sent="$(tail -1 "$WORK/segments" | cut -f2)"
echo "Series $series, $(wc -l < "$WORK/segments" | tr -d ' ') files with changes, the last sent at $last_sent" >&2
newest="$(grep -E '/[0-9A-F]{24}\.gz\.gpg$' "$WORK/all" | tail -1 | cut -f2)"
if [ -z "$UNTIL" ] && ! cut -f1 "$WORK/segments" | grep -qx "$(basename "$newest" .gz.gpg)"; then look "the server sent changes later, to ${newest%/*}, that cannot be used: that series was never finished."; fi
az storage blob download-batch --account-name "$ACCOUNT" --only-show-errors --source "$CONTAINER" --pattern "$series/*" --destination "$WORK" --output none

# 2. Open them into memory. The same kind of processor as the server: some indexes depend on it.
docker run -d --name "$DB" --network none --platform "${PLATFORM:-linux/amd64}" --tmpfs /restore:exec --entrypoint sleep "${IMAGE:-postgres:16.14-alpine}" infinity >/dev/null
into() { docker exec -i -u postgres "$DB" sh -c "$1"; }
docker exec "$DB" sh -c 'mkdir -m 700 /restore/data /restore/changes && chown postgres /restore/data /restore/changes'
gpg --quiet --decrypt "$WORK/$base" | into 'tar -xzf - -C /restore/data' || fail "the copy of the database could not be opened. For the series before it, set UNTIL to just before $(awk -F'\t' -v b="$base" '$2 == b {print $1}' "$WORK/all")"
while read -r segment _; do
  # Without it Postgres stops there, which is noticed below.
  gpg --quiet --decrypt "$WORK/$series/$segment.gz.gpg" < /dev/null | into "cat > /restore/changes/new && gunzip -t < /restore/changes/new && mv /restore/changes/new /restore/changes/$segment.gz" \
    || { echo "$segment could not be opened. Going on with what is before it." >&2; break; }
done < "$WORK/segments"
started="$(into "sed -n 's/^START TIME: \\(.*\\) UTC\$/\\1/p' /restore/data/backup_label" < /dev/null)"
[ -n "$started" ] || fail "the copy of the database does not say when it was made"
[ -z "$UNTIL" ] || [[ "$started" < "${UNTIL:0:19}" ]] || fail "by the server's clock the copy is from $started, after UNTIL"

# 3. Postgres plays them back, and only answers once it is done
sql() { docker exec -u postgres "$DB" psql -XAtq -v ON_ERROR_STOP=1 -U "${DB_USER:-mycargolens}" -d "${DB_NAME:-mycargolens}" -c "$1"; }
into 'cat >> /restore/data/postgresql.auto.conf && touch /restore/data/recovery.signal' <<C
restore_command = 'gunzip -c /restore/changes/%f.gz > "%p"'
recovery_target_action = 'promote'
hot_standby = off
max_slot_wal_keep_size = -1
timezone = 'UTC'
C
play() { # play [until]: fails when Postgres gives up
  into "pg_ctl -D /restore/data -l /restore/log -W ${1:+-o \"-c recovery_target_time='$1'\"} start >/dev/null; sleep 1" < /dev/null
  local answer
  while :; do
    answer="$(sql 'select pg_is_in_recovery()' 2>&1 || true)"
    [ "$answer" != f ] || return 0
    into 'pg_ctl -D /restore/data status >/dev/null' < /dev/null || return 1
    case "$answer" in t|*"database system is"*|*"No such file"*) sleep 0.5;; *) fail "$answer";; esac
  done
}
to_end="" # did it go on to the last change there is
if [ -z "$UNTIL" ]; then to_end=1; play || { into 'tail -20 /restore/log' < /dev/null >&2; fail "Postgres could not play the changes back"; }
elif ! play "$UNTIL"; then
  into 'grep -q "recovery ended before configured recovery target was reached" /restore/log' < /dev/null || { into 'tail -20 /restore/log' < /dev/null >&2; fail "Postgres could not play the changes back until then"; }
  # Nothing was saved after UNTIL, as far as was sent.
  to_end=1; play || { into 'tail -20 /restore/log' < /dev/null >&2; fail "Postgres could not play the changes back"; }
  [[ "${last_sent:0:19}" > "$before" ]] || look "changes were only sent up to $last_sent. What came after that and before $UNTIL is not in it."
fi

# Postgres stops without a word at a missing or damaged file. The new timeline says where it stopped.
if [ -n "$to_end" ]; then
  stopped="$(into 'cat "$(ls /restore/data/pg_wal/*.history | sort | tail -1)"' < /dev/null | awk 'NF {at=$2} END {print at}')"
  reached="$(sql "select '$stopped'::pg_lsn - '0/0' > (('x${last:8:8}'::bit(32)::bigint * 256 + 'x${last:16:8}'::bit(32)::bigint) * 16777216)")"
  [ "$reached" = t ] || look "a file with changes is missing or damaged. The database is as it was at $stopped, and what came after is not in it."
fi
at="$(into "sed -n 's/.*last completed transaction was at log time //p' /restore/log | tail -1" < /dev/null)"
echo "The last change played back: ${at:-none, nothing changed after the copy of $started}" >&2

# 4. Reads every row, and gives a file that any server can take
owner="$(gpg --list-packets --batch "$WORK/$base" 2>/dev/null | sed -n 's/^:pubkey enc packet:.*keyid \([0-9A-F]*\).*/\1/p' | head -1)"
docker exec -u postgres "$DB" pg_dump -U "${DB_USER:-mycargolens}" --format=custom "${DB_NAME:-mycargolens}" \
  | gpg --batch --quiet --trust-model always --compress-algo none --encrypt --recipient "$owner" --output "$RESULT" || { rm -f "$RESULT"; fail "the result could not be written"; }
echo "Written: $RESULT" >&2
[ -z "$LOOK" ] || exit 3
