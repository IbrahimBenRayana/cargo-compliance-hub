# Spec: paying CBP by statement and ACH

Status: approved Dec 31 2026 (D1-D8 as recommended). Nothing here is proven at CBP yet.

This replaces Phase 2 (PF statements) of `docs/specs/cbp-status-and-statements.md`, which stayed unbuilt (its decision D3).

Built only on public CBP sources, cited inline. "Open" marks what those sources do not settle; those questions go to CBP.

## Objective

A broker (or an importer filing its own entries) pays CBP the duty, taxes and fees on its entries the way most of the trade does: by statement, with an ACH payment, not a check per entry. MyCargoLens files the entries already. This adds the rest of the loop:

1. The entry says which statement it goes on (this exists).
2. CBP's preliminary statement comes back and shows in the app, linked to each entry on it.
3. A named person at the customer authorizes payment of that statement in the app. MyCargoLens sends CBP the authorization (ACH Debit), or the zero or periodic authorization an ACH Credit payer needs.
4. CBP's answer and the final statement come back; each entry shows "paid on statement X".
5. Refunds stay between CBP and the customer's bank; the app only says how they are set up.

**This is not billing.** `server/src/routes/billing.ts` has "ACH Direct Debit" through Stripe: that is how customers pay MyCargoLens. This spec is about customers paying CBP. The two never share code, tables or words on screen.

**MyCargoLens never holds or moves money.** The debit runs from the payer's bank to the Treasury, through Pay.gov, on CBP's side. CBP debits "only when the payment authorization has been accepted by CBP and only for the amount of the accepted payment authorization" (ACH Debit Authorization chapter, rev 6, p. 5). We transmit an authorization a person at the customer gave, for exactly the amount on CBP's own statement. We never see, ask for or store a bank account or routing number.

Done means, in CERT: an entry filed with a statement payment type appears on a preliminary statement in the app; a dry run shows the exact RM record that would pay it; with the go, an RM is accepted (PZ disposition A); and whatever CERT can return of a final statement is shown. In production: the first customer statement is authorized in the app and its final statement shows every entry paid.

## Rules we build to

Record layouts and timing come from the ACE ABI CATAIR (Pub 0875-0419). The copies in `docs/abi-engine/specs/statements/` are CBP's published chapters.

