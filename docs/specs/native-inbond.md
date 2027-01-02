# Native in-bond: send, track and certify

Status: Phase 1 is built and its CBP testing is finished (Dec 31 2026). Phase 2, which makes it
sellable, is being built. Nothing here may transmit to production until our production profile is
confirmed and `INBOND_PROD_ENABLED` is set on purpose.

Source: ACE ABI CATAIR In-Bond chapter, Amendment 51, April 2026
(https://www.cbp.gov/sites/default/files/2026-04/ace_catair_inbond_51_april_2026_508.pdf); page
references are its INB-n numbers. Regulations: 19 CFR Part 18.

## Objective

A user prepares an in-bond (7512) in MyCargoLens today, the engine validates it and shows the wire
text, and then it stops at READY. This spec closes the loop:

1. **Send** the in-bond (QP add), its later events (WP arrival, export, transfer of liability,
   diversion request) and a cancellation (QP delete) to CBP through our own connection.
2. **Track** what CBP says: the QT and WT verdicts and the NS status notifications, so the filing's
   status follows what CBP holds, never what the user last clicked.
3. **Certify**: give the cert console in-bond scenarios so we can run CBP's test as soon as the
   client rep schedules it.

Users: customs brokers, bonded carriers and forwarders who move cargo in-bond (Phase 2), and our own
staff running the CBP test (Phase 1).

## What exists (reuse, do not rebuild)

| Piece | Where |
|---|---|
| QP/WP builders, QT/WT/NS parsers, MOD-7 check digit, envelope rejects (69 tests) | `server/src/abi-engine/inbond/` |
| `InbondFiling`, `InbondEvent` models; `/api/v1/inbond` CRUD, build-as-validator, events | `server/prisma/schema.prisma`, `server/src/routes/inbond.ts` |
| List, wizard, detail pages, wire preview | `src/pages/Inbond*.tsx`, `src/components/inbond/` |
| Send: row first, then transport; correlation tag; FAILED / UNKNOWN / SENT | `services/cbp/nativeTransmit.ts` |
| Receive: inbound job, dispatcher, tagged and business-key handlers | `services/cbp/inbound*.ts`, `dispatcher.ts`, `transmissionHandlers.ts` |
| Model to copy: ISF native send, lifecycle, exactly-once verdicts | `nativeIsf.ts`, `isfLifecycle.ts`, `isfVerdicts.ts` |
| Who files | `services/cbp/filerIdentity.ts` |
| Rollout switch (`off` / `staff` / `all`) | `services/rollout.ts`, `config/env.ts` |
| Cert scenarios, ISF multi-step scenario 090 as the model | `abi-engine/scenarios/index.ts` |

`CbpTransmission.entityType` already lists `inbond_filing`.

## Design

### Lifecycle

CBP has no amend for in-bonds: "the in-bond must be deleted and re-added providing the corrected
information using the same in-bond number" (In-Bond Process Document v2.1, p.11). So the filing
lifecycle is:

```
DRAFT --build--> READY --send QP A--> TRANSMITTED --QT accept--> AUTHORIZED
                                         |                         |  WP 1/2/3 accepted --> ARRIVED
                                         +--QT reject--> REJECTED  |  WP 5/6/7 accepted --> EXPORTED
                                              (edit, rebuild, resend)  QP D accepted -----> CANCELLED
CANCELLED --reopen--> DRAFT (same in-bond number; CBP allows re-add after delete)
```

- `cbpState`: `NOT_ON_FILE | ON_FILE | DELETED`, `pendingAction`: `ADD | DELETE | EVENT | null`, as
  in ISF. One action in flight at a time.
- Entry type rules (INB-56): 61 IT is complete when arrived; 62 T&E arrives then exports; 63 IE
  only exports. The existing builder already refuses an event the type does not allow.
- Status changes **only on CBP's verdict**. Today `POST /:id/events` sets ARRIVED or EXPORTED the
  moment an event is recorded; that is wrong and is replaced.
- A recorded event is `RECORDED`, then `SENT`, then `ACCEPTED` or `REJECTED`. A diversion request
  (Z) changes the destination only when CBP grants it (NS disposition 3W per CBP's FAQ); a rejected
  diversion leaves the original destination.

### Sending

`services/cbp/nativeInbond.ts`, shaped like `nativeIsf.ts`:

- `transmitInbondAdd(filingId)`, `transmitInbondDelete(filingId)`, `transmitInbondEvent(eventId)`.
- Order: rollout check, environment check, lifecycle check, filer identity, build (422 with field
  issues on failure), atomic claim with the new transmission id, `transmitNative` with application
  `QP` or `WP`, roll back on FAILED, wait on SENT or UNKNOWN.
- **Second notify party**: before building, add our filer as an SNP on every bill in the
  `NNNNXXXNN` form (sender port + filer code), unless already present. Without it CBP sends us no
  NS (INB-29). Max four SNPs per bill; if four are already taken, refuse with a clear message.
- **Filer identity**: one function, `resolveInbondFiler(cfg)`. The client's own filer code, once
  their CBP client rep has approved us for in-bond (P2-4), else refused. S7P does not file in-bonds
  for clients.
- **Rollout and environment**: new switch `INBOND_NATIVE` (`off` / `staff` / `all`, default `off`).
  On top of it, a hard refusal to transmit when the CBP environment is `PROD` unless
  `INBOND_PROD_ENABLED=true`. That second flag is set only once a first client is approved for
  in-bond, and by decision of the founder.
  Mock transport in production keeps returning "not connected", as ISF does.

### Receiving

- `summarizeResponse` learns `QT`, `WT` and `NS` (`services/cbp/responses.ts`), mapping QT95/WT95
  messages and envelope rejects to conditions with record pointers, and returning the in-bond
  number as a key.
- `taggedTransmissionHandler` routes `inbond_filing` and `inbond_event` transmissions to a new
  `applyInbondVerdict` (`services/cbp/inbondVerdicts.ts`): exactly once (claim only while that
  transmission is pending), history row, notification, and status per the lifecycle above.
- NS notifications carry no tag. A new `inbondStatusHandler` matches them by in-bond number to the
  latest non-failed in-bond transmission in that environment and records the disposition on the
  filing (`lastDispositionCode`, `lastDispositionAt`, and a history row). Phase 1 changes no status
  from NS except diversion granted (3W); other dispositions are shown, not acted on. Unmatched NS
  stay in the dispatcher's unmatched list.
- `CbpTransmission` gets an `inbondNumber` column for that match.

### Data model (migration)

`InbondFiling` adds: `cbpState`, `pendingAction`, `lastTransmissionId`, `filerCode`,
`rejectionReason` (JSON text, CBP's words), `submittedAt`, `acceptedAt`, `rejectedAt`,
`cancelledAt`, `arrivedAt`, `exportedAt`, `lastDispositionCode`, `lastDispositionAt`.
`InbondEvent` adds: `transmissionId`, `rejectionReason`, `respondedAt`.
New `InbondStatusHistory` (filing id, status, message, raw summary JSON, actor) mirrors
`FilingStatusHistory`. `CbpTransmission` adds `inbondNumber`. `CertParamsConfig` adds
`inbondCarrierCode`, `inbondBondedCarrierId`, `inbondNumberBase`, `inbondNumberNext`, `inbondFirmsCode`
for scenarios (arrival needs a FIRMS code at destination, INB-55).
All columns nullable or defaulted; no backfill needed (no in-bond has ever been sent).

### API

| Route | Does |
|---|---|
| `POST /api/v1/inbond/:id/transmit` | Send the add. 202 with outcome; 409 lifecycle or filer; 422 data; 503 not connected or switched off |
| `POST /api/v1/inbond/:id/cancel` | Send QP D |
| `POST /api/v1/inbond/:id/reopen` | CANCELLED or REJECTED back to DRAFT |
| `POST /api/v1/inbond/:id/events` | Unchanged input; records only (status `RECORDED`) when native sending is on for the caller. With the switch off it keeps today's local status change, so nothing changes for users until we turn it on |
| `POST /api/v1/inbond/:id/events/:eventId/transmit` | Send that WP event |
| `GET /api/v1/inbond/:id` | Adds history, transmissions and CBP conditions |

### Cert scenarios (Phase 1)

Multi-step scenarios like 090: each Generate reads the attached responses and sends the next step.
They follow CBP's in-bond test list (Dec 15 2026): seven QP-Short adds against seven ocean bills CBP
put on file, then, once CBP has arrived the conveyance, the events below.

| Id | In-bond | Steps |
|---|---|---|
| 091 | 1, IT 61 | add |
| 092 | 2, IE 63 | add → export (5) |
| 093 | 3, T&E 62 | add → arrive (1) → export (5) |
| 094 | 4, T&E 62, full bill | add → arrive by bill (2) → export by bill (6) |
| 095 | 5, T&E 62, full bill | add → arrive by bill (2) → export by bill (6) |
| 096 | 6, T&E 62 | add → divert (Z) → arrive at the new destination (1) → export (5) |
| 097 | 7, T&E 62 | add → transfer liability to a second bonded carrier (A) → arrive (1) → export (5) |
| 098 | none | Client-side reject: bad check digit, refused before sending (evidence only) |

The bills, the carrier and bonded carrier id, the transfer carrier and its bonded id, the port of
unlading, the FIRMS code and its port, and the in-bond number range come from the cert params card (never from
the repository). In-bond numbers are drawn from `inbondNumberBase/Next` with the MOD-7 check digit.
By-bill answers (2, 6) are matched by bill once this in-bond number's add was accepted. Every add
is for the full bill quantity. CBP gives FIRMS codes by port, so the T&E 62s go to the FIRMS code's
port (params card), and in-bond 6 starts at 5301 and is diverted there. The IT goes to 3901 and the
Schedule K foreign port (57035) is ours, since CBP left them open.

### Truck cert scenarios (099 to 105)

CBP's second list: seven QP-Long adds that create their own truck bills
(issuer = the truck SCAC from the params card, bill number `T` + the in-bond
number), under the truck bonded carrier, then a delete of in-bond 1 from
bill 1 (QP10 `B` + QP30 `D`).

| Scenario | In-bond | Type | Steps |
|---|---|---|---|
| 099 | 1 | 61 | add, delete from bill 1 |
| 100 | 2 | 63 | add (several QP71 description lines) |
| 101 to 103 | 3 to 5 | 62 | add |
| 104 | 6 | 61 | add |
| 105 | 7 | 62 | add |

Our choices: a truck (MOT 30, Canada) laden at Toronto (Schedule K 01535)
arriving at Detroit (3801); IT and T&E in-bonds go to the FIRMS code's port
so later arrivals are valid there, and the IE is exported from Detroit. The
truck numbers come from their own 8-digit base on the params card and share
the counter.

### FTZ withdrawal cert scenarios (106 to 111)

CBP's third list: 13 bills over six in-bonds withdrawn from a foreign trade
zone (QP10 position 51 `Y`, always QP-Long with QP72 marks), the bonded
carrier's SCAC as the QP10 carrier (CATAIR lets the zone FIRMS stand in for
it, but CBP gave a carrier), the zone's FIRMS code as the QP20 importing
carrier and QP20 FTZ FIRMS, MOT 30, foreign port of lading 99999. Bills are issued under the zone FIRMS code as `F` +
in-bond number + the bill's place on CBP's list; each bill has its own
container (ISO 6346 check digit) so the container events have one to name.

| Scenario | In-bond | Type | Bills | Steps after the add |
|---|---|---|---|---|
| 106 | 1 | 61 | 1-3 | delete from bill 1 (B), arrive (1) |
| 107 | 2 | 62 | 4-5 | delete whole (D) |
| 108 | 3 | 62 | 6-7 | arrive (1), export (5) |
| 109 | 4 | 62 | 8-9 | arrive by bill 8 (2), export by bill 8 (6), arrive by bill 9 (2), export by container on bill 9 (7). CBP rejects an export dated before its arrival (166), so bill 8 arrives first |
| 110 | 5 | 62 | 10-11 | arrive by container on bill 10 (3), divert (Z), arrive at the new destination (1) |
| 111 | 6 | 63 | 12-13 | export by container on bill 12 (7) |

The 61 and 62s go to the FIRMS port used for arrivals; in-bond 5 is
diverted to the warehouse port and arrives under the warehouse FIRMS code;
the IE leaves from the zone port. No conveyance arrival is needed.

Each container's description goes over several QP71 lines, as on the
paper 7512: the first line carries the container total, and later lines
embed their own counts (QP71 Note 1). Each bill also carries a QP33 `CR`
shipment reference.

### Rail sub-leg cert scenarios (112 to 118)

CBP's fourth list: seven rail bills already arrived at their in-bond
destination on a paperless `V` in-bond. Each add is a QP-Short subsequent
in-bond: QP10, QP30 carrying the prior in-bond number (positions 57-68), and
QP32. There is no QP20, because a QP-Short sends it for Air only. The rail
bills with their prior in-bonds, carriers, bonded ids, the four notify
parties for sub-leg 3 and bill 5's container all come from the params card.

| Scenario | Sub-leg | Type | Steps after the add |
|---|---|---|---|
| 112 | 1 | 61 | delete from the bill (QP B) |
| 113 | 2 | 63 | export (5) |
| 114 | 3 | 62 | four QP32 notify parties; arrive (1), export (5) |
| 115 | 4 | 62 | full bill; arrive by bill (2), export by bill (6) |
| 116 | 5 | 62 | full bill; arrive by bill (2), export by container (7) |
| 117 | 6 | 62 | divert (Z), arrive at the new destination (1), export (5) |
| 118 | 7 | 62 | transfer liability (A), arrive (1), export (5) |

### Client QP33 references and multi-line descriptions

The wizard lets clients type the full paper-7512 description as several
QP71 lines, add QP72 marks (mandatory on QP-Long bills) and add QP33
reference identifiers on any bill. For example, a warehouse or zone
withdrawal can carry its shipment reference, and a move to the southern
border for export can carry the Mexican Pedimento (`FEN`). The builder
refuses a FEN that is not exactly 15 digits (QP33 Note 2). The previous
in-bond number field accepts the `V` paperless format.

### UI (Phase 1, kept small)

Detail page: a **Send to CBP** button on READY (and on REJECTED after rebuild), **Cancel at CBP** on
AUTHORIZED, **Reopen** on CANCELLED or REJECTED, a send button on each recorded event, CBP's
conditions shown on rejection in CBP's words, and a history list. The "transport pending" notice is
replaced by the real state. Behind the same switch; with the switch off the page stays as it is.

## Phase 2 (for clients, after certification)

CBP finished our in-bond testing on Dec 31 2026. Phase 2 is what a client needs before filing for
real. Order: event time fix, deadlines, printable 7512, bond permission. Then, each needing a
decision or real CBP data first: billing per in-bond, public API and webhooks, hazmat, volume and
the air flag on events in the wizard, and NS dispositions that should change status.

### P2-0 Event date and time are New York time

The certified test runs sent WP20 dates in New York time; the client route sent UTC, so an event
on a U.S. evening carried the next day's date. One helper gives both the same clock.

### P2-1 Deadlines and reminders

One pure function, `inbondDeadline(filing, now)`, gives the next deadline of an in-bond, or none:

| Kind | When | Last day on time | Source |
|---|---|---|---|
| `REPORT` | an event is recorded and CBP has not accepted it | 2 business days after it happened | 19 CFR 18.1(h), 18.1(j), 18.7(a)(3), 18.20(g), 18.25(f) |
| `TRANSIT` | 61 or 62, authorized, not arrived | 30 calendar days after CBP first authorized it | 18.1(i)(1) |
| `EXPORT` | 62 arrived, not exported | 15 calendar days after the last accepted arrival | 18.7(a)(2), 18.20(f) |
| `EXPORT` | 63 authorized, not exported | 15 calendar days after CBP first authorized it | 18.25(c) |
| `ENTRY` | 61 arrived | 15 calendar days after the last accepted arrival | 18.1(k), 18.12 |

The nearest one wins. Once a report is late, the next step takes over from 7 days before it is due: an
event recorded by mistake is never sent, and must not hide the arrival. Choices, all on the early side:

- The law starts the transit clock at the later of the conveyance's arrival and CBP's
  authorization, and the 63 clock at arrival. We never learn the real arrival at the first port,
  so we count from the authorization and say so. A correction (delete, reopen, resend) does not
  start it again, nor does a diversion (18.5(b)).
- A barge has 60 days. We do not know the in-bond conveyance, so we use 30 and say so.
- A pipeline (import mode 70) has no transit limit: none is shown.
- A business day is Monday to Friday without federal holidays (19 CFR 101.1). Days are Eastern.
- We do not know whether the goods of an arrived 61 were entered, so `ENTRY` is told before the
  day and on it, never after.

Reminders: one notice per organization a day at most, at 7, 3, 1 and 0 calendar days left
(`REPORT`: on every business day it is open), then each business day while late, for 30 days. Nobody
is told about an in-bond with an action waiting for CBP. No switch: only an in-bond that CBP
accepted, or an event on it, has a deadline.

### P2-2 Printable CBP Form 7512

`GET /api/v1/inbond/:id/pdf`. The in-bond's data on CBP's own form (06/25), front and back. The form
says private printing is allowed when it "conforms to the official form in size, wording
arrangement, and quality and color of paper", so its two pages are the background (300 dpi, from the
file on cbp.gov) and we only add data. INB-8 asks for "QP IN-BOND AUTHORIZED" in the description
area:

- printed only when CBP's production system has the in-bond on file and no cancellation is waiting;
- accepted by the test system: "TEST ONLY, NOT AUTHORIZED";
- anything else: "NOT AUTHORIZED BY CBP". A cancelled in-bond has no PDF (409).

A box we hold no data for stays empty, to fill in by hand; nothing is guessed. Weight is converted
to pounds. Goods that do not fit continue on another sheet with the same header.

### P2-3 Permission to use another party's bond

A filer using another party's bond needs its written authorization (In-Bond Process Document p.7;
18.1(h) for updates). An organization records it per bonded carrier: who gave it, when, until when,
and the document. An in-bond whose bonded carrier has none shows a warning, never a block.

