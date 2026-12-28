# Spec: CBP cargo release status notices (SO) and statements (PF)

Status: approved Dec 21 2026 (D1-D3 as recommended). Phase 1 built. Closes BUG-043.

## Objective

CBP sends two kinds of messages that nobody asked for. Today the app cannot read either of them:

- **SO, cargo release status notification.** CBP's running commentary on an entry's cargo release. It covers released, held, exam, document required, "will be cancelled in 7 days" and "entry cancelled". On CERT, entries 06102 and 06110 each got a 7-day warning, then a cancellation.
- **PF, daily statement.** The statement a broker pays duty from: statement number, the entries on it, duty, taxes and fees per entry, and totals. Preliminary first, then final once CBP has the payment.

`summarizeResponse` (server/src/services/cbp/responses.ts) has no case for either type. They yield no keys, the business-key handler gives up, and they land on the unmatched list. That is fine for the CERT console entries, which were never sent through the app. For a production client it means **CBP can cancel an entry while the app still shows it as accepted**, and nobody is told.

Success means:

1. Every SO for an entry the app sent is matched to that entry, recorded on its history, and acted on, following the table below.
2. A cancellation warning (code 25) and a cancellation (23) each send one critical alert to the entry's people, inside the 7-day window.
3. A PF statement is stored, linked to each entry on it, and shown on those entries: statement number, preliminary or final, amount.
4. Nothing is dropped. Anything still unmatched stays on the admin unmatched list, as today.

## Source documents (in repo)

- `docs/abi-engine/specs/cargo-release/so-status-notification-v36-2025-09.pdf`: SO layout and codes.
- `docs/abi-engine/specs/statements/daily-statement.pdf`, `periodic-monthly-statement.pdf`, `statement-update-ig-2025-04.pdf`.

Both real CERT message types decode cleanly with the guide layouts. Where the real data differs from the guide, the data wins (see Parsing rules).

## Phase 1: SO (P1, before the first production entry)

### Parsing (`parseCargoReleaseStatusBatch`, already in `abi-engine/cargoRelease/responseParser.ts`)

| Record | Fields used |
|---|---|
| SO10 | entry filer code 9-11, entry number 14-21 (key = filer + entry, e.g. `S7P00006102`, the form already stored on `cbp_transmissions.entry_number`), entry type 23-24, importer 25-36, port 5-8 (may be blank) |
| SO20 | qualifier + reference. `CR` echoes our reference; `RSN` and `CMT` carry the reason when a correction or cancellation request is rejected (86/87) |
| SO40 | bill (issuer + number), manifested quantity (may be zeros) |
| SO50 | bill-match disposition, optional (missing on CERT, although the guide says it is required) |
| SO60 | date MMDDYY 5-10, time HHMM 11-14, **code 15-16**, narrative 17-56, release date 57-62 and origin 63-64 (codes 22/98), document type 65-70 (code 96). A message can carry several, read in order |

The parser never requires SO30, SO50 or a port. It never throws: a bad message becomes INFO with `parseError`, as other types do today.

### Matching

Add an `SO` case to `summarizeResponse` that returns `keys.entryNumber`. The existing `businessKeyHandler` then finds the latest transmission for that entry number, with no new matching code needed. SO joins SX in calling the entry verdict logic. Every other unsolicited type stays record-only.

### What each code does (`applyEntryStatusNotice` in entryVerdicts.ts, new)

| SO60 code | Meaning (CBP text) | Entry effect | Alert |
|---|---|---|---|
| 23 | ENTRY CANCELLED | `cargoReleaseStatus = CANCELLED`, entry status CANCELLED (see Decision D1) | critical, `entry_cancelled_by_cbp` |
| 25 | ENTRY WILL BE CANCELLED IN 7 DAYS | none; record `cancelWarnedAt` | critical, `entry_cancellation_warning`, says the cancellation date (warning date + 7) and that no bill has matched |
| 26, 28 | NO BILL MATCH AFTER 30 / 60 DAYS | none | none alone (always paired with 25 or 23) |
| 98 | RELEASED | `cargoReleaseStatus = ACCEPTED` and release date, if not already set by SX | info, through the existing accepted path |
| 22 | RELEASE DATE UPDATE | update the release date | none |
| 03, 04, 29, 33, 34, 90, 99 | exam, detained, not released, suspended, under review | `cargoReleaseStatus = HOLD` with the narrative | critical, `entry_hold` |
| 84, 85, 96 | document required | none; show the document type | critical, `entry_document_required` |
| 86, 87 | correction / cancellation request rejected | none; show SO20 RSN/CMT | critical, through the existing change-rejected path |
| anything else | informational | none | none |

