# Spec: ACE Air Manifest (Air AMS), house air waybills, native

Status: building (Dec 16 2026). Staff-only behind `AIR_AMS_NATIVE`. Not certified by CBP:
nothing in product or marketing copy may claim a live Air AMS connection.

## Objective

Let a customs-broker client file **house air waybills** to ACE Air Manifest through our native
engine, as MyCargoLens acting as Software Vendor and Service Center. Each client files under its
own ABI filer code; in ACE Air it is identified as `BCBP` + its 3-character filer code
(Line Identifiers, AGT Note 3; Overview, "Freight Forwarder"). Our engine must be ready to run
CBP's certification test the moment CBP gives us test queues and an originator code.

Who may file (19 CFR 122.48a(c)(1)(i)): an ABI filer, importer or its customs broker. S7P is a
service-center code, so we never file house bills in our own name.

In scope:

| Direction | Message | Purpose |
|---|---|---|
| to CBP | FRI | Report a house air waybill (no active record in ACE yet) |
| to CBP | FRC | Amend it (RFA line with an amendment code is mandatory) |
| to CBP | FRX | Cancel it (RFA mandatory) |
| to CBP | FSQ | Query its status (codes 01 to 06); mandatory for every new participant (Requirements, stage 1) |
| from CBP | FSN | Disposition on the bill (CSN action code, e.g. 1C, 1H, 1I) |
| from CBP | FSI | Same, information copy to a party that is not the custodian |
| from CBP | FER | Error report; first error `000` means the whole message was rejected |
| from CBP | FSC | Answer to FSQ, and unsolicited FSC/10 when the carrier's master links our house |

