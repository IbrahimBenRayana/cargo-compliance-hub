#!/bin/sh
# ============================================================
# MyCargoLens — Docker entrypoint
# Runs Prisma migrations, then starts the server
#
# A migration that has to wait for a lock (a backup or a long query holds the
# table) gives up after 5 seconds and is tried again. Prisma writes a failed one
# down and then refuses to run at all, this version and the previous one alike:
# without the "resolve" below, going back to the previous version would not start
# either. Each migration is one transaction, so nothing of a failed one is left.
# ============================================================

set -e

SCHEMA=./prisma/schema.prisma
# The deploy waits 60 seconds for the server before it goes back.
GIVE_UP_AT=$(($(date +%s) + ${MIGRATE_FOR_SECONDS:-30}))
OUT=$(mktemp)

case "$DATABASE_URL" in *\?*) JOIN='&' ;; *) JOIN='?' ;; esac
migrate() {
  code=0
  DATABASE_URL="$DATABASE_URL${JOIN}options=-c%20lock_timeout%3D5s" ./node_modules/.bin/prisma migrate deploy --schema="$SCHEMA" > "$OUT" 2>&1 || code=$?
  cat "$OUT"
  return "$code"
}

# When told to stop, first end the migration that is running and clean up after it.
STOPPING=
trap 'STOPPING=1' TERM INT

echo "🔄 Running Prisma migrations..."
until migrate; do
  FAILED=$(sed -n 's/^Migration name: *//p' "$OUT" | head -1)
  # 55P03: a lock did not come free in time. 40P01: the database chose this one of two that waited for each other.
  # Anything else needs a person.
  if [ -z "$FAILED" ] || ! grep -qE '55P03|40P01' "$OUT"; then exit 1; fi
  echo "⏳ $FAILED could not get a lock. Nothing was changed by it."
  ./node_modules/.bin/prisma migrate resolve --rolled-back "$FAILED" --schema="$SCHEMA"
  if [ -n "$STOPPING" ] || [ "$(date +%s)" -ge "$GIVE_UP_AT" ]; then exit 1; fi
  sleep 1
done
rm -f "$OUT"
if [ -n "$STOPPING" ]; then exit 0; fi
trap - TERM INT

echo "🚀 Starting MyCargoLens server..."
exec node dist/index.js
