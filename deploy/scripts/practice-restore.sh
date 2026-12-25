#!/usr/bin/env bash
# Practice a restore of the off-site backup on your own computer, and time it.
# Run in Terminal, by the owner of the storage account, after `az login`:
#
#   ACCOUNT=<storage account> KEY=<backup-private.asc> bash deploy/scripts/practice-restore.sh
#
# Without KEY it uses the key gpg has already. With it, the file itself is tried.
#
# Nothing here can reach CBP, Stripe or anyone's mailbox: the containers have no
# internet, and that is tested first. Production is not touched. The opened
# backup is only ever in memory, and is gone when this ends, also when it fails.
#
# Build the app first, from the repository's root: docker build -t mcl-practice-app .
set -euo pipefail
umask 077
: "${ACCOUNT:?}"
PREFIX="${PREFIX:-prod}"
OUT="${OUT:-$HOME/.mycargolens-backup}"
RUN="mcl-practice-$$"
WORK="$(mktemp -d /tmp/mclp.XXXXXX)" # short: gpg's socket path has a limit
mkdir "$WORK/share"; chmod 777 "$WORK/share" # made-up filings only; the containers have other users
mkdir -p "$OUT"
RESULT="$OUT/practice-$(date -u +%Y-%m-%d-%H%M%S).txt"
GPG_TTY="$(tty || true)"; export GPG_TTY

