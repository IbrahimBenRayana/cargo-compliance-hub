# Off-site backup

Every night the server sends an encrypted copy of the database, new uploaded documents, the settings
(`.env`, `docker-compose.yml`) and the CBP keystore to storage in the U.S. that it can add to, and
nothing else.

**Status (Dec 25 2026): storage created, not locked. Both tokens' limits and one restore of test data were
proven on Azure. Installed on production, and its first backup was restored: every table had the same number
of rows (43 tables, under a minute). The daily check is not active yet.**

| | |
|---|---|
| Where | Azure Blob Storage, East US 2 (Virginia), second copy in Central US |
| Who can read it | Whoever has the private key. The server has only the public one |
| Who can delete it | Nobody for 35 days, once the storage is locked. Not even the account owner |
| Worst loss | One day. Copies of each CBP message as it is sent come in a later change |
| When a night is missed | `check-offsite-backup.sh` fails, from outside the server |

Old copies are not cleaned up automatically: Azure's lifecycle rules do not delete
from a locked container. Files older than 35 days can be deleted by hand; at the current size that is not
worth doing.

## Setup

1. **Make the key**, on your own computer and never on the server. Choose a strong passphrase.

   ```bash
   gpg --quick-gen-key mycargolens-backup default default never
   gpg --armor --export mycargolens-backup > backup-public.asc
   gpg --armor --export-secret-keys mycargolens-backup > backup-private.asc
   ```

   Keep `backup-private.asc` and its passphrase in the password manager and in one place offline.
   **Without them every backup is unreadable.** Then delete the file from the computer.
2. **Create the storage** with `deploy/scripts/create-backup-storage.sh` (see its header). In the Azure
   portal, also set a monthly budget alert. If Microsoft Defender for Storage covers the subscription, it
   bills about $10 a month per account; `DEFENDER=off` leaves it out for this account only.
3. **Install on the server**, as root: `backup-offsite.sh` in `/opt/mycargolens/scripts` (mode 0750), the
   public key in `/etc/mycargolens-backup.asc`, and `/etc/mycargolens-backup.conf` (mode 0600) with the
   first two lines of `backup-tokens` plus:

   ```bash
   BACKUP_PREFIX=prod
   BACKUP_PUBKEY=/etc/mycargolens-backup.asc
   ```

   Run it once by hand, then add it to root's crontab, after the local backup:

   ```
   30 3 * * * /opt/mycargolens/scripts/backup-offsite.sh >> /var/log/mycargolens-backup.log 2>&1
   ```
4. **Watch it from elsewhere**: `.github/workflows/offsite-backup-check.yml` runs `check-offsite-backup.sh`
   daily once it is on `main` and the repository has the secrets `BACKUP_URL` and `BACKUP_LIST_SAS`. Delete `backup-tokens` after this.
5. **Check that the server's token cannot overwrite, read, list or delete**, by trying each.
6. **Restore once** (below). Only then lock the storage. **Locking cannot be undone**; the period can only
   be made longer, and the storage account cannot be deleted while it holds files that are still protected.

   ```bash
   az storage container immutability-policy show --account-name ACCOUNT --container-name nightly --query etag
   az storage container immutability-policy lock --account-name ACCOUNT --container-name nightly --if-match ETAG
   ```

Put the day the tokens expire in a calendar. After it, backups stop and the check fails.

## Restore

On a clean machine that has the private key. Do not let a restored server send anything to CBP until
someone has compared it with ACE: what was sent after the backup is missing from it, and entry numbers
drawn since then would be used again.

1. Pick the latest `prod/<date>/<time>-complete` and download the files with the same time. It lists the
   size and SHA-256 of each.
2. Settings: `gpg --decrypt TIME-settings.tar.gpg | tar -xf - -C /opt/mycargolens`
3. Start only the database, then:
   `gpg --decrypt TIME-database.dump.gpg | docker exec -i mycargolens-db pg_restore -U mycargolens --exit-on-error -d mycargolens`
4. Documents: unpack **every** `*-uploads.tar.gpg`, oldest first, into the uploads volume. Each night holds
   only the documents that were new.
5. Compare the number of filings, entries and documents with what you expect, and open a document.

## Test

```bash
bash deploy/scripts/__tests__/offsite-backup.test.sh
```
