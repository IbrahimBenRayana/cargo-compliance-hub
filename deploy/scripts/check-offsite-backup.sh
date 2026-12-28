#!/usr/bin/env bash
# Is there a complete off-site backup from the last MAX_HOURS (26)? Runs
# anywhere but on the server it checks, with a token that can only list names.
# Exits 1 when there is none, or when it cannot tell. CHANGES_PREFIXES names the
# servers that also send their changes every 2 minutes: the last ones must be
# from the last MAX_MINUTES (15).
set -euo pipefail
: "${BACKUP_URL:?}" "${BACKUP_LIST_SAS:?}"
MAX_HOURS="${MAX_HOURS:-26}"
status=0
ago() { date -u -d "@$1" "+$2" 2>/dev/null || date -u -r "$1" "+$2"; } # GNU, BSD
list() { # list <start of the names>
  printf 'url = "%s?restype=container&comp=list&prefix=%s&%s"\n' "$BACKUP_URL" "$1" "$BACKUP_LIST_SAS" \
    | curl --silent --show-error --fail --retry 3 --max-time 60 -H 'x-ms-version: 2023-11-03' --config -
}

for prefix in ${BACKUP_PREFIXES:-prod}; do
  now="$(date -u +%s)"
  oldest="$(ago $((now - MAX_HOURS * 3600)) '%Y-%m-%d/%H%M%SZ')"
  latest=""
  for back in 0 1 2; do
    day="$(ago $((now - back * 86400)) %Y-%m-%d)"
    names="$(list "$prefix/$day/")" || { echo "::error::$prefix: could not list the backups"; status=1; continue 2; }
    latest="$(printf '%s' "$names" | grep -o "<Name>$prefix/[^<]*-complete</Name>" | sed "s|<Name>$prefix/||; s|-complete</Name>||" | LC_ALL=C sort | tail -1 || true)"
    [ -n "$latest" ] && break
  done
  if [ -z "$latest" ] || [[ "$latest" < "$oldest" ]]; then
    echo "::error::$prefix: no complete off-site backup in the last $MAX_HOURS hours (latest: ${latest:-none in 3 days})"
    status=1
  else
    echo "$prefix: OK, latest complete backup $latest"
  fi
done

for prefix in ${CHANGES_PREFIXES:-}; do
  blobs=""
  for back in 0 1; do # a new series starts every day
    blobs+="$(list "$prefix-changes/$(ago $(($(date -u +%s) - back * 86400)) %Y-%m-%d)/")" || { echo "::error::$prefix: could not list the changes"; status=1; continue 2; }
  done
  # By the storage's clock, and only in a series that counts, see backup-offsite.sh.
  printf '%s' "$blobs" | python3 -c '
import re, sys, time
from email.utils import parsedate_to_datetime
prefix, minutes = sys.argv[1], int(sys.argv[2])
files = re.findall(r"<Name>([^<]+)</Name>.*?<Last-Modified>([^<]+)<", sys.stdin.read(), re.S)
usable = {n.rsplit("/", 1)[0] for n, _ in files if n.endswith("/ready")}
ages = [(time.time() - parsedate_to_datetime(t).timestamp()) / 60 for n, t in files if n.rsplit("/", 1)[0] in usable]
if ages and min(ages) <= minutes:
    print(f"{prefix}: OK, latest changes {min(ages):.0f} minutes ago")
else:
    print(f"::error::{prefix}: no usable changes of the database arrived in the last {minutes} minutes (latest: " + (f"{min(ages):.0f} minutes ago)" if ages else "none in a series from today or yesterday)"))
    sys.exit(1)' "$prefix" "${MAX_MINUTES:-15}" || status=1
done
exit $status