| Rule | Source |
|---|---|
| Entry payment type (10-record pos 51): 1 single pay; 2 daily statement by filer; 3 daily by importer number with suffix; 5 daily by importer number without suffix; 6, 7, 8 the same three on the periodic monthly statement. There is no 4 | AE chapter (Sep 2026) ESF-33; Daily Statement chapter (Apr 23 2025) p. 6 |
| Types 6, 7, 8 need an ACE account designated for Periodic Monthly Statement processing; both a periodic daily and a periodic monthly statement are then sent | Daily Statement chapter, p. 6 |
| Entries with the same processing port, filer code, preliminary print date, payment type, client branch and (types 3, 5, 7, 8) importer land on one statement. The port is the one in the B-record of the AE block, not the entry's own port | Daily Statement chapter, Q1 note and pp. 6-7; AE chapter ESF-33 |
| Client branch designation at a port needs prior approval through the CBP client representative | Daily Statement chapter, Q1 pos 73-74 |
| Print date: after today, not a weekend or holiday, at most 90 days out; filer's responsibility to allow timely payment. For types 6-8 the statement month is this month, next month or the month after | Statement Update chapter (Apr 23 2025), H record pos 20-25; AE chapter note (y), ESF-182-183 |
| Periodic statement month is the month after release (released in June, month 07) | Statement Update chapter, H record pos 28-29 |
| IR tax articles cannot be on a periodic monthly statement | AE chapter note (y) (already enforced) |
| Statement number formats: daily DDFYJJJXXX; periodic monthly DDCYPMMXXX | Daily Statement chapter p. 8; Periodic Monthly Statement chapter p. 5 |
| PF (daily and periodic daily) comes to the filer on the preliminary print date: Q1, Q2, QA per entry; Q3, Q4, QE preliminary totals (repeated on the final); Q5, Q6, QJ only on the final, the paid amounts; Q7 entries deleted from the statement | Daily Statement chapter pp. 6-9 |
| MS (periodic monthly) uses the same record ids, but its Q1, Q2, QA describe each periodic daily statement on it (number, port, filer, importer, print date, presentation date, totals), not each entry | Periodic Monthly Statement chapter pp. 5-8 |
| A line with pay indicator N, or AD/CVD indicator N (covered by bond), is not in the Q4 total; deferred tax is flagged separately | Daily Statement chapter, Q1 pos 62, Q2 pos 55-57 |
| Statement amounts are 11N with 2 implied decimals; today the first digit is always 0. Q4 is conditional and can be blank. The PT payment amount is 10N (pos 25-34) | Daily Statement chapter, Q4 and Note 1; ACH Debit Authorization chapter, PT record |
| Payment is authorized with application RM: one PT record per statement (up to 9,999): PUN, payment type (01 periodic daily, 02 daily; v9 adds 03, 04, 05), statement filer, statement number, amount identical to the statement total | ACH Debit Authorization chapter rev 6 pp. 5-9 (in repo) and v9 (Apr 17 2025, current) PT record |
| A daily statement with money owed needs a PUN (ACH Debit). ACH Credit payers may not authorize a daily statement that owes money; they send spaces for the PUN on periodic daily statements and on $0 daily statements | same, p. 5 and PT pos 3-8 |
| A $0 statement (all paperless, duty free) still needs a $0 RM to be finalized | same, p. 5; Daily Statement chapter p. 6 |
| The RM also presents the entry summaries on the statement | same, p. 5 |
| Final daily statement: 2 to 3 business days after the RM is accepted. Final periodic daily statement: the next day; the debit goes to Pay.gov on the periodic monthly due date | same, p. 6; Daily Statement chapter p. 6 |
| Negation: PT with Y and the acceptance date, sent the same day as the acceptance, before end-of-day processing; the statement goes back to unpaid. The 10 day payment requirement does not move. Otherwise the CBP client representative can remove the authorization, the same day | same, p. 6 and PT pos 35-41; Daily Statement chapter p. 7 |
| A change to an unpaid statement after an SU comes back in SQ (H3: entry deleted and the new total due); statements can be resent with MO/MQ | Statement Update chapter pp. 6, 17; Statement Request Reroute chapter |
| Answer is PZ: E0 (STMTNO, echoing statement, PUN, type, amount), E1 (A accepted / R rejected, severity, condition, date accepted MMDDYY) | same, pp. 10-13 |
| Before the preliminary statement, statement data is changed by resending the AE or with SU; after it, SU moves an entry to another date, makes it single pay, or deletes it from an unpaid statement. After payment, only a PSC | Daily Statement chapter pp. 6-7; Statement Update chapter p. 6 |
| After a periodic daily statement's RM is processed, deleting an entry puts it in single pay, payable by check | Periodic Monthly Statement chapter p. 5 |
| SU's B-record port must match the AE's, or P11 | Statement Update chapter p. 6 |

Enrollment, timing and refund rules are in "Who sets up what" below.

## Who sets up what

Most of the set-up is between the payer, its bank and CBP. MyCargoLens can only record what the customer tells it. The customer-facing checklist is built from this table.

| Step | Who | How | Source |
|---|---|---|---|
| Use statement processing at all | The ABI filer (the broker, or an importer filing its own entries) | Tell CBP in writing (open: which office and form today, Q5) | 19 CFR 24.25(b)(1); 19 CFR 143.33; AE chapter note (y), ESF-181 |
| Be the payer | Either the importer (by importer number) or the broker or self-filer (by filer code), one per application | CBP Form 400 asks for one or the other | Form 400 (05/25) p. 1, sec. 3.3 |
| ACH Debit | The payer | CBP Form 400, "ADD", signed by an authorizing company official, emailed to ach-customs@cbp.dhs.gov or mailed to CBP Revenue Division, Indianapolis. CBP sends a prenote, then emails the Payer Unit Number to the contact on the form. Up to 10 business days (form) or 15 (cbp.gov), open Q7 | Form 400 sec. 3.3, 4.1, 4.2; https://www.cbp.gov/trade/automated/ach/signing |
| Bank for ACH Debit | The payer | A U.S. bank in NACHA with EDI capability; the payer answers for wrong account data. If the bank blocks debits, CBP's company id is needed (open Q6) | Form 400 p. 1, sec. 3.4; ACH signing page |
| A client paying for itself through a broker | The importer | Gives its bank details to CBP, not the broker; gets its own PUN and gives the PUN to the broker. The broker may use that PUN only for that importer's statements | 19 CFR 24.25(b)(2); https://www.cbp.gov/trade/basic-import-export/automated-clearinghouse-ach |
| ACH Credit, instead | The payer | CBP Form 401; the payer's bank sends CCD+ or CTX with the TXP addendum; a $0 prenote first, and CBP told its date; payment originated at least one business day before the due date | Form 401 p. 1; 19 CFR 24.26(c)-(f); ACH signing page |
| Periodic monthly statements (types 6-8) | The importer, with the broker | Both on ACE. Email periodicstatement@cbp.dhs.gov, subject "Activation Request", with IR number and name and a CBP Form 5106 marked for PMS activation; resend if not confirmed in 10 business days | Participating in PMS guide (Jun 2022) p. 2; AE chapter note (y), ESF-182 |
| Client branch designation (optional) | The broker | Prior approval through its CBP client representative | Daily Statement chapter Q1; AE chapter ESF-181 |
| Refunds by ACH | Whoever receives refunds | ACE Portal, importer sub-account, Financial Transactions, ACH Refund Authorization. A broker receives them only through Form 4811 or the portal's Notify Parties tab, and only if the broker is enrolled too; otherwise the refund goes to the importer. Refunds are electronic since Feb 6 2026 | 91 FR 21 (Jan 2 2026); https://www.cbp.gov/trade/automated/ach/refund; ACE Portal and ACH Refunds FAQs |
| Correct PUN on each payment | The ABI filer | "Responsibility of the participant" | 19 CFR 24.25(b)(2) |

