#!/usr/bin/env bash
# Backs up a throwaway database and restores it with the private key.
# Needs docker (postgres:16-alpine), gpg, curl and python3. Touches nothing else.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d /tmp/offsite.XXXXXX)" # short: gpg's socket path has a limit
DB="offsite-test-$$"
PORT="${PORT:-18977}"
STORE_PID=""
cleanup() {
  [ -n "$STORE_PID" ] && kill "$STORE_PID" 2>/dev/null
  docker rm -f "$DB" >/dev/null 2>&1
  GNUPGHOME="$T/owner" gpgconf --kill all 2>/dev/null
  rm -rf "$T"
}
trap cleanup EXIT
ok() { echo "ok   $1"; }
fail() { echo "FAIL $1" >&2; exit 1; }
count() { find "$T/store/prod" -name "*$1" 2>/dev/null | wc -l | tr -d ' '; }

mkdir -p "$T"/{app/mqipt,uploads,store,state,out} && mkdir -m 700 "$T/owner"
echo 'JWT_SECRET=top-secret-value' > "$T/app/.env"; echo 'services: {}' > "$T/app/docker-compose.yml"; echo key > "$T/app/mqipt/a.kdb"
echo 'invoice one' > "$T/uploads/1.pdf"; echo 'with space' > "$T/uploads/2 b.pdf"
export GNUPGHOME="$T/owner"
gpg --batch --quiet --passphrase '' --quick-gen-key backup-test default default never 2>/dev/null
gpg --batch --armor --export backup-test > "$T/public.asc"
cat > "$T/conf" <<C
BACKUP_URL=http://127.0.0.1:$PORT/nightly
BACKUP_SAS=sig=add
BACKUP_PREFIX=prod
BACKUP_PUBKEY=$T/public.asc
C
python3 "$HERE/fake-blob-store.py" "$T/store" "$PORT" & STORE_PID=$!
docker run -d --name "$DB" -e POSTGRES_PASSWORD=x -e POSTGRES_USER=mycargolens postgres:16-alpine >/dev/null
for _ in $(seq 60); do docker exec "$DB" psql -h 127.0.0.1 -U mycargolens -c 'select 1' >/dev/null 2>&1 && break; sleep 0.5; done
docker exec "$DB" psql -q -U mycargolens -c "create table filings as select g id, md5(g::text) body from generate_series(1, 5000) g"

backup() { env -u GNUPGHOME BACKUP_CONF="$T/conf" APP_DIR="$T/app" UPLOADS_DIR="$T/uploads" STATE_DIR="$T/state" BACKUP_DB_CONTAINER="$DB" bash "$HERE/../backup-offsite.sh" >> "$T/log" 2>&1; }
check() { BACKUP_URL="http://127.0.0.1:$PORT/nightly" BACKUP_LIST_SAS="${1:-sig=list}" bash "$HERE/../check-offsite-backup.sh" >> "$T/log" 2>&1; }

if check; then fail 'reports a missing backup'; fi; ok 'reports a missing backup'
backup || { cat "$T/log"; fail 'backup runs'; }
[ "$(count complete)" = 1 ] || fail 'marks a full run complete'; ok 'marks a full run complete'
check || fail 'finds a fresh backup'; ok 'finds a fresh backup'
if check sig=wrong; then fail 'fails when it cannot look'; fi; ok 'fails when it cannot look'
if grep -rqa 'top-secret-value\|invoice one' "$T/store"; then fail 'nothing is readable in the store'; fi; ok 'nothing is readable in the store'
if grep -q 'sig=' "$T/log"; then fail 'no token in the log'; fi; ok 'no token in the log'

open_file() { gpg --batch --quiet --decrypt "$(find "$T/store/prod" -name "*$1" | sort | tail -1)"; }
docker exec "$DB" createdb -U mycargolens restored
open_file database.dump.gpg | docker exec -i "$DB" pg_restore -U mycargolens --exit-on-error -d restored
sum="select count(*), md5(string_agg(id || body, ',' order by id)) from filings"
[ "$(docker exec "$DB" psql -At -U mycargolens -c "$sum")" = "$(docker exec "$DB" psql -At -U mycargolens -d restored -c "$sum")" ] || fail 'the database comes back the same'
ok 'the database comes back the same'
open_file settings.tar.gpg | tar -xf - -C "$T/out" && cmp "$T/app/.env" "$T/out/.env" && cmp "$T/app/mqipt/a.kdb" "$T/out/mqipt/a.kdb" || fail 'settings and keystore come back'
ok 'settings and keystore come back'
mkdir "$T/docs"; open_file uploads.tar.gpg | tar -xf - -C "$T/docs"; diff -r "$T/uploads" "$T/docs" || fail 'documents come back'; ok 'documents come back'

sleep 1; echo 'third' > "$T/uploads/3.pdf"; touch "$T/store/refuse"
if backup; then fail 'a refused file fails the run'; fi
[ "$(count complete)" = 1 ] || fail 'an unfinished run is never called complete'; ok 'an unfinished run fails and is never called complete'
rm "$T/store/refuse"; sleep 1; backup || fail 'the next run works'
[ "$(open_file uploads.tar.gpg | tar -tf -)" = ./3.pdf ] || fail 'only new documents are sent, also after a failed run'; ok 'only new documents are sent, also after a failed run'
sleep 1; mv "$T/app/mqipt" "$T/app/gone"; if backup; then fail 'a missing keystore fails the run'; fi; ok 'a missing keystore fails the run'
mv "$T/app/gone" "$T/app/mqipt"; docker stop -t 1 "$DB" >/dev/null; sleep 1
if backup; then fail 'a database that cannot be read fails the run'; fi; [ "$(count complete)" = 2 ] || fail 'and is not complete'; ok 'a database that cannot be read fails the run'
[ -z "$(ls -d "$T"/state/run.* 2>/dev/null)" ] || fail 'leaves no unencrypted files behind'; ok 'leaves nothing behind'
find "$T/store/prod" -name '*complete' | while read -r f; do mkdir -p "$T/store/prod/2020-01-01"; mv "$f" "$T/store/prod/2020-01-01/"; done
if check; then fail 'reports an old backup'; fi; ok 'reports an old backup'
echo 'all passed'