- One live record per company and bonded carrier, matched on the letters and digits of its number.
  Every in-bond with that carrier shows it. It is added from the in-bond page.
- A company can say that the bond is its own, so it is not warned for ever.
- Its last day still counts. After that the warning is back. No reminder.
- Nothing is erased: a removed record and its files are hidden. Each step is in the history of the
  in-bond where it was done, with only the last four of the carrier's number.
- Not covered: the carrier that takes over liability in a transfer or a diversion event.

### P2-4 In-bond approval per client

CBP approves each client for in-bond separately from entries and ISF, on a letter of intent from
that client to its own client rep. One date for both would let a client approved only for entries
send an in-bond.

- `OrgCbpConfig.inbondApprovedAt`, set and cleared by our staff in /admin, in the company's history.
  Empty for everyone at first: no approval is taken over from the entries date.
- An in-bond needs this date and the client's filer code. It does not need the entries date, and
  this date gives nothing for entries, ISF or air.
- Without it a send is refused with `INBOND_NOT_APPROVED`, which points to Settings. Only the in-bond itself
  is checked: one already on file can still be cancelled, arrived and exported if the date is removed.
- Another filer code starts without the approval.
- Settings, CBP identity, shows both approvals and the steps for the letter. The in-bond part shows
  only to who sees in-bond sending (`INBOND_NATIVE`).