Timing and failure rules:

| Rule | Source |
|---|---|
| Entries must be put on a statement within 10 working days after entry; CBP does not warn when late. Summaries presented and paid within 10 working days after entry | 19 CFR 24.25(c)(2)-(3), (e) |
| The date CBP accepts the ACH authorization is the payment date for due dates and interest | 19 CFR 24.25(c)(4)(i) |
| The final statement is evidence of payment | 19 CFR 24.25(c)(4)(iii) |
| Daily: authorization goes to Treasury the next day; the account is debited about two business days after acceptance | ACE Collections Release 1 notice (Sep 2019) p. 2; ACH basic page |
| Periodic monthly: preliminary on the 11th working day of the month after entry; paid, and debited, on the 15th working day | 71 FR 3315-3316 (Jan 20 2006); Modernized ACE Portal Statements guide (May 2024) |
| A dishonored ACH payment becomes a bill due in 15 days | 19 CFR 24.3(e) |
| A substantially delinquent importer can lose immediate delivery, first at the port, then everywhere | 19 CFR 142.26 |
| PMS non-payment: liquidated damages and removal from PMS, paying entry by entry for at least three months | Federal Register notice E8-24696 (Oct 17 2008) |
| Only the filer who first transmitted the entries can send the payment authorization | ACH basic page |
| ACH Debit chapter v9 (Apr 17 2025) adds PT payment types 03 deferred tax bill, 04 single pay entry summary, 05 PSC; CBP says these can be tested in CERT | https://www.cbp.gov/document/technical-documentation/draft-ach-debit-authorization-entry-summary; CSMS #65176353 (May 28 2025) |

No public source says statements or ACH need their own certification. 19 CFR 143.5 requires testing for ABI in general, and 24.25(b)(2) has CBP assign a PUN once it finds the filer has "the necessary software". The ABI vendor list has no column for statements or ACH. So: ask (Q1).

## Design

### Switch

