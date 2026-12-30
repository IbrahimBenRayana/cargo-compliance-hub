# Spec: release first, summary later

Status: draft, Dec 30 2026, revised after an adversarial review the same day. Nothing here is proven at CBP yet.

## Objective

A broker gets the goods released with a cargo release (SE, the electronic 3461) and files the entry summary (AE, the electronic 7501) later, under the same entry number. Today the app only sends both together: a summary certified for release.

Done means: in CERT, one entry number has its release accepted (SX), then its summary accepted (AX); the entry page always shows the two apart; the summary's due date is on screen and reminded; entries filed together behave exactly as before.

## Rules we build to

| Rule | Source |
|---|---|
| The summary, with estimated duties, is due within 10 working days after the time of entry | 19 CFR 142.12(b) |
| By default the time of entry is when CBP authorizes release. It is the filing or the arrival only when the importer asks for that | 19 CFR 141.68(a) |
| Quota goods are not released before the summary is presented | 19 CFR 142.13(b)(1) |
| CBP can require a given importer to file the summary at entry | 19 CFR 142.13(a) |
| A late summary leads to a demand for liquidated damages | 19 CFR 142.15 |
| Same filer code and entry number; there is no other link. The ports must match | AE guide; condition 080, status 89 |
| The later summary goes without the certification flag (10-record, position 40 blank) | AE guide v1.14 |
| A release cannot be cancelled while a summary is on file | Condition 197 |
| A replace is refused after arrival and release | Condition 093 |
| A release names the consignee and says whether the importer is a U.S. importer of record; a certified summary carries these on its own records | Cargo release guide v41.2, SE30 and SE20 notes |
| CBP names the release date itself, and can change it (22), remove it (origin 99) or suspend the release (99, 29) | SO guide v36, SO60 |
| An entry number that was cancelled cannot be used again | Cargo release guide v41.2 |

"Accepted" (SX) is not "released" (SO 98). The app never uses one word for the other.

19 CFR 142.13 has an amendment published Nov 6 2026 (91 FR 70006). Read it before this goes to production.

## Design

The release is its own record, `CargoRelease`, one per entry at most. The entry (`AbiDocument`) stays the record of the data and of the summary. An entry filed together never has a `CargoRelease`, so none of its code paths change.

Why not two sets of columns on the entry: its state functions, undo, restore and billing are written for one transaction in flight. A second record has its own transaction, its own undo and its own answers.

### `cargo_releases`

`id`, `org_id`, `abi_document_id` (unique), `entry_number`, `status`, `cbp_state` (NOT_ON_FILE, ON_FILE, CANCELLED), `given_up_at`, `pending_action` (ADD, REPLACE, CANCEL), `last_transmission_id`, `accepted_version` (what CBP accepted), `last_error`, `accepted_at`, `release_date` and `summary_due` (both plain days, no time), timestamps. Additive migration; the version before it keeps working.

Shown status, in this order: Cancelled, Rejected, Sent, Released, Accepted. Released stands only while `release_date` does. A hold or a document request is a notice on it, not a status.

A release is live unless it was given up. Everything below that says "the entry has a release" means a live one.

### Messages

- Sends use the existing `transmitNative` with application `SE` and entity type `cargo_release`, so the same guards apply: one send at a time, off-site copy before sending, undo of a send that never left, unanswered alerts, staff resolve.
- An SX with our tag settles the release that sent it. An SX or SO without a tag goes to the entry's live release before `latestSend` looks for a send, so it can never land on a summary that CBP has not answered. Without a live release, the code of today handles it.
- An SX or SO is no evidence that CBP has a summary sent without certification: staff resolve and the unanswered check leave them out for it.
- An AX never touches the release. An SX never touches the summary.
- An acceptance of any send of the release counts, also one we took for never sent, not received or rejected, and any status notice except a cancellation proves the same: the release is then on file with what that send said, and our staff are told. Only when the entry was filed together with its release since does nothing change: CBP then has two filings, the user is told, and nothing more goes for the entry until support has settled it.
- Once a send of the release was settled as not received, the entry number cannot be changed until CBP plainly rejects that send or cancels the number: if the finding was wrong, a second number would be a second filing. If the number itself is wrong, our support helps.
- CBP cancels a number, not a send (SO 23): every send under it is over, also when its acceptance arrives later. The entry ends only when it is the number the entry has now and CBP has no release under another one. When CBP has one under another number, the release follows that number.
- After a rejection the entry can get another number, so a release can have gone out under two. The release row carries the number CBP accepted. What CBP writes about a number the entry no longer has does not touch the entry; when CBP has, or may have, a release under both, the user is told and nothing more goes until support has settled it.
- No separate release goes when an earlier summary of the entry was, or may have been, taken by CBP, under whatever number.
- An untagged rejection that repeats an earlier one word for word is not taken for the answer to a later send. Staff can settle that send as not received after reading it.
- `release_date` is worked out from all of CBP's notices on the release, in the order CBP sent them: 98 sets it from CBP's own Release Date field, 22 moves it, 99, 29 and a removed date clear it, with a notice. The due date is recomputed every time. A late or repeated message can then never bring back an older date.
- SO 23 cancels the release and ends the entry in one transaction, also when its summary was accepted: the number is spent, nothing more can be sent, and the notice says so.
- `SE` and `cargo_release` are added, each with a test, wherever the code lists applications or records: `isChange`, `unanswered`, `resolveSend`, `transmissionLog`, `applyNotices`, `unsentRollback`, `recordCopy`, `settleRestore`.