### Phase 2 tasks

- [x] **T1 Event clock** (S): `abi-engine/inbond/eventClock.ts`, used by the scenarios and
  `routes/inbond.ts`. Done when an event at 21:00 in New York carries that day's date.
- [x] **T2 Deadline rule** (S): `services/cbp/inbondDeadline.ts`. Done when each row and choice
  above has a test.
- [x] **T3 Reminders** (M): migration, `inbondReminders.ts`, job, notification kind. Done when the
  database test hears each step once.
- [x] **T4 Shown** (M): deadline on the detail page and the list.
- [ ] *Checkpoint: server and frontend tests and typechecks pass.*
- [x] **T5 Form renderer** (M): `services/form7512.ts` and its background images. Done when every
  authorization wording above has a test and the printed pages were looked at.
- [x] **T6 Route and button** (S).
- [ ] *Checkpoint: review, then a pull request to staging.*
- [x] **T7 Bond permission** (M): own pull request.
- [x] **T8 In-bond approval per client** (M): own pull request.

## Commands

```bash
cd server && npx vitest run src/abi-engine/__tests__/inbond.test.ts src/services/cbp/__tests__
cd server && npx tsc --noEmit -p tsconfig.build.json
cd server && npx prisma migrate dev --create-only --name add_inbond_native   # migration file only
npx tsc --noEmit -p tsconfig.app.json
npx vitest run src
```

