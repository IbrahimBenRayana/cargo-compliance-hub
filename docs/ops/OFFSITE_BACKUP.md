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
| Worst loss | One day of other work. CBP messages and entry numbers are copied one by one, see below |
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

Put the day the tokens expire in a calendar. After it, backups stop, the check fails, **and nothing can be
sent to CBP** (next section).

## Copies of CBP messages and entry numbers

Not live yet. `server/src/services/offsiteCopy.ts` saves an encrypted copy to the same storage, in
`<prefix>/log/<number>.gpg`: each message to CBP before it leaves, each message from CBP before it is
taken off its queue, and each entry number before anyone gets it. Filings sent through CustomsCity are not
copied, except for the entry numbers we assign.

When a copy cannot be saved, nothing is sent, no number is assigned, and messages from CBP stay on its
queue (we still show the first 25 waiting). Staff get an email, at most one an hour for each kind of problem.

Settings, in `/opt/mycargolens/.env`. **On production they must be there before the release that brings
this**, or nothing can be sent:

```bash
OFFSITE_COPY_URL=     # BACKUP_URL
OFFSITE_COPY_TOKEN=   # BACKUP_SAS, in single quotes
OFFSITE_COPY_PREFIX=prod
OFFSITE_COPY_PUBLIC_KEY=   # base64 < backup-public.asc | tr -d '\n'
```

**If the storage is down for long**, `OFFSITE_COPY=off` and a restart of the server let filing go on without
copies. Remove the line afterwards: blank means on in production. Never do this on a restored server.

**If the email says the database was restored**, do not switch the copies off: a filing could go out twice.
Sending stays stopped, also after a restart, until someone has done this:

1. Read the copies in `prod/log/` that are newer than the backup.
2. Compare each message to CBP with ACE, and correct the filing here.
3. Move each entry number block past the highest number in the copies (`entry_number_blocks.next_sequence`).
4. Only then let sending start again, with N the highest number in `prod/log/` plus one:
   `UPDATE offsite_copy_state SET next_number = N, maybe_stored = false, skipped_one = false, restored_at = NULL;`
   (as one statement: an open transaction on this row holds up all sending)

It is noticed within a few copies, before any of them is sent. If only one copy was made since the backup
it can be missed, so do these steps after every restore. A later change brings a tool for them.

To read a copy, on the computer with the private key: `gpg --decrypt 0000000001.gpg`. A copy means the
message was about to be sent, not that it was.

## Restore

On a clean machine that has the private key. Do not let a restored server send anything to CBP until
someone has compared it with ACE and with the copies in `prod/log/`: what was sent after the backup is
missing from it, and entry numbers drawn since then would be used again.

**For a rehearsal, never start the app with production's settings.** Its first copy would take production's
next number, and production would stop sending. Blank `OFFSITE_COPY_TOKEN` and set `ABI_TRANSPORT=mock` first.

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