### One at a time

Before it is stored, a release send and a summary send both lock the entry's row, then check the other record and the entry's version again. A certified summary is refused when a live release exists; a release is refused when a summary is pending or on file. An edit made in between refuses the send.

### Same gates as an entry

A release goes through the checks an entry goes through in `abiWrite`: filer code, complete data, card or billing hold, entry prices set, second entry for the same bill, client warnings, the importer declaration.

### It has left us

One shared test, "something of this entry was sent", covers the entry and its release. It is used by the duplicate-bill warning, deleting the entry, deleting the ISF it was made from, the dashboard and the restore. The off-site copy of a release holds its entry as well, so that a restore can put back both.

### What is locked

While a release is waiting for CBP or on file, the entry number, filer code, entry type and port of entry cannot be edited. Going back to what the release says is always possible. After a rejection they can be edited: those are what CBP rejects most (conditions 007, 023, 055, 206). An entry that ever sent a release cannot be deleted. All else stays open: completing the summary is the point. When importer, bills, value, countries, tariff numbers or manufacturers differ from the accepted release, the app says so before the summary goes, and the sender acknowledges it.

### The summary

`nativeEntry` asks for certification unless the entry has a release. With one, the summary is built without certification and only once CBP has accepted the release. A rejected release can be corrected and sent again, or given up: `given_up_at` is set, the release is no longer live, and the entry is filed together as today. That is possible only if CBP never accepted a release under that number.

### Due date

Ten working days after `release_date`: weekends and federal holidays do not count, and the release day is day 0. Today is the day in Eastern time. Before release there is no due date and the page says why. Reminders at 5, 2 and 0 working days left, then daily while late. They stop while a summary is on file and start again if CBP rejects it. The wording is "Summary due by"; the filer stays responsible for special cases.

### Who can use it

`RELEASE_FIRST` = off, staff or all, like the other staged features; off by default. Types 01, 03 and 11, by vessel, air, rail or truck. Refused, with the reason: a bond of type 9 without surety code and amount, and, under our own filer code, an entry port that is not the port that code is set up for (it could count as remote filing, which needs a certified summary), until CERT shows otherwise. For a client's own code we do not know its ports: CBP answers that one. Staff only until the next spec: an accepted release with a mistake can today only be corrected in CBP's own portal (ACE), and the page says so. The app cannot tell which goods are under quota: CBP refuses those (condition 214), and the entry page then says to file them together with the summary.

## Not in this spec

Correcting or cancelling an accepted release (next spec; until then its summary cannot be deleted in the app either, only replaced, because the released goods would be left without one), immediate delivery, split shipments, warehouse and zone entries, several releases on one summary, remote filing, combined entry and ISF, agency data. A line that carries agency data is refused, because the release would drop it. Where a tariff chapter only hints that an agency may want data, the sender has to acknowledge a warning that names the line and the agency.

## Tasks

| # | Task | Done when |
|---|---|---|
| 1 | `toCargoReleaseInput`: entry data to a release, pure | Golden wire test; each missing field has a plain message; engine validator passes |
| 2 | Due date function, pure | Tests over weekends, holidays, year end and midnight Eastern |
| 3 | Table, state functions, flag | Every transition tested; migration is additive |
| 4 | Send, undo, answers, notices | Database tests: accepted, rejected, resent, crash before sending, late and untagged answers, release and summary sent at the same moment, notice for a release while the summary is unanswered; tests of combined entries unchanged |
| 5 | Summary after release, locks, differences | Summary wire has no flag; blocked before acceptance |
| 6 | Entry page and wizard choice | Browser check at three widths, keyboard, both themes |
| 7 | Reminders, dashboard, off-site restore | A restore brings the release back; one reminder per step; a changed or removed release date moves or clears them |
| 8 | CERT run | Needs an explicit go. Release accepted, summary accepted, wrong port refused in CBP's words |

## Testing and boundaries

Server: `node node_modules/vitest/vitest.mjs run`, `tsc --noEmit -p tsconfig.build.json`. Frontend: the same with `tsconfig.app.json`, and eslint. Database tests with the repository's db config.

- Always: the wire of a combined entry stays byte for byte what it is; staging first.
- Ask first: anything sent to CBP, turning the feature on, production.
- Never: "released" without SO 98; a due date without a release date.

## Open questions

1. CBP: is SE on its own active for our filer in CERT and production, and does it need its own test?
2. CBP: does a client's own filer code need anything more?
3. Pricing: is a release-first entry charged when the release or when the summary is accepted? Built as: once, when the summary is accepted, until decided otherwise.
