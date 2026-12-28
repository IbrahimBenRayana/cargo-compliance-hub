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
import fnmatch, os, shutil, sys
a = sys.argv[1:]
opt = lambda n: a[a.index(n) + 1]
root = os.environ["STORE"]
names = sorted(os.path.relpath(os.path.join(d, f), root) for d, _, fs in os.walk(root) for f in fs)
if a[2] == "list":
    print("\n".join(n for n in names if n.startswith(opt("--prefix")) and n.endswith(("-complete", "-base.tar.gz.gpg"))))
elif a[2] == "download":
    shutil.copy(os.path.join(root, opt("--name")), opt("--file"))
else:
    for n in names:
        if fnmatch.fnmatch(n, opt("--pattern")):
            to = os.path.join(opt("--destination"), n)
            os.makedirs(os.path.dirname(to), exist_ok=True)
            shutil.copy(os.path.join(root, n), to)
A
chmod +x "$T/bin/az"
python3 "$HERE/fake-blob-store.py" "$STORE" "$PORT" & STORE_PID=$!
docker run -d --name "$DB" -e POSTGRES_PASSWORD=x -e POSTGRES_USER=mycargolens postgres:16-alpine >/dev/null
for _ in $(seq 60); do docker exec "$DB" psql -h 127.0.0.1 -U mycargolens -c 'select 1' >/dev/null 2>&1 && break; sleep 0.5; done
sql() { docker exec "$DB" psql -XAtq -v ON_ERROR_STOP=1 -U mycargolens -c "$1"; }
sql "create table filings (id int primary key, body text); insert into filings select g, md5(g::text) from generate_series(1, 5000) g"

backup() { env -u GNUPGHOME BACKUP_CONF="$T/conf" APP_DIR="$T/app" BACKUP_SETTINGS=.env UPLOADS_DIR="$T/uploads" STATE_DIR="$T/state" BACKUP_DB_CONTAINER="$DB" bash "$HERE/../backup-offsite.sh" "$@" >> "$T/log" 2>&1; }
check() { BACKUP_PREFIXES=' ' CHANGES_PREFIXES=prod BACKUP_URL="http://127.0.0.1:$PORT/nightly" BACKUP_LIST_SAS=sig=list bash "$HERE/../check-offsite-backup.sh" >> "$T/log" 2>&1; }
restore() { rm -f "$T/$1"; PATH="$T/bin:$PATH" ACCOUNT=x PLATFORM="linux/$(docker version --format "{{.Server.Arch}}")" IMAGE=postgres:16-alpine bash "$HERE/../restore-database.sh" prod "$T/$1" >> "$T/log" 2>&1; }
files() { find "$STORE/prod$1" -name "*$2" 2>/dev/null | wc -l | tr -d ' '; }
slot() { sql "select coalesce(wal_status, 'lost') from pg_replication_slots"; }

# The nightly copy as it was before, without changes
backup || fail 'a nightly copy without changes'; [ "$(files '' base.tar.gz.gpg)" = 0 ] || fail 'has no extra file'; ok 'the nightly copy is the same as long as changes are not sent'
if backup changes; then fail 'starts without a limit on the disk'; fi; [ -z "$(slot)" ] || fail 'keeps nothing then'; ok 'does not start without a limit on what the server keeps'
sql "alter system set max_slot_wal_keep_size = '64MB'"; sql 'select pg_reload_conf()' >/dev/null; sleep 1
if check; then fail 'reports that no changes arrive'; fi; ok 'reports that no changes arrive'
backup changes || fail 'starts'; [ "$(files '' base.tar.gz.gpg)" = 1 ] || fail 'a full copy follows the start'; ok 'starts, with a full copy to go on top of'
check || fail 'finds fresh changes'; ok 'finds fresh changes'
backup changes; n="$(files -changes .gpg)"; sleep 1; backup changes; [ "$(files -changes .gpg)" = $((n + 1)) ] || fail 'one file also when nothing changed'; [ "$(files '' base.tar.gz.gpg)" = 1 ] || fail 'one full copy'; ok 'sends a file also when nothing changed, and no second full copy'
if grep -rqa "$(printf 5000 | openssl md5 -r | cut -c1-32)" "$STORE"; then fail 'nothing is readable in the store'; fi; ok 'nothing is readable in the store'