## Testing strategy

Vitest, the same layers as ISF:

- Pure lifecycle (`inbondLifecycle.test.ts`): every transition, including duplicate and late
  responses changing nothing, and FAILED rolling back.
- Verdicts (`inbondVerdicts.test.ts`) with a mocked Prisma, as `isfVerdicts.test.ts` does:
  exactly once, rejection detail kept, notification fired once.
- Responses (`responses.test.ts`): QT accept, QT reject with QT95 pointers, WT accept/reject, NS
  with an NS10 header, envelope reject. Fixtures built from chapter layouts with the existing
  record defs, since the chapter prints no sample responses.
- Send (`nativeInbond.test.ts`): switch off, PROD refused, SNP added once, filer refusal, 422 issues,
  claim race, FAILED rollback.
- Scenarios (`inbondScenario.test.ts`): each step follows from the previous response.
- Frontend: detail page buttons per status.

## Boundaries

- **Always**: status follows CBP's verdict only; one action in flight; every send has a transmission
  row before it leaves; staging first (feature branch → `staging` → staging.mycargolens.com).
- **Ask first**: the migration above (it is in this spec for that reason); turning `INBOND_NATIVE`
  on anywhere; anything that would let in-bond reach production.
- **Never**: transmit in-bond to the production environment before the client is approved for
  in-bond there; claim in-bond is certified in product or marketing copy; route in-bond through any
  third-party gateway.

