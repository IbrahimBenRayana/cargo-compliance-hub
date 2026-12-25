#!/usr/bin/env bash
# Download the copies of CBP messages and entry numbers and decrypt them, one
# per line. Run by the owner of the Azure account, after `az login`, on the
# computer that has the private key. For a restore, see OFFSITE_BACKUP.md.
#
#   ACCOUNT=<storage account> bash read-offsite-copies.sh prod [FROM] > copies.jsonl
#
# FROM leaves out the copies before that number. Decrypting takes about a minute per thousand.
#
# The output is readable customer data: delete it when you are done.
set -euo pipefail
umask 077
: "${ACCOUNT:?}" "${1:?which server: prod or staging}"
FROM="$(printf %010d "${2:-0}")"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

az storage blob download-batch --account-name "$ACCOUNT" --source "${CONTAINER:-nightly}" --pattern "$1/log/*" \
  --destination "$WORK" --only-show-errors --output none
[ -d "$WORK/$1/log" ] || { echo "No copies for $1." >&2; exit 1; }

n=0
for file in "$WORK/$1/log/"*.gpg; do # numbered, so in order
  [[ "$(basename "$file")" < "$FROM" ]] && continue
  gpg --quiet --decrypt "$file" || { echo "Could not decrypt $(basename "$file"). Do not use this output." >&2; exit 1; }
  echo
  n=$((n + 1))
done
echo "$n copies." >&2