# Storage away: nothing is skipped, and few files wait
sql "insert into filings values (10001, 'while the storage was away')"
kill "$STORE_PID"; wait "$STORE_PID" 2>/dev/null || true
for _ in 1 2 3 4 5 6 7 8; do if CURL_HOME="$T" backup changes; then fail 'fails without storage'; fi; done
waiting="$(sql "select (pg_current_wal_lsn() - restart_lsn) / 16777216 from pg_replication_slots" | cut -d. -f1)"
[ "$waiting" -le 6 ] || fail "too many files wait: $waiting"; ok 'keeps the changes when the storage is away, in few files'
python3 "$HERE/fake-blob-store.py" "$STORE" "$PORT" & STORE_PID=$!
sleep 1; backup changes || fail 'goes on'
sql "delete from filings where id = 77"; backup changes || fail 'sends'
sleep 1; UNTIL_OK="$(sql "select to_char(now() at time zone 'utc', 'YYYY-MM-DD HH24:MI:SS+00')")"; sleep 2
sql "delete from filings where id > 100"; sql "insert into filings values (10002, 'the last one sent')"; backup changes || fail 'sends'
sum="select count(*), md5(string_agg(id || body, ',' order by id)) from filings"
want="$(sql "$sum")"
sql "insert into filings values (10003, 'never sent')"

# The server is gone
docker rm -f -v "$DB" >/dev/null
docker run -d --name "$DB" -e POSTGRES_PASSWORD=x -e POSTGRES_USER=mycargolens postgres:16-alpine >/dev/null
for _ in $(seq 60); do docker exec "$DB" psql -h 127.0.0.1 -U mycargolens -c 'select 1' >/dev/null 2>&1 && break; sleep 0.5; done
open_in() { sql "create database $1"; gpg --batch --quiet --decrypt "$T/$2" | docker exec -i "$DB" pg_restore -U mycargolens --exit-on-error -d "$1"; }
in_db() { docker exec "$DB" psql -XAtq -U mycargolens -d "$1" -c "$2"; }
restore all.gpg || fail 'restores'; open_in back all.gpg
[ "$(in_db back "$sum")" = "$want" ] || fail 'everything sent is back, and only that'; ok 'everything sent is back, to the last change'
UNTIL="$UNTIL_OK" restore until.gpg || fail 'restores until a moment'; open_in earlier until.gpg
[ "$(in_db earlier "select count(*), count(*) filter (where id = 77), count(*) filter (where id = 10001) from filings")" = '5000|0|1' ] || fail 'as it was at that moment'; ok 'or as it was at any moment, such as just before a mistake'
if grep -q LOOK "$T/log"; then fail 'no false alarm'; fi

# A file is missing in between
gone="$(find "$STORE/prod-changes" -name '*.gpg' | LC_ALL=C sort | tail -2 | head -1)"; mv "$gone" "$T/gone"
if restore part.gpg; then fail 'says that something is missing'; fi; grep -q LOOK "$T/log" || fail 'says what'; open_in part part.gpg
[ "$(in_db part 'select count(*) from filings')" -gt 4999 ] || fail 'still brings back what is before it'; ok 'says when a file is missing, and brings back what came before it'
echo broken > "$gone"; if restore broken.gpg; then fail 'stops at a file it cannot open'; fi; [ ! -e "$T/broken.gpg" ] || fail 'writes nothing then'; ok 'stops at a file it cannot open'
[ -z "$(ls -d /tmp/mclr.* 2>/dev/null)" ] || fail 'leaves nothing behind'; ok 'leaves nothing behind'

# The new server starts by itself; so does one that fell too far behind
sql "alter system set max_slot_wal_keep_size = '64MB'"; sql 'select pg_reload_conf()' >/dev/null; sleep 1.1
backup changes || fail 'starts on the new server'; n="$(files '' base.tar.gz.gpg)"
sql "create table big as select g, repeat(md5(g::text), 30) from generate_series(1, 250000) g"; sql checkpoint; sql "select pg_switch_wal()" >/dev/null; sql checkpoint
[ "$(slot)" = lost ] || fail "should have fallen behind: $(slot)"
sleep 1; backup changes || fail 'starts again'; [ "$(files '' base.tar.gz.gpg)" = $((n + 1)) ] || fail 'with a full copy'; [ "$(slot)" = reserved ] || fail 'and goes on'; ok 'starts again with a full copy after falling too far behind'
echo 'all passed'