Out of scope at first: master air waybills, FDM, express FXI/FXC/FXX, ASN status from trade.
CBP has since told us a service center must program and test every Air manifest transmission,
not house bills alone, so the engine now builds all of them (see "All Air manifest import
transmissions" below). Still out of scope: ACAS, the air export manifest, Cargo-XML.

## Sources (build from these, never from memory)

All CBP, CAMIR-Air, from https://www.cbp.gov/trade/automated/technical/ace-import-manifest-documentation

| Doc | Version | Used for |
|---|---|---|
| AIR AMS Requirements | Dec 16 2013 | Five stages; FSQ/FSC mandatory |
| Overview | Nov 2016 | Roles; `BCBP` + filer code |
| Message Overview | Nov 2016 | CRLF line end, `/` delimiter, sanitise `/` in free text |
| Message Types, Amendment 2.0 | Nov 2016 | Line order per message |
| Message Line Identifiers | Feb 23 2026 | Every field, length and class |
| Appendix A Codes | Aug 12 2025 | Amendment, disposition, error codes; CBP domestic airports |
| Appendix B Message Examples v1.3 | June 10 2026 | Golden test fixtures |
| Appendix D Header Data | June 2014 | Type-B envelope; CBP address per environment |
| 19 CFR 122.48a | eCFR, Dec 10 2026 | (b) time frames; (d)(2) house data elements |

## Messages and line identifiers

Line order is fixed (Message Types). `C` = conditional, `O` = optional to create but needed for
FSN dispositions (Message Overview).

| Message | Lines, in order |
|---|---|
| FRI | SMI, CCL (C), AWB, WBL, ARR (C), SHP, CNE, TRN (C), CSD (C), FDA (C) |
| FRC | as FRI without AGT, then RFA (M) |
| FRX | SMI, CCL (C), AWB, ARR (C), RFA (M) |
| FSQ | SMI, CCL (C, omitted by house filers), AWB (FSQ form: `-HAWB` or `-part`), FSQ/nn |
| FSN, FSI | SMI, CCL, AWB, ARR (short form), CSN/... |
| FER | SMI, ERF, AWB, ERR/nnn text (repeated) |
| FSC | SMI, CCL (C), AWB, ARR (C), FSC/nn, then TXT, WBL, ARR, TRN by answer code |

Field rules we enforce before sending (each maps to a CBP error code we would otherwise get):

| Line | Rule | Source |
|---|---|---|
| AWB | prefix 3 (IATA `NNN`, or ICAO `AAA`, or legacy `ANN`), `-`, serial 8N, `-`, HAWB 1 to 12 alphanumeric | MLI-5; errors 023 to 025 |
| AWB | HAWB may not be the single letter `M` (read as the consolidation identifier) | Appendix A error 025 note |
| AWB | mod-7 check digit on IATA numeric prefixes: **warning, not an error**. ACE does not validate it unless the AWB is used as an in-bond number, and CBP's own Appendix B examples carry non-mod-7 serials | Appendix A error 024 note |
| CCL | 3A US airport + 2 to 3 AN carrier; house filers may omit, but every amendment after FSC/10 must carry the carrier's CCL | MLI-4 Note 1 |
| WBL | origin 3A; shipment code `T`; pieces 1 to 5N, > 0; weight code K or L; weight 1 to 7 numeric incl. decimals, > 0; description 1 to 35, up to 13 continuation lines; `/` replaced by space | MLI-9; errors 131 to 134 |
| WBL | no permit-to-proceed destination from a house filer unless CBP sent it on FSC/10 | Appendix B, house FRI note |
| ARR | carrier 2 to 3 AN, not a 2-character code ending in a digit; flight `NNN`, `NNNA`, `NNNN` or `NNNNA`; date `DDMON` | MLI-11 |
| SHP, CNE | name 1 to 35; street 1 to 35; city 1 to 17; state 1 to 9; ISO country 2A; postal 1 to 9; phone 1 to 14 | MLI-16, 17; errors 151 to 167 |
| SHP | must be a foreign address and not a carrier or forwarder | 122.48a(d)(2)(vi) (checked: country is not US) |
| TRN | destination 3A or `000`; `-` D, I or R; onward carrier or bonded carrier id; premises (FIRMS 4AN) or in-bond number 9N with mod-7; house in-bond requires the 9-digit number | MLI-18, Notes 2 to 6 |
| CSD | origin 2A; value and ISO currency; HTS 6 to 10N, required when CSD is sent for a non-express bill | MLI-19 Notes 1 to 3 |
| RFA | amendment code 2N from Appendix A (01 to 21); explanation 1 to 20 | MLI-21 |
| all | characters limited to IATA Cargo-IMP safe set; `/` stripped from free text | Message Overview |

House data elements required by 19 CFR 122.48a(d)(2), all mandatory for us to send: MAWB and
HAWB, foreign airport of origin, cargo description (or 6-digit HTS), total quantity in smallest
external packing unit, total weight, shipper name and address, consignee name and address, and
in-bond information when it applies. FRI therefore always carries SHP and CNE even though CAMIR
marks them `O`.

Deadline (shown in the app, not enforced by the engine): wheels-up for flights from North
America, Central America, South America north of the Equator, the Caribbean and Bermuda;
otherwise 4 hours before arrival (122.48a(b)).

## All Air manifest import transmissions (engine, Dec 21 2026)

Builders in `server/src/abi-engine/airAms/builder.ts`, golden-tested against every Appendix B
example in `__tests__/airAmsCarrierExpress.test.ts`. The house builders (`buildFri`, `buildFrc`,
`buildFrx`, `buildFsq`) are unchanged and their output byte-identical.

| Builder | Messages | Rules beyond the house set |
|---|---|---|
| `buildWaybillReport(smi, input)` | FRI, FRC, FXI, FXC for `level` house, simple or master | simple and master: no house number, CCL and ARR mandatory (carrier), AGT allowed (MLI-15), `-M` on a master, in-bond may default to an IATA AWB number (TRN Note 6), CSD without HTS warned not refused (B-8 prints it so); split part needs `-A/B{pieces}/{K|L}{weight}` on ARR, fewer pieces than the bill (MLI-11) |
| | FXI, FXC | CED on an express house only (MLI-14): entry types 11, 86, 87, 91 to 94, number for 11/86/92, `CED/000` on an FXC; HTS 8 or 10 digits, required for 11/92 (CSD Notes 1-2); non-USD value and missing CSD warned (186, 188) |
| `buildWaybillCancel(smi, input)` | FRX, FXX | short ARR (no boarded quantity); split part cancelled by its part reference (B-12) |
| `buildFdm(input, now)` | FDM | `DEP/{carrier}{flight}/{sched arrival}/{liftoff date}{HHMM GMT}[/{actual carrier}{flight}]`; carrier is always an input, liftoff never in the future (DEP Note 1); key `FDM-{carrier}{flight}-{date}` because a rejecting FER names the flight, not an AWB |
| `buildTradeFsn(input)` | FSN with ASN 3, 4 or 7 | CCL, AWB, short ARR, `ASN{code}{explanation}` (MLI-25 lists no separator) |
| `buildFsq` | FSQ/06 | master number only; CBP answers with one FSC/10 per house |

Where CBP's Appendix B breaks its own field rules, the builder follows the Line Identifiers and
the test rebuilds the example with that one field corrected: FRX on B-11 has LHR as the U.S.
cargo control airport (refused, 020); FXC on B-10 has an 11-digit HTS (refused, 183).

Open questions for CBP: AGT on FRC and FXI/FXC (the Line Identifiers allow it, the Message Types
tables do not list it; we place it after ARR); whether an ASN explanation follows the code with no
separator; a test carrier code for FDM and simple/master scenarios.

## CERT console (staff, Dec 21 2026)

For CBP's certification test of every transmission: `/air-manifest/cert` (app) and
`/api/v1/air-manifest/cert` (`POST /preview`, `POST /send`, `GET /`). Platform admins only, 404
outside the `AIR_AMS_NATIVE` rollout. CERT only: a server whose CBP environment is PROD answers
409 `AIR_AMS_CERT_ONLY` whatever `AIR_AMS_PROD_ENABLED` says. A message is sent under the Air AMS
originator set on our own organization in /admin CBP setup (CBP's test originator), with filer
S7P, as a `CbpTransmission` of entity type `air_cert_message` and no bill behind it; CBP's answers
settle that transmission and stay on the inbound row. Templates are the Appendix B examples. No
product screen for carriers, deconsolidators or express operators.

Matching (airAmsVerdicts.ts) now also covers: simple and master bills on `PPP-SSSSSSSS`; an FER
that rejects an FDM (AWB `000-YYYYMMDD-flight`) on the flight in its ERF line,
`FDM-{carrier}{flight}-{date}`; each FSC/10 answering an FSQ/06 on the FSQ sent for its master;
FER on FXI/FXC/FXX, trade FSN and FDM.

## Envelope and codec

Type-B, Appendix D. Outbound, starting at position 1:

```
CR LF SOH <CBP address> CR LF . <our 7-character originator> <space> CR LF STX <message> CR LF ETX
```

Inbound: `CR LF SOH QK <space> <originator> CR LF . <CBP address> <space> DDHHMMSS CR LF STX <message> CR LF ETX`.
The CBP address is the one published per environment (certification and production differ);
it is derived from `CBP_ENVIRONMENT`. The originator is assigned by CBP per client and service
center, so it is per-org config (`OrgCbpConfig.airAmsOriginator`), never code.

Codec (`server/src/abi-engine/airAms/codec.ts`) is separate from the 80-column CATAIR codec:
variable-length slash-delimited lines, CRLF, continuation lines that start with `/`, and an
unwrapper that tolerates LF-only and missing control characters (the MQ layer may convert).

## Data model

New table `air_house_waybills` (`AirHouseWaybill`), one row per house bill per org:

- keys: `orgId`, `mawbPrefix` (3), `mawbSerial` (8), `hawbNumber` (12); unique per org on the three
- carrier detail as known: `cclAirport`, `cclCarrier`, `importingCarrier`, `flightNumber`,
  `scheduledArrival` (date); all optional for house filers until FSC/10 supplies them
- `originAirport`, `pieces`, `weightCode`, `weight` (decimal as string), `description` (up to 14 x 35)
- `shipper`, `consignee`: JSON {name, street, city, state, country, postal, phone}
- `transfer` (JSON, TRN), `shipmentDescription` (JSON, CSD), `fdaIndicator`
- `status`: DRAFT, SENDING, SENT, ON_FILE, WARNINGS, REJECTED, CANCEL_SENT, CANCELLED
- `lastTransmissionId`, `lastDisposition`, `lastErrors` (JSON)

New table `air_waybill_events`: every FSN, FSI, FER and FSC that matched a bill (kind, code,
pieces, CBP time, entry type and number, remarks, raw text), so the app can show the timeline.

`OrgCbpConfig` gains `airAmsOriginator` (7, nullable).

`CbpTransmission` and `CbpInboundMessage` are reused. Additive changes only: `application` widened
from 2 to 3 characters (it stores the SMI: FRI, FRC, FRX, FSQ, FSN ...), and a nullable, indexed
`awbKey` (`PPP-SSSSSSSS-HAWB`). `userDataTag` stays unique and is still generated, but CAMIR-Air
has no echo field, so air responses are correlated by `awbKey`, not by tag.

## Queue and transport

- `server/mq-bridge/index.js` gets a second business queue pair, `channel: "air"` on `/send`,
  `/browse`, `/ack` and `/health`. Queue names come only from `MQ_AIR_SEND_QUEUE` and
  `MQ_AIR_RECEIVE_QUEUE`; unset means air routes answer 503 and ABI is untouched. Air messages
  travel as raw text (the whole Type-B message, CRLF kept), not as 80-column lines.
- Air either shares the ABI connection (set the two air queues on the existing bridge) or has its
  own: a second bridge with only the air queues (`mq-bridge-air` in the compose file, profile
  `mqipt-air`) and `MQIPT_AIR_BRIDGE_URL` on the server. Both need the same queue manager per
  environment as ABI, so the environment guard applies. If CBP puts air on another queue manager,
  `envCheck.js` and `services/cbp/environment.ts` have to learn it first; until then both refuse.
- Server: `MqiptTransport` takes a channel; `cbpAirTransport` is the guarded air instance.
  `processInbound` pulls the air receive queue after the ABI queue when air is configured; air
  rows are stored with `application` = SMI and no tag.
- Outbound uses `transmitNative` (QUEUED before send; FAILED vs UNKNOWN classification), so a
  blind resend can never file twice.
- Correlation and status (`airAms/status.ts`, `services/cbp/airAmsVerdicts.ts`):
  - FER with first error `000`: REJECTED (nothing was accepted); other FER: WARNINGS (accepted)
  - FER `999`: the FSQ was rejected; the bill does not change
  - FSC/10 or FSN/FSI on the bill: ON_FILE; FSC/10 also stores CCL and ARR from the carrier
  - FSC 00 or 01 after an FRX: CANCELLED
  - no positive acknowledgement exists in CAMIR-Air: a SENT bill with no FER is presumed accepted
  - match key: the AWB line, `PPP-SSSSSSSS-HAWB`, to the latest non-FAILED air transmission in
    the same environment

## Feature flag

`AIR_AMS_NATIVE` = off | staff | all (default off). `AIR_AMS_PROD_ENABLED` = false until CBP
certifies us; while false nothing air reaches the production environment. Both follow the
in-bond pattern (`seesRollout`).

## App

- Entry wizard Step 4 speaks air when MOT is 40 or 41: Master AWB and House AWB, IATA carrier
  code, AWB format hints, and input normalised (no spaces or hyphens). Validation asks for an
  11-character master AWB and a 2-character IATA code. Ocean labels stay for every other mode.
  The 7501 manifest has no flight field, so none is added here.
- House AWB page (`/air-manifest`, under the platform-admin routes while the flag is staff;
  linked from /admin): list and search, create or edit a house bill (a draft saves half-keyed),
  the engine's issues with their CBP error codes, the exact CAMIR-Air text, send FRI, amend (FRC
  with a reason), cancel (FRX), query (FSQ), and the FSN/FER/FSC history.
- API: `/api/v1/air-manifest` (list, create, get with preview and allowed actions, patch, delete
  drafts only, `POST /:id/send` with `{action, amendment?, fsqCode?}`). Every route answers 404
  outside the rollout. The AWB pair is locked once ACE holds a record.

## Implementation status (PR to staging, Dec 16 2026)

Built and tested: codec, builders, parsers, status map (golden-tested against Appendix B); the
bridge's air queue pair; schema and migration; inbound pull, dispatch scope and verdicts; send
service; routes; Step 4 air labels; the house AWB page. Checked in a browser against a local
server on the mock transport: draft with issues, edit, FRI preview and send, then a CBP-style FSN
inserted on the inbound table moved the bill to ON_FILE with its 1C disposition, and the FRC
preview picked up the carrier's CCL and ARR.

Added after the first PR:
- Per-client originator: platform admins set `OrgCbpConfig.airAmsOriginator` in the /admin CBP
  setup dialog (7 letters/digits, unique across orgs: migration `zm_air_ams_originator_unique`).
  The send uses the org's own originator on the Type-B envelope and refuses with
  `AIR_AMS_NOT_CONFIGURED` before it claims, builds or sends anything when it is missing.
- Plan capability `AIR_MANIFEST` on the admin-assigned plans (ISF + Entry, Enterprise), like
  `IN_BOND`. Order of gates: AIR_AMS_NATIVE (404 outside the rollout), then the capability
  (402 no plan, 403 not in plan). The app route sits behind `CapabilityGate` as well.

Not built yet:
- The FSQ/06 house list for a master and the agent (AGT) line: out of house-filer scope for now.

## What is blocked on CBP

1. CERT Air AMS queue names, and whether they go on our existing ABI channel and ISA.
2. A test originator code (7 characters) and the per-client originator pattern.
3. The certification test script or scenario list for a service center filing houses for brokers.
4. Confirmation that the CAMIR-Air documents above are current, and whether air manifest
   modernization (CSMS #69990667) changes them before we test.
5. Which filer code to use as the house filer in CERT (`BCBP` + which code).
6. A CERT carrier master air waybill to link our test houses to (FSC/10 only fires when the
   carrier's master arrives).
7. Polling interval rule for the air receive queue.

Until 1 and 2 arrive: the bridge refuses air traffic (no queue config), and the send route
answers `AIR_AMS_NOT_CONFIGURED`. Everything else is built and tested against Appendix B.

## Commands

- Server tests: `cd server && node_modules/.bin/vitest run airAms nativeAirAms airAmsVerdicts airManifest`
- Server typecheck: `cd server && node_modules/.bin/tsc --noEmit -p tsconfig.build.json`
- Frontend typecheck: `node_modules/.bin/tsc --noEmit -p tsconfig.app.json`
- Bridge tests: `node --test server/mq-bridge/*.test.js`

## Boundaries

- Always: build from CBP's documents; golden-test against Appendix B; native gateway only.
- Ask first: production enablement; any change to ABI queue behaviour.
- Never: commit queue names, originator codes, passwords or connection details; claim a live Air
  AMS connection; route air through any third-party gateway.

## Success criteria

- Every Appendix B FRI, FRC, FRX, FSN, FSI and FSQ/FSC example parses, and our builder
  reproduces the house-relevant ones byte for byte.
- Builder refuses each field rule above with a field path and the CBP error code it prevents.
- FER/FSN/FSI/FSC map to bill status exactly as in the table above.
- Air disabled by default; ABI traffic unchanged when air is not configured.
