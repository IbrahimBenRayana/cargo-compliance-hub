#!/usr/bin/env bash
# Sends the changes of a throwaway database, destroys it, and puts it back.
# Needs docker (postgres:16-alpine), gpg, curl and python3; `az` is replaced by
# a copy from a local folder. Touches nothing else.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d /tmp/offsite.XXXXXX)" # short: gpg's socket path has a limit
DB="changes-test-$$"
PORT="${PORT:-18978}"
export STORE="$T/store"
STORE_PID=""
cleanup() {
  [ -n "$STORE_PID" ] && kill "$STORE_PID" 2>/dev/null
  docker rm -f -v "$DB" >/dev/null 2>&1
  docker rmi "$DB-snapshot" >/dev/null 2>&1
  GNUPGHOME="$T/owner" gpgconf --kill all 2>/dev/null
  rm -rf "$T"
}
trap cleanup EXIT
ok() { echo "ok   $1"; }
fail() { echo "FAIL $1" >&2; [ -f "$T/log" ] && tail -15 "$T/log" >&2; exit 1; }

mkdir -p "$T"/{app,uploads,store,state,bin} && mkdir -m 700 "$T/owner"
echo x > "$T/app/.env"
export GNUPGHOME="$T/owner"
gpg --batch --quiet --passphrase '' --quick-gen-key backup-test default default never 2>/dev/null
gpg --batch --armor --export backup-test > "$T/public.asc"
cat > "$T/conf" <<C
BACKUP_URL=http://127.0.0.1:$PORT/nightly
BACKUP_SAS=sig=add
BACKUP_PREFIX=prod
BACKUP_PUBKEY=$T/public.asc
C
cat > "$T/bin/az" <<'A'
#!/usr/bin/env python3
import fnmatch, os, shutil, sys, time
a = sys.argv[1:]
opt = lambda n: a[a.index(n) + 1]
root = os.environ["STORE"]
names = sorted(os.path.relpath(os.path.join(d, f), root) for d, _, fs in os.walk(root) for f in fs)
if a[2] == "list":
    sent = lambda n: time.strftime("%Y-%m-%dT%H:%M:%S+00:00", time.gmtime(os.path.getmtime(os.path.join(root, n))))
    print("\n".join(f"{sent(n)}\t{n}" for n in names if n.startswith(opt("--prefix"))))
else:
    for n in names:
        if fnmatch.fnmatch(n, opt("--pattern")):
            to = os.path.join(opt("--destination"), n)
            os.makedirs(os.path.dirname(to), exist_ok=True)
            shutil.copy(os.path.join(root, n), to)
A
chmod +x "$T/bin/az"
python3 "$HERE/fake-blob-store.py" "$STORE" "$PORT" & STORE_PID=$!
server() { # server <image>, with its files where a snapshot can take them
  docker run -d --name "$DB" -e PGDATA=/pg -e POSTGRES_PASSWORD=x -e POSTGRES_USER=mycargolens "$1" >/dev/null; ready
}
ready() { for _ in $(seq 60); do docker exec "$DB" psql -h 127.0.0.1 -U mycargolens -c 'select 1' >/dev/null 2>&1 && return; sleep 0.5; done; }
limit() { sql "alter system set max_slot_wal_keep_size = '192MB'"; sql 'select pg_reload_conf()' >/dev/null; sleep 1; }
server postgres:16-alpine
sql() { docker exec "$DB" psql -XAtq -v ON_ERROR_STOP=1 -U mycargolens -c "$1"; }
sql "create table filings (id int primary key, body text); insert into filings select g, md5(g::text) from generate_series(1, 5000) g"

backup() { env -u GNUPGHOME BACKUP_CONF="$T/conf" APP_DIR="$T/app" BACKUP_SETTINGS=.env UPLOADS_DIR="$T/uploads" STATE_DIR="$T/state" BACKUP_DB_CONTAINER="$DB" bash "$HERE/../backup-offsite.sh" "$@" >> "$T/log" 2>&1; }
check() { BACKUP_PREFIXES=' ' CHANGES_PREFIXES=prod BACKUP_URL="http://127.0.0.1:$PORT/nightly" BACKUP_LIST_SAS=sig=list bash "$HERE/../check-offsite-backup.sh" >> "$T/log" 2>&1; }
restore() { rm -f "$T/$1"; PATH="$T/bin:$PATH" ACCOUNT=x PLATFORM="linux/$(docker version --format "{{.Server.Arch}}")" IMAGE=postgres:16-alpine bash "$HERE/../restore-database.sh" prod "$T/$1" >> "$T/log" 2>&1; }
code() { local c=0; "$@" || c=$?; echo "$c"; }
files() { find "$STORE/prod$1" -name "*$2" 2>/dev/null | wc -l | tr -d ' '; }
slot() { sql "select coalesce(wal_status, 'lost') from pg_replication_slots"; }