Every notice is written to the entry's status history with CBP's date and time, code and text, whichever row of the table it falls in. The entry page timeline shows these, so a user sees "CBP: no bill match after 30 days" in CBP's words. Alerts are deduped on entry + code + CBP date and time, so a redelivered message never alerts twice.

### As built (simpler than the table above)

- **No schema change.** The notices stay on the matched inbound row and show in the entry's CBP activity card, where every other CBP message already appears. Alert dedupe keys replace `cancel_warned_at`.
- **Only code 23 changes the entry:** `cargoReleaseStatus = CANCELLED`, so `deriveEntryStatus` gives CANCELLED and `canStartEntryAction` refuses changes. Holds and 98 RELEASED alert or are recorded, but don't touch the release status; SX stays its only source.
- **One alert kind, `entry_cbp_notice` (critical),** with a title per notice: cancelled, will cancel, hold, document required, request rejected, problem flagged (71, 74-82, 89). It is one toggle in alert preferences.

### Tests

- Parser tests against the 4 real CERT SO messages (as fixtures with the filer code masked) and the guide's own examples.
- `summarizeResponse` SO case: keys and verdict.
- One test per row of the code table, plus: duplicate delivery means one alert; an SO for an unknown entry stays unmatched; a 25 after a 23 means no warning.
- Notification copy tests for the four new kinds.

## Phase 2: PF statements (before the first production entry that pays by statement)

### Parsing (`abi-engine/statements/pfParser.ts`, new)

- Q1/Q2/QA: one block per entry: entry number, importer, duty, taxes, fees by class code, pay indicator.
- Q3/Q4/QE: preliminary totals. Total due is Q4 25-35. All amounts have 2 implied decimals.
- Q5/Q6/QJ: present only on a final statement (final paid amounts). This is how preliminary and final are told apart; the guide gives no B-record layout.
- Q7: entries deleted from the statement.

### Storage and display

- New table `cbp_statements`: statement number (unique per environment), kind (`DAILY` or `PERIODIC_DAILY`), stage (`PRELIMINARY` or `FINAL`), print date, totals, the raw inbound message id. Plus `cbp_statement_lines`: statement, entry number, linked `abi_document` id if one matches, amounts, deleted flag.
- A final statement updates its preliminary statement's row in place; it doesn't add a second row.
- On the entry page: "On statement 1327286000 (preliminary), $3,867.86 due", from the entry's line, not the statement total. Settings → Billing is not touched; this is the client's duty, not our fee.
- One info alert to the org owner/admins when a preliminary statement arrives, listing the entries and the total due. No alert for the final.

### Out of scope

- MS periodic monthly statements arrive as a separate type (`MS`) and follow the same pattern later.
- Paying (RM / ACH) and statement updates (SU/SQ): we only read statements.
- Fee code names (499, 501 look like MPF and HMF): CBP's fee table is not in the repo, so codes are shown as codes until it is added.

## Commands

- Server tests: `cd server && ./node_modules/.bin/vitest run src/abi-engine src/services/cbp`
- Server typecheck: `cd server && ./node_modules/.bin/tsc --noEmit -p tsconfig.build.json`
- Frontend typecheck: `./node_modules/.bin/tsc --noEmit -p tsconfig.app.json`

## Boundaries

- Always: failing test first, parse from stored rows only (dispatcher D1), never throw from a parser, dedupe alerts, staging first.
- Ask first: the schema changes above, any new alert kind's audience, anything that would send to CBP.
- Never: transmit in reply to an SO or PF (SO has no input; statements are read-only here), put raw CBP messages from a real client in fixtures, or name a third-party gateway in UI copy.

## Decisions needed

- **D1. Code 23: does "entry cancelled" make the whole entry CANCELLED?** The SO is about the cargo release (SE). Recommendation: yes for an entry whose release was requested. An entry that only asked for summary processing never gets an SO. Worth one line to the CBP client rep to confirm the summary is gone too. Until then, show the status as "Cancelled by CBP".
- **D2. Who gets the cancellation alerts?** Recommendation: the same people as `entry_rejected` (operators, admins, owners), critical, by email and in the app.
- **D3. Should Phase 2 wait?** No client pays duty by statement through us yet. Recommendation: build Phase 1 now and Phase 2 before the first statement-paying client.

## Not covered

- What a filer can do to stop a cancellation once warned. The guide does not say. The usual answer is getting the bill to match (the carrier's manifest), so the warning alert points the user at the bill number, not at a resend.
- On CERT, entries 06102 and 06110 were sent from the cert console, not the app, so their SO and PF messages will stay unmatched after this ships. Proof on staging needs an entry sent through the app with cargo release requested, then waiting for CBP's notices.