`CBP_STATEMENTS=off|staff|all`, default off, read with `seesRollout` like the others. Off means: PF, MS and PZ are still parsed and stored when they arrive (the same as today's unmatched handling, just matched), but nothing shows outside the staff console and nothing can be authorized. Setting it to off is the rollback.

Sending RM has a second gate: the send route refuses unless `CBP_ACH_SEND` is on for the environment. It stays off until the founder's go for CERT, and separately for production.

### Per customer: the client file and the org

The client file already holds the payment type and the Payer Unit Number (`Client.paymentType`, `Client.payerUnitNumber`). Add:

- `achMethod`: DEBIT | CREDIT | NONE. What the payer told the broker. Drives which authorizations the app offers.
- `pmsEnrolled`: true when the payer says its ACE account is designated for periodic monthly statements. Types 6-8 are refused in the wizard without it, with the reason.
- `statementBranch`: the client branch designation, when CBP approved one at a port.
- `achRefundSetUp`: what the broker says about ACH Refund, the way `form5106OnFile` works.

For a broker paying its own statements (type 2 or 6, by filer code), the same four fields live on the org (Settings, CBP), with the broker's own PUN. Types 3, 5, 7, 8 are paid with the importer's PUN from the client file, or the broker's own when the broker pays for that client (Form 400 names one payer per application).

The PUN is CBP's number for a payer's bank set-up at Pay.gov. It is not a bank account number, but it lets CBP debit that account, so it is handled as sensitive:

- Shown as `••••12` everywhere, including the client API, which returns it in full today (`services/clients/clients.ts`, `ClientForm.tsx`): task 5 fixes that.
- Encrypted at rest on the client and org, with the key outside the database: AES-256-GCM under a key derived (HKDF) from `MFA_ENC_KEY`, bound to its row, so a sealed number copied to another row does not open (`services/cbp/payer.ts`). Numbers saved in the clear before are sealed on start. Only the last two digits are kept beside it, for `••••12`.
- The PT wire and its off-site copy (`cbp_transmissions.wire_text`, `copyOffsite`) and a raw PZ (which echoes it, E0 pos 38-43) carry it, because CBP needs it. Those rows are readable only by platform staff; the user views mask it.
- Never in logs, webhooks, the public API, exports, AI assistant context or test fixtures. Changed only by an owner or admin, with the change in the history.

Which PUN pays which statement (the filer answers for it, 19 CFR 24.25(b)(2); an importer's PUN pays only that importer's statements, ACH basic page):

- Types 2 and 6 (by filer): the org's own PUN only.
- Types 3, 5, 7, 8 (by importer): the PUN of the client whose importer number matches the statement (Q3 pos 26-37; without the suffix for 5 and 8), found through `client_importer_numbers`, or the org's own when the org marks that it pays for this client.
- Refused when the statement maps to more than one client, to none, or to a client whose method disagrees. The payer's name is shown next to the masked PUN.

**Never under our own filer code.** A statement under a MyCargoLens filer code (S7P or any other of ours) would make Sigma the statement filer and the payer. Statement payment types are refused in the wizard for any entry filed under one of our filer codes, and again at send: the PT statement filer must be the customer's own filer code. The one exception is our own certification testing in CERT, which CBP runs under our filer code.

### Per entry: the wizard

- Payment type defaults from the client file (exists).
- Print date: suggested, never silently set. Payment is due within 10 working days after entry (19 CFR 24.25(c)(3)), and the payment date is the day CBP accepts the RM (24.25(c)(4)(i)). Suggestion: the 7th working day after the expected entry date, leaving three working days to authorize (Decision D5). Never a weekend or holiday (rule exists), never more than 90 days out.
- Statement month for types 6-8: suggested as the month after the entry month.
- Branch: from the client file, editable.
- Refused at review: statement type with no PUN on an ACH Debit client; types 6-8 without PMS; ACH Credit client on a daily type with duty due (it cannot be authorized, rule above).
- Where: `services/cbp/statementRules.ts`, run in `buildNativeEntry`, so the review check (preflight), the send and the public API all refuse alike, naming `payment.typeCode`. The payer is the org for types 2 and 6, when the broker is the importer, or when it pays for the client; otherwise the client chosen, or the one with the importer number. A payer with nothing on file is not refused for it. The branch is `payment.statementBranch`, filled from the client file.

### Statements in

`abi-engine/statements/` (new): `parseStatementBatch(lines)` for PF and MS, `parsePaymentAnswer(lines)` for PZ. Pure, never throw, like the other parsers.

Tables (additive migration):

- `cbp_statements`: id, environment, org_id, kind (DAILY, PERIODIC_DAILY, PERIODIC_MONTHLY), statement_number (unique per environment), filer code, processing port, print date, due date when CBP gives one, stage (PRELIMINARY, FINAL), preliminary totals, final totals, revenue and non-revenue entry counts, first and latest inbound message ids. A final updates its preliminary row.
- `cbp_statement_entries` (PF only): statement, entry number, abi_document_id when matched, importer, duty, tax, deferred tax flag, ADD, CVD and their indicators, fees (class and amount), pay indicator, deleted (Q7) with source.
- `cbp_statement_rollups` (MS only): the monthly statement, and each periodic daily statement on it with its presentation date and totals, linked to that statement's row.
- `cbp_statement_authorizations`: statement, the statement version it was built from, method (DEBIT, CREDIT), amount in cents, payer (client or org), transmission id, status (DRY_RUN, QUEUED, SENT, UNKNOWN, ACCEPTED, REJECTED, NEGATED), CBP condition, date accepted, authorized_by, authorized_at. A unique index allows one row per statement in QUEUED, SENT, UNKNOWN or ACCEPTED. The PUN is not copied here; it is read from the payer at send time.

Matching: the org is the one whose entries are on the statement (PF), or whose periodic daily statements are on it (MS). A statement whose entries belong to more than one org, or to none, or that is under our own filer code, is held for staff and shown to nobody else (Open Q10). A held statement is stored, and its message stays in the list of messages that match no filing, so staff are told as for any other. Statements stored before this was built are read once after each start. A deletion (Q7) or a later version of a statement replaces what the app shows, and any authorization not yet sent is withdrawn.

### Statements in the app

- Entry page: "On daily statement 3327014A01, preliminary, $1,250.40 for this entry. Print date Jan 14." Later: "Authorized Jan 14 by Ann Lee, ACH debit" and "Paid, final statement Jan 16." The amount is the entry's own line, never another org's or the statement total.
- Statements page (new, under Entries): one row per statement: number, kind, print date, entries, amount due, status (Preliminary, Authorized, Paid, Rejected, Changed). Opening one lists its entries and the authorization history.
- Periodic daily statements show under the periodic monthly statement that lists them, with the monthly due date.
- Inbox: a preliminary statement that needs an authorization is an inbox item for the people who can authorize. Its due date is worked out from the entries on it: 10 working days after entry (19 CFR 24.25(c)(3)), for daily and periodic daily alike, since the periodic daily RM also presents the summaries (71 FR 3316, step c). The periodic monthly statement needs no RM; for ACH Credit payers the app only reminds that their bank must settle it by the 15th working day. Critical on the last working day. A rejected authorization is critical. A final statement missing 4 working days after acceptance is a warning.

### Authorizing

- Who: an owner, admin, or a person the org names as able to authorize CBP payments (new permission, off by default). Licence holder rule of filing approval applies on top when the org uses it.
- What they see before they press the button: statement number, kind, amount (CBP's preliminary total, read-only), payer, method, PUN masked, and the dry run: the exact PT record that would go.
- The amount is never typed. It is CBP's preliminary total (Q4 pos 25-35). A blank Q4 is "no amount" and refused, never $0. The leading digit is dropped for the 10N PT field only when it is 0; otherwise refused. The app also adds up the entries by the pay and AD/CVD indicators and refuses when that sum differs from Q4.
- A statement changed after it was printed (Q7, or an SU answered by SQ H3) waits for CBP's new total. The app never works out a total itself.
- One authorization per statement in QUEUED, SENT, UNKNOWN or ACCEPTED (unique index). Sending reuses `transmitNative` (claim, audit, off-site copy, one send at a time, unanswered alerts); inside the claim transaction the statement version and amount are checked again against the dry run.
- An UNKNOWN send is never retried blindly: it is settled from CBP's PZ or by staff, as for every other filing.
- A PZ is matched by our correlation tag and the E0 occurrence position, and the echoed statement number, PUN and amount (E0 pos 26-57) must equal what was sent. Statement number alone never settles it.
- Negate: offered only on the day CBP accepted it, with the cut-off time shown (Open Q8), and with a warning that the payment deadline does not move.
- Never automatic. No scheduled or bulk authorization in v1.

### Refunds

No ABI transaction carries refunds. CBP pays refunds by ACH Refund to the party set up for it. The app records whether the broker says ACH Refund is set up for the client and, when a refund goes to someone else, whether a Form 4811 is on file (see Who sets up what). Nothing else.

### What we never store

Bank account numbers, routing numbers, bank names tied to a CBP payer, account holder names, Pay.gov or ACE portal credentials, copies of Form 400 or of a voided check. The documents feature refuses a file it recognizes as one of these (by name, by type picked, or by document extraction finding a routing and account number), and such a file is never sent to document extraction's AI model. Anything that slips through, staff delete. The PUN is the only payment identifier we keep.

### Dry run

Every authorization starts as a dry run: the PT record, the B-record with application RM, and the totals it was built from, shown on screen and stored with status DRY_RUN. Nothing leaves. This is how CERT and production go in until the founder says go.

## Certification and testing path

1. Get CBP's answers to Q1-Q4: which applications to test, what CERT returns, a test PUN.
2. On staging, with `CBP_STATEMENTS=staff`: read the PF and MS messages CERT already sent during ABI certification, match them, show them.
3. Dry runs only, against those CERT statements.
4. On the go: one RM in CERT for one statement. Expect PZ. A final statement may never come in CERT (Open Q2).
5. Then SU, if CBP wants it tested.
6. Production: the first customer, after its own enrollment is done and the founder says go.

## Tasks (small PRs to staging, all behind `CBP_STATEMENTS`, default off)

1. Statement record layouts and parser (PF, MS), tests against the chapter's own examples and synthetic messages built from the layouts. A real CERT message is used only in a local test, never committed. No schema.
2. PZ parser, tests.
3. Tables and inbound matching: PF and MS stored and linked; held when not one org. PZ links to an authorization, so it comes with task 6. The staff view comes with task 4.
4. Entry page and Statements page (read only).
5. Client and org fields (method, PMS, branch, refund), PUN masked in the client API and encrypted at rest, wizard suggestions and refusals, including no statement types under our filer codes.
6. Dry-run authorization: build the PT record, show it, store DRY_RUN. No send route.
7. Send and negate RM behind `CBP_ACH_SEND`, inbox items and alerts. Merged, left off until the go.
8. SU statement update, if CBP's answer asks for it.

## Commands

- Server tests: `cd server && ./node_modules/.bin/vitest run src/abi-engine src/services/cbp`
- Server typecheck: `cd server && ./node_modules/.bin/tsc --noEmit -p tsconfig.build.json`
- Frontend typecheck: `./node_modules/.bin/tsc --noEmit -p tsconfig.app.json`

## Boundaries

- Always: failing test first; parsers never throw; amounts in integer cents; PUN masked in every read path; staging first; switch off by default.
- Ask first: the schema changes above; the new permission; any send to CBP, CERT included.
- Never: store bank details; let anyone type the amount; authorize without a named person pressing the button; send to CBP without the founder's go; show one org's statement to another; put real customer statements or PUNs in fixtures; mix this with Stripe billing.

## Open questions for CBP

Not settled by any public source.

1. Which of RM, PF, MS, SU and MO a software vendor and service center must test in CERT before its filers use them, and how many scenarios.
2. What CERT does: does an RM get a PZ, is a final statement generated, is there a test PUN? CBP says the v9 single pay and PSC payments can be tested in CERT (CSMS #65176353).
3. May a service center transmit RM for statements of entries it transmitted under a broker's filer code? The ACH page says only "the filer who originally transmitted the entries".
4. How 24.25(b)(2)'s "necessary software" finding is made, and whether it needs anything from the vendor when a filer applies.
5. How a broker gives the written notice to use statement processing today (24.25(b)(1)): which office, which form.
6. CBP's ACH company id for statement debits, for payers whose banks filter debits.
7. ACH Debit set-up time: Form 400 says 10 business days, cbp.gov says 15.
8. The exact end-of-day cut-off for a negation, in Eastern time.
9. Production date for PT payment types 04 (single pay) and 05 (PSC).
10. Whether a statement can ever reach us for a filer code that is not the customer's own (we refuse statement payment under ours).

## Decisions needed

- **D1. Sending RM is within "we never move money".** The debit is CBP's, from the payer's bank, for CBP's own amount, on an authorization a named person at the customer gives in the app. Recommendation: yes, under the rules in "Authorizing": never automatic, never a typed amount, never without that person.
- **D2. Who may authorize.** Recommendation: owners and admins, plus people the org names, off by default. Filing approval rules apply on top.
- **D3. Scope of v1.** Recommendation: read PF and MS; authorize daily and periodic daily statements (PT 01, 02) by ACH Debit, and $0 or periodic authorizations for ACH Credit payers. Later: single pay and PSC by ACH (04, 05), SU, MO.
- **D4. Bring the current ACH Debit chapter (v9, Apr 17 2025) into `docs/abi-engine/specs/statements/`.** The repo has rev 6 (Sep 2019). It is a public CBP PDF. Recommendation: yes, before task 6.
- **D5. Print date suggestion.** Recommendation: 7th working day after the expected entry date, shown as a suggestion only.
- **D6. Two switches.** `CBP_STATEMENTS` for everything a user sees, `CBP_ACH_SEND` for the send itself. Recommendation: yes.
- **D7. No statements under our filer code.** Entries filed under S7P can only be single pay (type 1). A customer who wants statements needs its own filer code. Recommendation: yes; it is what keeps Sigma from becoming a payer.
- **D8. Open question 3 stays in the public spec.** It shows that we file for brokers as a service center, which our CBP vendor listing already says. Recommendation: keep.