sum="select count(*), md5(string_agg(id || body, ',' order by id)) from filings"
utc() { sql "select to_char(now() at time zone 'utc', 'YYYY-MM-DD HH24:MI:SS+00')"; }
open_in() { sql "create database $1"; gpg --batch --quiet --decrypt "$T/$2" | docker exec -i "$DB" pg_restore -U mycargolens --exit-on-error -d "$1"; }
in_db() { docker exec "$DB" psql -XAtq -U mycargolens -d "$1" -c "$2"; }
newest() { find "$STORE/prod-changes" -name '0*.gpg' | LC_ALL=C sort | tail -1; }

if backup changes; then fail 'starts without a limit on the disk'; fi; [ -z "$(slot)" ] || fail 'keeps nothing then'; ok 'does not start without a limit on what the server keeps'
limit
if check; then fail 'reports that no changes arrive'; fi; ok 'reports that no changes arrive'
backup changes || fail 'starts'; [ "$(files -changes base.tar.gz.gpg)" = 1 ] || fail 'a copy of the database starts it'; ok 'starts, with a copy of the database to go on top of'
check || fail 'finds fresh changes'; ok 'finds fresh changes'
n="$(files -changes .gpg)"; backup changes; [ "$(files -changes .gpg)" = $((n + 1)) ] || fail 'one file also when nothing changed'; ok 'sends a file also when nothing changed'
if grep -rqa "$(printf 5000 | openssl md5 -r | cut -c1-32)" "$STORE"; then fail 'nothing is readable in the store'; fi; ok 'nothing is readable in the store'

# Storage away: nothing is skipped, and few files wait
sql "insert into filings values (10001, 'while the storage was away')"
kill "$STORE_PID"; wait "$STORE_PID" 2>/dev/null || true
for _ in 1 2 3 4 5 6 7 8; do if backup changes; then fail 'fails without storage'; fi; done
waiting="$(sql "select (pg_current_wal_lsn() - restart_lsn) / 16777216 from pg_replication_slots" | cut -d. -f1)"
[ "$waiting" -le 6 ] || fail "too many files wait: $waiting"; ok 'keeps the changes when the storage is away, in few files'
python3 "$HERE/fake-blob-store.py" "$STORE" "$PORT" & STORE_PID=$!
sleep 1; backup changes || fail 'goes on'
sql "delete from filings where id = 77"; backup changes || fail 'sends'
sleep 1; UNTIL_OK="$(utc)"; sleep 2
sql "delete from filings where id > 100"
touch -t 202001010000 "$T/state/series"; backup changes || fail 'a new series'; [ "$(files -changes base.tar.gz.gpg)" = 2 ] || fail 'every day'; ok 'starts a new series every day'
# Interrupted while starting a series: the one before it still has everything
touch -t 202001010000 "$T/state/series"; touch "$STORE/refuse-ready"; if backup changes; then fail 'fails when a series is not finished'; fi
sql "insert into filings values (10004, 'after the interruption')"; if backup changes; then fail 'goes on failing'; fi; check || fail 'the one before is there'
killed="$STORE/prod-changes/$(date -u +%Y-%m-%d)/235959Z-killed"; mkdir "$killed"; cp "$(find "$STORE/prod-changes" -name 'base*' | tail -1)" "$killed/" # stopped right after its copy
restore unfinished.gpg || fail 'restores from the series before'; rm -r "$killed"; rm "$STORE/refuse-ready"
sql "insert into filings values (10002, 'the last one sent')"; backup changes || fail 'sends'; sleep 1; LATE="$(utc)"
want="$(sql "$sum")"
sleep 1; backup changes || fail 'sends nothing new'
sql "insert into filings values (10003, 'never sent')"

# The server is gone. The new one cannot send its copy at first
docker rm -f -v "$DB" >/dev/null; server postgres:16-alpine; limit
restore all.gpg || fail 'restores'; open_in back all.gpg
[ "$(in_db back "$sum")" = "$want" ] || fail 'everything sent is back, and only that'; ok 'everything sent is back, to the last change'
UNTIL="$UNTIL_OK" restore until.gpg || fail 'restores until a moment'; open_in earlier until.gpg
[ "$(in_db earlier "select count(*), count(*) filter (where id = 77), count(*) filter (where id = 10001) from filings")" = '5000|0|1' ] || fail 'as it was at that moment'; ok 'or as it was at any moment, also in an earlier series'
UNTIL="$LATE" restore late.gpg || fail 'until a moment after the last change'; ok 'also at a moment after the last change'
[ "$(UNTIL='2099-01-01 00:00:00+00' code restore future.gpg)" = 3 ] || fail 'says that it does not reach UNTIL'; ok 'says when what was sent does not reach that moment'
if [ "$(grep -c LOOK "$T/log")" != 1 ]; then fail 'no false alarm'; fi