## Success criteria (Phase 1)

1. On staging with `INBOND_NATIVE=staff`, a staff user sends an in-bond add to CERT and the filing
   moves to AUTHORIZED or REJECTED from CBP's QT, with CBP's messages shown on rejection.
2. An arrival or export event sent from the detail page moves the filing only when CBP's WT accepts.
3. Cancel sends QP D and the filing is CANCELLED only on acceptance; reopen allows a corrected resend
   under the same number.
4. An NS for that in-bond is matched and shown on the filing.
5. Scenarios 091 to 097 generate the right next step from attached responses, following CBP's test list.
6. With the switch off, nothing about the current in-bond pages changes. With `CBP_ENVIRONMENT=PROD`
   and no `INBOND_PROD_ENABLED`, every in-bond send is refused.
7. Server and frontend typechecks pass with the explicit configs; all tests pass.

## Open questions

1. Whose filer code goes on a client's QP. Answered: the client's own (P2-4).
2. CERT test data: bill on file, bonded carrier, in-bond number range (question 3). Scenarios read
   them from the params card, so no code change when CBP answers.
3. Which NS dispositions should change filing status. Phase 1 acts only on 3W.
4. Whether CBP wants an in-bond test beyond the steps in 091 to 096.

## Plan and tasks (Phase 1)

