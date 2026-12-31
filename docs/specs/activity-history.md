# Spec: the full history of who did what

Status: building. Follows `filing-approval.md`.

## Objective

A broker must be able to show, years later, who created, changed, approved, sent and deleted a filing, what changed, and what CBP answered. Nobody, including us, should be able to change that history without it being noticed.

Done when:

1. Every change of a filing, a client file, a setting or a person's access leaves a row, written in the same transaction as the change. If the row cannot be written, the change does not happen.
2. A row says who, from where (app, public API with which key, our staff, or the system), when, and what changed from what to what.
3. The database refuses to change or delete a row. A row changed by somebody who goes around that is found by a daily check.
4. Each filing shows its history in one list: edits, approvals, sends, CBP's answers, documents.
5. Owners and admins can search the history of the company by person, period and kind, and download it.

## What there is

- `audit_logs`, written by `writeAuditLog` after the change. It swallows its own errors, so an action can succeed without a row. Newer code writes inside the transaction; that is the pattern to follow.
- Nothing stops an UPDATE or DELETE on the table. A deleted user leaves no name.
- Not recorded: edits of ISFs, entries, in-bonds, importer profiles and templates; creating or deleting some drafts; document downloads; webhook changes; which API key acted; CBP's answer on an entry.
- CBP messages are write-once already (`cbp_transmissions`, `cbp_inbound_messages`). The history points to them and does not copy them.

## Design

**One function inside the transaction.** `record(tx, actor, event)` in `services/history/record.ts`. `actor` is required and comes from one place (`actorOf(req)`, or `SYSTEM`): user, name as it is now, API key, whether it is our staff, IP address. `writeAuditLog` stays for what changes nothing (sign-in, a download, a message to CBP's test system).

**What changed, not the whole record.** `changes(before, after)` gives the fields that differ, by path, old and new. Capped in size. Importer numbers and other identity numbers are masked to the last four, bank and card data and secrets are never kept. A save that changes nothing leaves no row. Saves of one person on one draft within ten minutes are separate rows; the screen groups them.

**The database refuses changes.** A trigger blocks DELETE and TRUNCATE, and any UPDATE except the seal being set once. It sets the time itself, refuses a person or company that does not exist, and copies the person's name. The foreign keys go: the ids stay when a user or company is deleted. This is the pattern of the CBP message tables.

**Seals.** Every ten minutes a job takes the rows that have none and are older than ten minutes, and stores one seal: the SHA-256 of the seal before it and of those rows. Doing it afterwards keeps sends from waiting for each other. A daily job recomputes the seals and alerts our staff when one does not fit, a row is missing, or a row is much older than the seal before its own. The seals leave the server with the off-site copy, so a rewritten chain differs from the stored one. This shows that something was changed. It does not prevent it, and it does not cover the newest ten minutes.

**A test that finds what is missing.** It lists every route that is not a GET and fails for one that neither records nor stands on a short list with the reason why not.

**Old rows** stay as they are and are sealed from the day this goes live. Nothing is claimed about them from before.

## Screens

- **History on each filing** (entry, ISF, in-bond, air waybill, client): newest first; date, person, what happened in plain words, and what changed when opened. Everybody who may open the filing sees it.
- **Settings, Activity:** the present list, for owners and admins, with filters for person, period and kind, and a CSV download. A person without that role sees their own actions. The server has done so since task 3; before, every member could read all of it.

## Data

`audit_logs` gets `seq` (identity), `actor_name`, `via` (`APP`, `API`, `STAFF`, `SYSTEM`), `api_key_id`, `seal_id`, and indexes on company and `seq`, and on company, person and `seq`. New `audit_seals`: id, hash of the previous seal, number of rows, hash, time. Only adds, so the version before keeps working and its rows are sealed too, without a name.

## Tasks

1. Table, trigger, seals, daily check, alert. Tests: a changed, a deleted and an inserted old row are each found; deleting a user keeps the name; the old version can still write.
2. (done) `record`, `actorOf`, `changes` with masking; ISF and entry: create, edit, delete, copy, reopen, and CBP's answer.
3. (done) In-bond, air, templates, importer profiles, documents (download too), webhooks, keys, company settings, members. The route test.
4. (done) History on each filing: "Who did what" on the entry, ISF, in-bond and air waybill pages; the client page has its Changes.
5. (done) Settings, Activity: filters and download. The file is made in the browser from the same words as the list, at most 10,000 lines at once.
6. (reviews done, findings fixed) Two independent reviews, then staging.

## Boundaries

- Always: write in the transaction of the change; mask identity numbers; say "sent" and "accepted" only for what CBP's messages show.
- Ask first: anything that removes rows, also for a company that leaves; how long rows are kept.
- Never: a switch that turns recording off; full identity numbers, passwords or keys in a row.

## Not in this part

The audit pack (all of a filing in one file) and how long documents are kept come next, on top of this.

## Known limits

- Recorded after it happened, so a crash in between can lose the row: sign-ins, the reading of a document, what is done at Stripe, and everything that still goes through CustomsCity.
- Questions to CBP about a manifest are in their own table. A CSV download of a list is not recorded.
- Rows from before this went live stay as they were written, some with a whole importer number. They are masked when they are read, and never shown whole.
- An older row can name the field that changed without its values; the screen then says only that it changed.

## Open questions

1. How long history is kept after a company leaves. Until decided: nothing is deleted. Customs records must be kept five years (19 CFR 163.4); a lawyer should confirm what applies to this log.