# Files that are empty, broken or missing
last="$(newest)"; mv "$last" "$T/gone"
head -c 16777216 /dev/zero | gzip | gpg --batch --quiet --trust-model always -e -r backup-test > "$last"; [ "$(code restore empty.gpg)" = 3 ] || fail 'notices a last file with nothing in it'
echo broken > "$last"; [ "$(code restore broken.gpg)" = 3 ] || fail 'notices a broken file'
UNTIL="$UNTIL_OK" restore before.gpg || fail 'a broken file later is no obstacle'
mv "$T/gone" "$last"; before="$(find "$(dirname "$last")" -name '0*.gpg' | LC_ALL=C sort | tail -2 | head -1)"; mv "$before" "$T/gone"
[ "$(code restore part.gpg)" = 3 ] || fail 'notices a missing file'; [ -s "$T/part.gpg" ] || fail 'still gives what is before it'; mv "$T/gone" "$before"; restore whole.gpg || fail 'is whole again'
ok 'says when a file is empty, broken or missing, and gives what is before it'

touch "$STORE/refuse-base"
if backup changes; then fail 'fails without its copy'; fi; if backup changes; then fail 'and goes on failing'; fi
find "$STORE/prod-changes" -type f -exec touch -t 202001010000 {} +; if check; then fail 'the check notices too'; fi
rm "$STORE/refuse-base"; backup changes || fail 'starts on the new server'; check || fail 'and the check is content'; ok 'a new server fails until its copy arrived, then goes on'

# A snapshot of the server is put back: what came after it did not happen
sql "create table filings (id int primary key, body text); insert into filings values (1, 'x')"; backup changes
snapshot_test() {
docker stop "$DB" >/dev/null; docker commit "$DB" "$DB-snapshot" >/dev/null; cp -R "$T/state" "$T/state-snapshot"; docker start "$DB" >/dev/null; ready
for i in 100 101 102 103; do sql "insert into filings values ($i, 'abandoned')"; backup changes || fail 'sends'; done
[ "$1" = whole ] || { touch -t 202001010000 "$T/state/series"; sleep 1; backup changes || fail 'a new series'; }
docker rm -f -v "$DB" >/dev/null; if [ "$1" = whole ]; then rm -rf "$T/state"; mv "$T/state-snapshot" "$T/state"; fi; rm -rf "$T/state-snapshot"; server "$DB-snapshot"; sleep 1
sql "insert into filings values (2, 'y')"; backup changes || fail 'goes on after a snapshot was put back'; sql "insert into filings values (3, 'z')"; backup changes || fail 'and after that'
want="$(sql "$sum")"; restore "$1.gpg" || fail 'restores'; open_in "snap_$1" "$1.gpg"
[ "$(in_db "snap_$1" "$sum")" = "$want" ] || fail 'only what happened after the snapshot'
sql "delete from filings where id > 1"; backup changes; docker rmi -f "$DB-snapshot" >/dev/null
}
snapshot_test whole; snapshot_test database; ok 'a server, or only its database, put back to an earlier state starts a new series'

docker rm -f -v "$DB" >/dev/null; server postgres:16-alpine; limit; backup changes || fail 'starts'
sql "create table big as select g, repeat(md5(g::text), 30) from generate_series(1, 250000) g"; sql checkpoint; sql "select pg_switch_wal()" >/dev/null; sql checkpoint
[ "$(slot)" = lost ] || fail "should have fallen behind: $(slot)"
n="$(files -changes base.tar.gz.gpg)"; sleep 1; backup changes || fail 'starts again'; [ "$(files -changes base.tar.gz.gpg)" = $((n + 1)) ] || fail 'with a new series'; [ "$(slot)" = reserved ] || fail 'and goes on'; ok 'starts a new series after falling too far behind'
if grep -q 'sig=' "$T/log"; then fail 'no token in the log'; fi
[ -z "$(ls -d /tmp/mclr.* "$T"/state/run-* 2>/dev/null)" ] || fail 'leaves nothing behind'; ok 'leaves nothing behind'
echo 'all passed'
