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
| Worst loss | One day of other work; about 2 minutes, except uploads, once changes are sent. CBP messages and entry numbers are copied one by one, see below |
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

## Changes between the nights

Not live yet. `backup-offsite.sh changes` runs every 2 minutes. It closes the file in which Postgres writes its
changes, sends it encrypted, and only then lets Postgres discard it. So a failed run skips nothing: the next
one sends what is waiting. Measured with a server destroyed just before the next run: 1 minute 59 seconds lost.

Changes go in series, `<prefix>-changes/<date>/<time>-<random>/`. Each starts with a copy of the database's own
files (`base.tar.gz.gpg`), because changes cannot go on top of `database.dump.gpg`. A new one starts every day,
on a new server, after a server was put back to an earlier state, and after falling too far behind. It counts
once it holds the file `ready`; until then every run fails and the one before it is used. Without one before it
the check fails too, and it always does when a new series has not started since the day before. While the copy
is being sent, changes wait.

It needs no restart of the database, and the nightly backup does not depend on it. When the storage stays away,
the server keeps up to 10 GB of changes, then drops the oldest and starts a new series.

**Switch it on**, on the server as root, with the current `backup-offsite.sh` installed:

```bash
docker exec mycargolens-db psql -U mycargolens -c "alter system set max_slot_wal_keep_size = '10GB'" -c "select pg_reload_conf()"
/opt/mycargolens/scripts/backup-offsite.sh changes
```

The first run starts a series. Then add to root's crontab:

```
*/2 * * * * /opt/mycargolens/scripts/backup-offsite.sh changes >> /var/log/mycargolens-backup.log 2>&1
```

`.github/workflows/offsite-changes-check.yml` looks every 30 minutes, once it is on `main`, and fails when nothing
usable arrived for 15 minutes. **Switch the changes on before that**, or it fails from the start.

**Switch it off:** remove the line, wait for a run that is still going, then **always** drop the slot, or the server goes on keeping changes:
`docker exec mycargolens-db psql -U mycargolens -c "select pg_drop_replication_slot('offsite_changes')"`
and delete `series`, `series.new` and `sent-to` in `/var/lib/mycargolens-backup`.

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
Stop the app and do "Catch up after a restore" below. Sending stays stopped, also after a restart, until then.
It is noticed within a few copies, before any of them is sent, but it can be missed if only one copy was
made since the backup. So always catch up after a restore, whether or not there was an email.

**If nobody restored this database**, it is probably a false alarm: the storage saved two copies in a row, and its
answers were lost. Download the copies (step 1 of "Catch up after a restore"), then, with the app on:

```bash
ssh SERVER 'cd /opt/mycargolens && docker compose exec -T server node dist/scripts/settleRestore.js --false-alarm' < copies.jsonl
```

It lets sending go on only if this database knows everything in the copies. Otherwise it refuses, and the database
was restored after all. Do not use `--apply` for a false alarm: it stops charging cards for what was sent before.

To read a copy, on the computer with the private key: `gpg --decrypt 0000000001.gpg`. A copy means the
message was about to be sent, not that it was.

## Restore

On a clean machine that has the private key. Do not let a restored server send anything to CBP until
it has caught up (step 6): what was sent after the backup is missing from it, and entry numbers assigned since
then would be used again. **Do not start the app before that.**

**To practise**, use `deploy/scripts/practice-restore.sh` on the computer that has the private key (its first
lines say how). It restores the latest backup into memory, in containers without internet, makes up filings
sent after the backup, catches up, starts the app, times each step, and deletes everything but its report.
It does not cover setting up a new server, opening an uploaded document, or reading real copies.

**For any other rehearsal, never start the app with production's settings.** Its first copy would take production's
next number, and production would stop sending. Blank `OFFSITE_COPY_TOKEN` and set `ABI_TRANSPORT=mock` first.

1. Pick the latest `prod/<date>/<time>-complete` and download the files with the same time. It lists the
   size and SHA-256 of each. If changes were sent too, get the database from minutes before the loss instead,
   on the computer with the private key and docker, after `az login`:

   ```bash
   ACCOUNT=<storage account> bash deploy/scripts/restore-database.sh prod database.dump.gpg
   ```

   Use its result in place of `TIME-database.dump.gpg` in step 3. If it says LOOK, something at the end
   is missing, and it says what. With `UNTIL='2027-01-15 14:05:00+00'` it stops at that moment, for example before
   something was deleted by mistake. Documents are only copied at night: filings from the last day can
   name uploads that did not come back.
2. Settings: `gpg --decrypt TIME-settings.tar.gpg | tar -xf - -C /opt/mycargolens`
3. Start only the database, then:
   `gpg --decrypt TIME-database.dump.gpg | docker exec -i mycargolens-db pg_restore -U mycargolens --exit-on-error -d mycargolens`
4. Documents: unpack **every** `*-uploads.tar.gpg`, oldest first, into the uploads volume. Each night holds
   only the documents that were new.
5. Compare the number of filings, entries and documents with what you expect.
6. Catch up, below. Then start the app and open a document.

### Catch up after a restore

This puts back every filing sent to CBP since the backup, applies the answers that came, and moves the entry
numbers past the last one assigned. The old server must be off for good, and the app stopped.

1. On the computer with the private key, after `az login`:

   ```bash
   ACCOUNT=<storage account> bash deploy/scripts/read-offsite-copies.sh prod > copies.jsonl
   ```

   With very many copies, add the number to start from after `prod`. On the restored database:
   `SELECT next_number - 1 FROM offsite_copy_state;`

2. See what is missing. This changes nothing:

   ```bash
   ssh SERVER 'cd /opt/mycargolens && docker compose run --rm -T --no-deps --entrypoint "" server node dist/scripts/settleRestore.js' < copies.jsonl
   ```

   If the restored backup is from before the latest release, first run the same with
   `npx prisma migrate deploy --schema=./prisma/schema.prisma` in place of `node ...`.
3. Do it: the same command with `--apply` at its end, inside the quotes. **Keep what it prints.** It can be
   run again if it breaks off; sending stays locked until it is done.
4. Start the app, then go through the list:

   | It says | Do |
   |---|---|
   | CHECK IN ACE | Look the filing up. Settle it on the CBP traffic page: CBP has it, or does not |
   | NOT PUT BACK | Usually its organization or user is newer than the backup. Add those, enter the filing from its copy, and do not send it again unless ACE does not have it |
   | NO BLOCK | Add the entry number block again, starting after that number |
   | CHECK IN STRIPE | The card may have been charged already. We never charge it by ourselves: if it was not, do it in Stripe |
   | SAME SHIPMENT | A draft deleted since the backup is there again, and the shipment was filed. Delete the draft |
   | SAME NUMBER | The same, but the draft no longer has the number. An air waybill draft was removed |
   | LINK LOST | The entry's ISF was never sent, or its bill lookup is lost. Enter it again if it is still needed |
   | BLOCKED | Unblock the organization once Stripe shows that it paid |
   | READ | Open the messages on the CBP traffic page |

5. Delete `copies.jsonl`: it is readable customer data.

What it cannot bring back: work that was never sent, filings sent through CustomsCity, decisions of our staff,
and invoices made since the backup (compare those with Stripe). Customers can get a notice a second time,
and the times at which CBP accepted or refused something since the backup become the time of this run (the
real ones are on the messages).

## Test

```bash
bash deploy/scripts/__tests__/offsite-backup.test.sh
bash deploy/scripts/__tests__/read-offsite-copies.test.sh
bash deploy/scripts/__tests__/restore-database.test.sh
```