Foundation first, in order (each later task depends on it); then the three parallel tracks.

| # | Task | Files (main) | Verify |
|---|---|---|---|
| T1 | Migration + Prisma models | `schema.prisma`, new migration | `prisma validate`, server typecheck |
| T2 | Lifecycle (pure) | `services/cbp/inbondLifecycle.ts` + test | lifecycle tests |
| T3 | QT / WT / NS in `summarizeResponse` | `responses.ts` + test | responses tests |
| T4 | Send path + filer + SNP + switches | `nativeInbond.ts`, `filerIdentity.ts`, `config/env.ts` + test | nativeInbond tests |
| T5 | Verdicts + NS handler + dispatcher wiring | `inbondVerdicts.ts`, `transmissionHandlers.ts`, `inboundJob.ts` + tests | verdict and handler tests |
| T6 | Routes: transmit, cancel, reopen, event transmit; events record-only | `routes/inbond.ts` + test | route tests, typecheck |
| T7 | Cert scenarios 091 to 097 + params card fields | `scenarios/index.ts`, cert params route/UI | scenario tests |
| T8 | Detail page: buttons, conditions, history | `src/pages/InbondDetailPage.tsx`, `src/hooks/useInbond.ts` | frontend tests, app typecheck, browser check on staging |

T1 to T5 are sequential. T6, T7 and T8 can run in parallel once T5 lands (T8 needs T6's API shape,
which this spec fixes). Checkpoint after T5: full server suite green before any route or UI work.
Deploy: merge to `staging`, keep `INBOND_NATIVE=off`, then set `staff` on staging with your go and
send one CERT add (needs CBP's test data or the QP-Long scenario).
