#!/usr/bin/env bash
# docker-entrypoint.sh against a real Postgres, started here and thrown away:
#   bash deploy/scripts/__tests__/entrypoint.test.sh
# Needs docker and server/node_modules.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
DB="entrypoint-test-$$"
WORK="$(mktemp -d)"
trap 'docker rm -f "$DB" > /dev/null 2>&1; rm -rf "$WORK"' EXIT
ok() { echo "ok   $1"; }
fail() { echo "FAIL $1"; cat "$WORK/log" 2> /dev/null; exit 1; }

docker run -d --rm --name "$DB" -e POSTGRES_PASSWORD=test -p 127.0.0.1::5432 postgres:16-alpine > /dev/null
until docker exec "$DB" pg_isready -q -h 127.0.0.1 -U postgres; do sleep 0.3; done
PORT="$(docker port "$DB" 5432 | head -1 | sed 's/.*://')"
sql() { docker exec "$DB" psql -XAtq -h 127.0.0.1 -U postgres -c "$1"; }
export DATABASE_URL="postgresql://postgres:test@127.0.0.1:$PORT/postgres?connection_limit=5" CHECKPOINT_DISABLE=1

# Two versions of an app: the new one changes a table.
version() {
  mkdir -p "$WORK/$1/prisma/migrations/a_first" "$WORK/$1/dist"
  ln -s "$ROOT/server/node_modules" "$WORK/$1/node_modules"
  printf 'datasource db {\n  provider = "postgresql"\n  url = env("DATABASE_URL")\n}\n' > "$WORK/$1/prisma/schema.prisma"
  echo 'provider = "postgresql"' > "$WORK/$1/prisma/migrations/migration_lock.toml"
  echo 'CREATE TABLE filings (id INT);' > "$WORK/$1/prisma/migrations/a_first/migration.sql"
  echo "console.log('$1 started')" > "$WORK/$1/dist/index.js"
}
version old; version new
mkdir "$WORK/new/prisma/migrations/b_second"
# The index comes first: it must be gone again when the column has to wait.
echo 'CREATE INDEX i ON filings (id); ALTER TABLE filings ADD COLUMN version INT;' > "$WORK/new/prisma/migrations/b_second/migration.sql"
start() { (cd "$WORK/$1" && exec sh "$ROOT/docker-entrypoint.sh") > "$WORK/log" 2>&1; }
hold() { sql "BEGIN; LOCK TABLE filings IN ACCESS SHARE MODE; SELECT pg_sleep($1); COMMIT" > /dev/null & sleep 1; }
free() { sql "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE query LIKE '%pg_sleep%' AND pid <> pg_backend_pid()" > /dev/null; wait 2> /dev/null || true; }

start old && grep -q 'old started' "$WORK/log" || fail 'migrates and starts'
ok 'migrates and starts'

hold 60
if MIGRATE_FOR_SECONDS=1 start new; then fail 'gives up while the table stays locked'; fi
grep -q 'new started' "$WORK/log" && fail 'does not start without its migrations'
ok 'gives up while the table stays locked'
start old && grep -q 'old started' "$WORK/log" || fail 'the previous version starts after that'
ok 'the previous version starts after that'

(cd "$WORK/new" && exec sh "$ROOT/docker-entrypoint.sh") > "$WORK/log" 2>&1 & APP=$!
sleep 3; kill -TERM "$APP"; if wait "$APP"; then fail 'stops when told to, in the middle of a wait'; fi
start old && grep -q 'old started' "$WORK/log" || fail 'stops when told to, and the previous version starts'
ok 'stops when told to, and the previous version starts'
free

hold 8
start new && grep -q 'could not get a lock' "$WORK/log" && grep -q 'new started' "$WORK/log" || fail 'tries again, and starts once the table is free'
[ "$(sql "SELECT count(*) FROM information_schema.columns WHERE table_name = 'filings'")" = 2 ] || fail 'has changed the table'
ok 'tries again, and starts once the table is free'
free
start old && grep -q 'old started' "$WORK/log" || fail 'the previous version starts on the changed database'
ok 'the previous version starts on the changed database'

mkdir "$WORK/new/prisma/migrations/c_wrong"; echo 'ALTER TABLE nothing ADD COLUMN x INT;' > "$WORK/new/prisma/migrations/c_wrong/migration.sql"
if start new; then fail 'stops at a migration that is wrong'; fi
[ "$(grep -c 'Applying migration' "$WORK/log")" = 1 ] || fail 'does not try a wrong migration again'
ok 'stops at a migration that is wrong'
echo 'all passed'
