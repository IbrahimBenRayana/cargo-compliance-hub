#!/usr/bin/env bash
# Create the Azure storage for the off-site backups. Run once, by the owner of
# the Azure account, after `az login`. It costs money (see OFFSITE_BACKUP.md).
#
#   ACCOUNT=<globally unique name> SUBSCRIPTION=<id> EXPIRY=2028-01-01T00:00Z bash create-backup-storage.sh
#
# The two tokens are written to ./backup-tokens (only you can read it), never shown.
# Deletion stays possible until lock-backup-storage in OFFSITE_BACKUP.md is run.
set -euo pipefail
umask 077
[ -e backup-tokens ] && { echo "./backup-tokens exists already" >&2; exit 1; }
: "${ACCOUNT:?}" "${SUBSCRIPTION:?}"
GROUP="${GROUP:-mycargolens-backup}"
LOCATION="${LOCATION:-eastus2}"     # data stays in the U.S., and so does its second copy (Central US)
CONTAINER="${CONTAINER:-nightly}"
KEEP_DAYS="${KEEP_DAYS:-35}"
EXPIRY="${EXPIRY:?the moment both tokens stop working, e.g. 2028-01-01T00:00Z}"
az() { command az "$@" --subscription "$SUBSCRIPTION" --only-show-errors; }

az group create --name "$GROUP" --location "$LOCATION" --output none
az storage account create --name "$ACCOUNT" --resource-group "$GROUP" --location "$LOCATION" \
  --kind StorageV2 --sku Standard_GRS --access-tier Cool \
  --https-only true --min-tls-version TLS1_2 --allow-blob-public-access false --output none
# Where Defender for Storage covers the whole subscription it bills each account (about $10 a month).
# DEFENDER=off leaves it out for this account only; the subscription setting is not touched.
if [ "${DEFENDER:-}" = off ]; then
  command az rest --method put --output none --only-show-errors \
    --url "https://management.azure.com/subscriptions/$SUBSCRIPTION/resourceGroups/$GROUP/providers/Microsoft.Storage/storageAccounts/$ACCOUNT/providers/Microsoft.Security/defenderForStorageSettings/current?api-version=2022-12-01-preview" \
    --body '{"properties": {"isEnabled": false, "overrideSubscriptionLevelSettings": true}}'
fi
KEY="$(az storage account keys list --account-name "$ACCOUNT" --resource-group "$GROUP" --query '[0].value' --output tsv)"
export AZURE_STORAGE_KEY="$KEY" # not as an argument: those are visible to other processes

az storage container create --account-name "$ACCOUNT" --name "$CONTAINER" --output none
# Nobody can change or delete a file before KEEP_DAYS, once this is locked.
az storage container immutability-policy create --account-name "$ACCOUNT" --resource-group "$GROUP" \
  --container-name "$CONTAINER" --period "$KEEP_DAYS" --output none
# Named policies: deleting one stops its token at once.
az storage container policy create --account-name "$ACCOUNT" --container-name "$CONTAINER" --name server-add --permissions c --expiry "$EXPIRY" --output none
az storage container policy create --account-name "$ACCOUNT" --container-name "$CONTAINER" --name watch-list --permissions l --expiry "$EXPIRY" --output none
sas() { az storage container generate-sas --account-name "$ACCOUNT" --name "$CONTAINER" --policy-name "$1" --https-only --output tsv; }
{
  echo "BACKUP_URL='https://$ACCOUNT.blob.core.windows.net/$CONTAINER'"
  echo "BACKUP_SAS='$(sas server-add)'"
  echo "BACKUP_LIST_SAS='$(sas watch-list)'"
} > backup-tokens
echo "Created. Tokens are in $(pwd)/backup-tokens."