cleanup() {
  docker rm -f "$RUN-db" "$RUN-app" >/dev/null 2>&1 || true
  docker network rm "$RUN" >/dev/null 2>&1 || true
  if [ -n "${KEY:-}" ]; then gpgconf --homedir "$WORK/gnupg" --kill all 2>/dev/null || true; fi
  rm -rf "$WORK"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
trap 'say "STOPPED at line $LINENO. The opened backup is deleted."' ERR

say() { echo "$*" | tee -a "$RESULT"; }
T0=$SECONDS; LAST=$SECONDS
took() { say "$(printf '%4ss  %s' $((SECONDS - LAST)) "$1")"; LAST=$SECONDS; }
fail() { say "FAILED: $1"; exit 1; }
DB_URL="postgresql://mycargolens:practice@$RUN-db:5432"
sql() { docker exec -i "$RUN-db" psql -v ON_ERROR_STOP=1 -At -U mycargolens "$@"; }
SECRET="$(openssl rand -hex 32)"
# Practice settings; the real ones in the backup are checked, never used.
app() { # app <extra docker arguments...> -- <command...>
  local extra=()
  while [ "$1" != -- ]; do extra+=("$1"); shift; done; shift
  docker run --network "$RUN" -e NODE_ENV=production -e DATABASE_URL="$DB_URL/mycargolens" -e ABI_TRANSPORT=mock \
    -e JWT_ACCESS_SECRET="$SECRET" -e JWT_REFRESH_SECRET="$SECRET" -e CHAT_SESSION_SECRET="$SECRET" -e MFA_ENC_KEY="$SECRET" \
    -e CORS_ORIGIN=http://localhost -e CC_API_TOKEN=practice -e EMAIL_USER=practice -e EMAIL_PASS=practice \
    -e OFFSITE_COPY_TOKEN= "${extra[@]}" "$@"
}
tools() { # tools <database> <step>
  docker run --rm --network "$RUN" -v "$WORK/share:/practice" -e NODE_ENV=test -e DATABASE_URL="$DB_URL/$1" -e ABI_TRANSPORT=mock \
    -e JWT_ACCESS_SECRET="$SECRET" -e JWT_REFRESH_SECRET="$SECRET" -e CBP_SENDER_SITE=1303 -e CBP_SENDER_ID=S7P -e CBP_SENDER_PASSWORD=TEST \
    --entrypoint "" mcl-practice-app node dist/__dbtests__/practiceRestore.js "$2"
}
count_rows() {
  sql -d mycargolens <<'Q'
select format('select %L, count(*) from %I.%I', table_schema||'.'||table_name, table_schema, table_name) from information_schema.tables where table_type='BASE TABLE' and table_schema not in ('pg_catalog','information_schema') order by 1 \gexec
Q
}
fingerprints() { # one checksum per row, to see which rows changed
  sql -d mycargolens <<'Q' | LC_ALL=C sort
select format('select %L, md5(t::text) from %I.%I t', table_name, table_schema, table_name) from information_schema.tables where table_type='BASE TABLE' and table_schema not in ('pg_catalog','information_schema') order by 1 \gexec
Q
}

docker image inspect mcl-practice-app >/dev/null 2>&1 || fail 'build the app first, see the top of this script'
say "Practice restore of $PREFIX, started $(date -u +%FT%TZ)"

# 1. The latest complete backup
complete="$(az storage blob list --account-name "$ACCOUNT" --container-name "${CONTAINER:-nightly}" --prefix "$PREFIX/" \
  --query "[?ends_with(name, '-complete')].name" --output tsv --only-show-errors | LC_ALL=C sort | tail -1)"
[ -n "$complete" ] || fail "no complete backup for $PREFIX"
base="${complete%complete}"
get() { az storage blob download --account-name "$ACCOUNT" --container-name "${CONTAINER:-nightly}" --name "$1" --file "$2" --only-show-errors --no-progress --output none; }
get "$complete" "$WORK/complete"
while read -r name size sha; do
  get "$base$name" "$WORK/$name"
  [ "$(wc -c < "$WORK/$name" | tr -d ' ')" = "$size" ] && [ "$(openssl dgst -sha256 -r "$WORK/$name" | cut -d' ' -f1)" = "$sha" ] || fail "$name is not as it was sent"
done < "$WORK/complete"
took "downloaded and compared $base*"

# 2. The key, and the settings: only their names are looked at
if [ -n "${KEY:-}" ]; then
  mkdir -m 700 "$WORK/gnupg"; export GNUPGHOME="$WORK/gnupg"
  gpg --batch --quiet --import "$KEY" 2>/dev/null || fail "the key file cannot be read"
fi
echo "Your passphrase is asked for now."
files="$(gpg --quiet --decrypt "$WORK/settings.tar.gpg" | tar -tf -)" || fail "the backup could not be opened"
for f in .env docker-compose.yml mqipt/; do grep -qx "$f" <<< "$files" || fail "$f is missing from the settings"; done
grep -q '\.kdb$' <<< "$files" || fail "the CBP keystore is missing from the settings"
took "opened the settings (with typing the passphrase): .env, compose file and CBP keystore are there"

# 3. A closed network, and the database in memory
docker network create --internal "$RUN" >/dev/null
if docker run --rm --network "$RUN" postgres:16-alpine sh -c 'nc -z -w 4 1.1.1.1 443 || wget -q -T 4 -O /dev/null https://example.com' >/dev/null 2>&1; then
  fail "the practice containers can reach the internet"
fi
say "       the practice containers cannot reach the internet"
docker run -d --network "$RUN" --tmpfs /var/lib/postgresql/data --name "$RUN-db" -e POSTGRES_PASSWORD=practice -e POSTGRES_USER=mycargolens postgres:16-alpine >/dev/null
for _ in $(seq 60); do sql -h 127.0.0.1 -c 'select 1' >/dev/null 2>&1 && break; sleep 0.5; done
gpg --quiet --decrypt "$WORK/database.dump.gpg" | docker exec -i "$RUN-db" pg_restore -U mycargolens --exit-on-error -d mycargolens
count_rows > "$WORK/counts"
took "restored the database: $(wc -l < "$WORK/counts" | tr -d ' ') tables, $(awk -F'|' '{s+=$2} END {print s}' "$WORK/counts") rows"
for t in organizations users filings abi_documents cbp_inbound_messages; do say "       $t: $(awk -F'|' -v t="public.$t" '$1==t {print $2}' "$WORK/counts")"; done

# 4. Documents
documents="$(sql -d mycargolens -c 'select count(*) from filing_documents')"
say "       documents in the database: $documents. This night brought $(grep -c uploads "$WORK/complete" || true) file(s) with documents"

# 5. Up to the newest version
app --rm --entrypoint "" -- mcl-practice-app npx prisma migrate deploy --schema=./prisma/schema.prisma > "$WORK/migrate" 2>&1 || { tail -20 "$WORK/migrate"; fail "the database could not be brought to the newest version"; }
took "brought the database to the newest version ($(grep -c '└─ migration.sql' "$WORK/migrate" || true) steps)"
fingerprints > "$WORK/before"

# 6. A second copy plays the lost server: it files and assigns numbers after the backup
tools mycargolens prepare > "$WORK/log" 2>&1 || { tail -20 "$WORK/log"; fail "preparing the made-up filings"; }
sql -d postgres -c 'CREATE DATABASE live TEMPLATE mycargolens' >/dev/null
tools live work > "$WORK/log" 2>&1 || { tail -20 "$WORK/log"; fail "making up filings sent after the backup"; }
sql -d postgres -c 'DROP DATABASE live WITH (FORCE)' >/dev/null
took "(practice only) made up $(wc -l < "$WORK/share/copies.jsonl" | tr -d ' ') copies of messages and numbers from after the backup"

# 7. Catch up
settle() { app --rm -i --entrypoint "" -- mcl-practice-app node dist/scripts/settleRestore.js "$@" < "$WORK/share/copies.jsonl"; }
settle > "$WORK/report" 2>&1 || { cat "$WORK/report"; fail "the catch-up report"; }
settle --apply > "$WORK/applied" 2>&1 || { cat "$WORK/applied"; fail "the catch-up"; }
took "caught up. What it printed:"
sed 's/^/         /' "$WORK/applied" | tee -a "$RESULT"
fingerprints > "$WORK/after"
changed="$(LC_ALL=C comm -23 "$WORK/before" "$WORK/after" | cut -d'|' -f1 | grep -vx offsite_copy_state | sort | uniq -c || true)"
if [ -z "$changed" ]; then say "OK     no real record was changed or removed by the catch-up"; else say "LOOK   real records that changed, by table:"; say "$changed"; fi

# 8. The app itself
app -d --name "$RUN-app" -- mcl-practice-app >/dev/null
for _ in $(seq 120); do docker exec "$RUN-app" wget -q -T 2 -O /dev/null http://localhost:3001/api/health 2>/dev/null && up=1 && break; sleep 0.5; done
[ "${up:-}" = 1 ] || { docker logs --tail 30 "$RUN-app"; fail "the app does not start"; }
docker exec "$RUN-app" wget -q -O - http://localhost:3001/ | grep -qi '<div id="root"' || fail "the app does not show its first page"
took "started the app on the restored database: it is healthy and shows its first page"
docker rm -f "$RUN-app" >/dev/null

tools mycargolens check > "$WORK/log" 2>&1 || bad=1
grep -E '^(OK|FAILED)' "$WORK/log" | tee -a "$RESULT" || { tail -20 "$WORK/log"; bad=1; }
[ -z "${bad:-}" ] || fail "not everything came back as it should"
say "SUCCESS in $((SECONDS - T0)) seconds. The opened backup is deleted. Kept: $RESULT"
