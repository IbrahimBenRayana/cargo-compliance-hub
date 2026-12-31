# Spec: FDA PGA module (FDA data on the entries we already file)

Status: APPROVED 2026-12-18 (Ibrahim), with the recommended default for every open question. See Decisions.
Origin: founder decision 2026-12-18: spec the FDA Partner Government Agency (PGA) module now, build it
after the Jan 5 2027 foreign importer of record work ships (the only legal deadline in flight).
Scope of version 1: a shared PGA engine (agency-neutral data, flags, checks, status, screening and
wizard panel) with **FDA as its first and only agency adapter**, on the entries the app already files
(types 01, 03 and 11, sent as an entry summary certified for cargo release), with Prior Notice carried
inside the entry. Other agencies plug in later as adapters; none is built in version 1.

Nothing in this spec is marketing copy. Until version 1 has filed real FDA lines in production, no
page, post or sales message says the product "supports FDA".

## In one screen

- **Rules are settled by public sources** (FDA Supplemental Guide v2.6, CBP's PGA chapter of July
  2026, Appendix PGA, the flag table and flag enforcement table of Oct 2026, CBP's PGA error
  dictionary, 21 CFR 1 subparts I and L). FDA data rides on the entry summary certified for release,
  which is the path our app already sends. Prior Notice can ride inside that entry.
- **The engine is most of the way there, the app not at all.** Most FDA records are built; PG04,
  PG13, PG14, PG24 and PG28 are missing and PG25 and PG60 are never written (PG14, PN already
  filed, and PG60, overflow, are needed in version 1); the three FDA
  scenarios CBP accepted cover food with PN, a food contact article and a disclaimer. No screen,
  rule check, flag lookup or status display exists for users.
- **Flags:** CBP's per-tariff flags reach us only over ABI (HTS query), not as a public file. They
  are authoritative; our curated table becomes a labelled hint.
- **FDA product codes come from FDA's Product Code Builder API** (keyed; answered by FDA ACE
  Support Dec 21 2026, F1), with every level's name. The key was granted Dec 30 2026: product code search
  and AI suggestions now use FDA's full product list. Import Alerts exist
  only as web pages; Import Alert screening only ever says "possible match".
- **Architecture:** a shared PGA engine (flags, party book, checks, status, screening, wizard
  panel) built once and agency-neutral, with FDA as its first adapter. A test rebuilds CBP-accepted
  scenario 085 (NHTSA) on the same engine to prove it is not FDA-shaped. No second agency is built.
- **Version 1:** food (with PN), food contact, cosmetics, radiation-emitting products, devices and
  disclaimers; 14 small PRs behind `FDA_PGA` (off); about 9 to 13 weeks; start the week of Jan 11
  2027; first production FDA line realistically late March to April 2027.
- **Decided:** all 12 questions for Ibrahim at their recommended defaults (see Decisions). Still
  open: 4 for our CBP client rep (production authorization first). FDA ACE Support answered F1 and
  F3 on Dec 21 2026; F2 goes to the FEI Portal team.

## Objective

An importer or broker filing an entry for FDA-regulated goods today has to leave the app: our entry
screens have no PGA fields, so an FDA-flagged line either goes out disclaimed (wrong if the goods are
regulated) or does not go out at all. Version 1 lets them file the FDA data for each line in the same
wizard, with the checks FDA and CBP apply run before sending, and shows FDA's answers in the inbox.

Who it is for: the same users as the entry wizard (operations staff at importers and customs brokers),
filing food (including Prior Notice), food contact articles, cosmetics, radiation-emitting products
and medical devices first (animal feed is food, FOO/FEE); drugs, animal drugs and devices (VME),
biologics and tobacco later (see Open question Q1).

What it is not: a regulatory adviser. It never tells a user that goods are admissible, never picks an
FDA product code silently, never claims an Import Alert hit is certain, and never sends anything to
CBP without the user pressing Transmit as today.

### Success looks like

1. A user can file a food entry with Prior Notice in the entry, a food contact article, a cosmetic, a
   radiation-emitting product and a medical device from the wizard, and CBP accepts each in CERT on
   the first send of a clean draft.
2. Every FDA-flagged line is either filled or disclaimed on purpose; the app never sends a line that
   CBP's flag says must carry FDA data without it (the P00 reject).
3. FDA's review status per line (under review, may proceed, documents required, hold, released,
   refused) shows in the inbox within one inbound poll of CBP sending it.
4. AI suggestions for product code and intended use meet the precision targets in "AI suggestions"
   on a held-out golden set before the flag goes beyond staff.

## Assumptions (correct me)

1. Version 1 sends FDA data only on the entry summary certified for cargo release (the AE path the
   app already uses, `services/cbp/nativeEntry.ts`). FDA requires its message set on "an ACE Cargo
   Release or ACE Entry Summary certified for cargo release" (FDA SG v2.6 section 1); both are
   accepted, the app only builds the second. A cargo-release-only filing (SE, summary later) is a
   separate product decision (Open question Q6).
2. Stand-alone Prior Notice (the PE/PX transaction, FDA SG section 8) is out of scope. Food that
   needs Prior Notice but is not entered by us (mail, baggage, in-bond moving on) is filed by the user
   through FDA's own system.
3. Type 86 stays suspended in the app (`nativeEntry.ts` refuses it), so no FDA-on-86 work.
4. Entry type 21 (FTZ warehouse) is not offered, so FDA disclaimer code F (type 21 only) is never
   offered.
5. The native engine is the only path (no CustomsCity for new filing capabilities).
6. Users enter the FDA identifiers they hold (FEI, DUNS, food facility registration, drug listing,
   device listing). The app checks formats and, where FDA publishes the data, existence; it never
   invents one.

## Sources (build from these, never from memory)

Local copies are in `docs/abi-engine/specs/`; page and table numbers below refer to them.

| Ref | Document | Where |
|---|---|---|
| SG | FDA Supplemental Guide for ACE/ITDS, **Version 2.6, March 10 2026** (339 pp.) | `pga/fda-supplemental-guide-v2.6.pdf`; FDA lists it at fda.gov/industry/entry-submission-process |
| MS | CBP CATAIR, Participating Government Agencies Message Set, **July 1 2026** | `pga/pga-message-set-2026-07.pdf`; cbp.gov/document/guidance/pga-message-set |
| SO | CBP CATAIR, Cargo Release Status Notification (SO), Rev 36, Sept 2025 | `cargo-release/so-status-notification-v36-2025-09.pdf` |
| UC | CBP CATAIR, Entry Summary Status Notification (UC), V30, June 2025 | `entry-summary/uc-status-notification-v30-2025-06.pdf` |
| HTS | CBP CATAIR, Harmonized Tariff Schedule (query and file update), March 2023 draft | `reference-data/hts-query-2023-03.pdf` |
| ERR | CBP CATAIR Error Dictionary v54, Sept 2026 | `reference-data/ace-catair-error-dictionary-v54-2026-09.xlsx`; transcribed in `server/src/abi-engine/refdata/aeErrorDictionary.ts` |
| AppR | CBP CATAIR Appendix R, Intended Use Codes | cbp.gov/document/guidance/appendix-r-intended-use-codes-ace |
| AppPGA | CBP CATAIR Appendix PGA (program, processing, role, qualifier and AoC code lists) | cbp.gov/document/guidance/appendix-pga |
| AoC | FDA, Affirmation of Compliance Codes for ACE | fda.gov/industry/entry-submission-process/affirmation-compliance-codes |
| PN | 21 CFR Part 1, Subpart I (Prior Notice of Imported Food), sections 1.276 to 1.285 | ecfr.gov |
| FSVP | 21 CFR Part 1, Subpart L, section 1.509 (importer identification at entry) | ecfr.gov |

Further primary sources found during research (Import Alerts, product codes, flags, Prior Notice
detail) are cited in their sections with URL and date. Anything a source does not settle is an
open question for our CBP client representative or for FDA ACE Support, not a guess.

## Rules, confirmed from primary sources

Read on 2026-12-18. Additional sources to the table above:

| Ref | Document | Version | URL |
|---|---|---|---|
| AppPGA | CATAIR Appendix PGA | July 24 2026 | cbp.gov/sites/default/files/2026-09/26_0917_ace_catair_appendix_pga.pdf |
| AppR | CATAIR Appendix R, Intended Use Codes | Nov 23 2022 | cbp.gov/document/guidance/appendix-r-intended-use-codes-ace |
| PGAStat | CATAIR PGA Status Notification Codes | Aug 9 2023, rev 13 | cbp.gov (2023-Aug, "ACE CATAIR PGA Status Notification Codes") |
| ATC | ACE Agency Tariff Code Reference | Oct 14 2026 (posted Dec 4 2026) | cbp.gov/sites/default/files/2026-12/ace_agency_tariff_codes_27oct2026.pdf |
| AoC-full | FDA, Affirmations of Compliance for ACE | Oct 14 2026 | fda.gov/media/195908/download |
| AoC-QR | FDA, AoC Quick Reference | effective Mar 10 2026 | fda.gov/media/191436/download |
| IQRG | FDA, Industry Quick Reference Guide to the SG | Mar 10 2026 | fda.gov/media/191441/download |
| FDAInfo | CBP, Information for FDA Entry Filings | Sept 14 2023 | cbp.gov (2023-Sep, "Information for FDA Entry Filings") |
| IOM6 | FDA Investigations Operations Manual 2026, chapter 6 (Imports) | 2026 | fda.gov/media/166534/download |
| Entry regs | 21 CFR 1.72, 1.73, 1.76 (FDA data at entry); 19 CFR 143.5 (ABI participation) | current eCFR | ecfr.gov |

SG v2.6 (March 10 2026) is the current FDA guide; the copy in our repo is that version.

### R-1. When FDA data is sent, and on which transaction

- The FDA message set, except stand-alone Prior Notice, "must be submitted with an ACE Cargo Release
  or ACE Entry Summary certified for cargo release transaction" (SG section 1, p.15). In the AE it
  follows each line's 50-record; in the SE, the 60-record (MS p.13). Our app's AE certified for
  cargo release qualifies.
- A disclaimed line carries only the OI and PG01 (MS p.20-21).
- **Amendments:** "When an entry has been accepted and processed by FDA, additional versions of the
  entry with FDA data will be rejected with the exception of entry types 02, 06, 07, 12." To change
  FDA data after that, "contact the local FDA office for assistance. If the local office cannot
  assist, the entry will need to be canceled and re-filed." Only a port of entry change goes through
  (update action U, reason codes 47 and 48), and "All decisions/previous status messages stand"
  (FDAInfo section 2). MS itself only says to see the transaction chapters for PGA corrections
  (p.15). So for our types 01, 03 and 11: once any FDA line shows a status other than a reject, the
  entry's REPLACE flow locks the FDA panel, explains the rule, and offers delete and refile instead.

### R-2. Programs, processing codes and records (SG section 4, Table 4-1; chapters 5-14)

Program codes: BIO, COS, DEV, DRU, FOO, RAD, TOB, VME; program code `FDA` is only for disclaiming
(AppPGA p.21). Animal drugs and devices are VME (ADR, ADE); animal feed is FOO/FEE; ADD is the food
additives and colours processing code.

| Program | Processing codes | PG02 industry | Mandatory records | Conditional | Optional |
|---|---|---|---|---|---|
| BIO (SG 5) | ALG, BLO, CGT, HCT, VAC, XEN, BDP, BBA, BLD, PVE | 57 | 01, 02, 06, 10, 19, 20, 21, 30 | 07, 23 | 04, 24-27, 60, 00 |
| COS (SG 6) | none | 50, 53 | 01, 02, 06, 10, 19, 20, 21, 30 | none | 07, 23-27, 60, 00 |
| DRU (SG 7) | PRE, OTC, RND, INV, PHN, 804 | 54, 56, 58, 60-66 (PHN: 55, others) | 01, 02, 06, 10, 19, 20, 21, 30 | 23, 25, 26 | 04, 07, 24, 60, 00 |
| FOO combined with PN (SG 9) | NSF, PRO, FEE, ADD, DSU | 02-05, 07, 09, 12-18, 20-42, 45-46, 50, 52, 54, 69-72 | 01, 02, 06, 10, 19, 20, 21, 26, 30 | 13, 14, 23, 25, 27, 28 | 07, 24, 60, 00 |
| FOO non-PN or PN already met (SG 10) | NSF, PRO, FEE, ADD, DSU, CCW | as above; CCW = 52 | 01, 02, 06, 10, 19, 20, 21, 30 | 14, 23, 28 | 07, 24-27, 60, 00 |
| DEV (SG 11) | NED, RED | 73-92 | 01, 02, 06, 10, 19, 20, 21, 30 | 07, 23, 26 | 24, 25, 27, 60, 00 |
| TOB (SG 12) | CSU, FFM, INV | 98 | 01, 02, 06, 10, 19, 20, 21, 30 | 07 | 23-26, 60, 00 |
| RAD (SG 13) | REP | 94-97 | 01, 02, 06, 10, 19, 20, 21, 30 | 07, 23, 26 | 24, 25, 27, 60, 00 |
| VME (SG 14) | ADR (54, 56, 58, 60-67), ADE (68) | as listed | 01, 02, 06, 10, 19, 20, 21, 30 | 23 | 04, 07, 24-26, 60, 00 |

PG55 (additional entity roles) is described as optional in every chapter but "Not supported by FDA
at this time" (e.g. SG 9.20), so it is never sent; a party with two roles is sent as two PG19s. The
transcribed tables for the version 1 programs are in `server/src/data/fda/` (task 2).

Stand-alone Prior Notice (SG 8, on the PE/PX transaction) is out of scope.

### R-3. Product code (PG02)

Item type `P` only, one per PGA line; qualifier always `FDP`; code exactly 7 characters: industry
(2, numeric), class (1, alphanumeric), subclass (1, letter or `-`), process indicator (1, letter or
`-`), product (2, alphanumeric) (SG Table 5-6, 9-7). Industry must match the program (Table 4-1).
The complete product code is required by regulation (21 CFR 1.72(a)(2)).

### R-4. Intended use (PG01 positions 42-57)

- Mandatory unless disclaimed for BIO, DRU, DEV, RAD, VME, COS, TOB (SG change log v2.6 and
  v2.5.12, p.12). Optional for FOO NSF, PRO, FEE, DSU, ADD (allowed: 260.000, 015.000, 210.000; SG
  Tables 9-5, 10-4). Required for CCW (130.029, 970.000 or 980.000; Table 10-5).
- Appendix R (Nov 23 2022) defines all PGA codes without an agency column; the FDA list and its
  meaning per program is SG Appendix E (p.311-324). `UNK` is accepted after consulting the importer
  but sends the line to manual review (SG 5.2 Note 6). Version 1 offers `UNK` only with that
  warning.

### R-5. Entities (PG19, PG20, PG21)

| Program | Mandatory roles | Conditional | Optional | SG |
|---|---|---|---|---|
| BIO, COS, RAD | MF, DEQ, FD1, DP | none | PK | Tables 5-12, 6-11, 13-12 |
| DRU | MF (MF, not GD, for bulk API), DEQ, FD1, DP | none | SPO, GD, PK | 7-12, 7-13 |
| VME | MF, DEQ, FD1, DP | none | GD, PK | 14-12, 14-13 |
| DEV | MF, DEQ, FD1, DII (US device initial importer), DP | none | PK | 11-11 |
| TOB | MF, DEQ, FD1, DP | ITL or LAB for INV | RD, TB, PK | 12-11 to 12-13 |
| FOO non-PN | MF, DEQ, FD1, DP | FSV | PK | 10-12, 10-13 |
| FOO with PN in entry | PNS, PNT, one of MF / FDC / DFI, DEQ, FD1, DFP, UC (no DP) | LG, FSV | PK | 9-14, 9-15 |

- Each role at most once per PGA line. For PN lines exactly one of MF (not natural state), DFI
  (grower, natural state) or FDC (consolidator, natural state, grower unknown).
- Identifiers optional for FDA but paired: qualifier `16` DUNS (9 digits) or `47` FEI (1 to 10
  digits); send both or neither (SG Table 5-14, 9-17; AppPGA "PG19 Entity Identification Codes").
- PG20: city and country always; state and postal code for US and Canada entities; overflow in PG60
  (AD1-AD5, ENA, ECI) (SG Table 5-15).
- PG21: non-food programs need at least one FD1 contact with name, phone and email; only FD1 and PK
  allowed (SG 5.10, 13.9). PN lines need PNS and PNT contacts (name and phone required except FSV,
  email mandatory) (SG 9.12). Non-PN food needs an FD1 contact only for CCW (SG 10.10). One plain
  email address per record. PK (filer contact) is optional but FDA says leaving it out may delay
  review; version 1 always sends PK from the filer's organization. Importer phone and email are
  required by 21 CFR 1.72(b).
- **FSVP importer (FSV)** for FOO ADD, DSU, FEE, NSF, PRO unless industry 16 or 32 or PG23 FSX or
  RNE: DUNS, name and address 1 in PG19; full US address (state in the 50 states, DC, PR) in PG20;
  qualifier FSV and an email in PG21 (SG Tables 9-15, 10-13).

### R-6. Affirmations of Compliance (PG23)

- Code (5) plus qualifier (30, blank for indicator-only codes), each code once per line except RNO
  (SG 9.13, Table 7-17). Since v2.6 the definitions live in FDA's AoC document (Oct 14 2026), which
  lists about 80 codes with a "qualifier required" flag and states that any code not listed is
  rejected. **No machine-readable list exists** (PDF only, on FDA's page and in AppPGA); we
  transcribe it and test against it.
- Required-by-rule examples, all transcribed into code: food LACF or acidified (process indicator
  E, F or I) needs FCE (5 digits), SID (`CCYYMMDDnnn`) and VOL or PG28 dimensions (SG Table 10-20;
  21 CFR 1.73); PN lines need PFR or FME with the manufacturer, VES for ocean, VFT and CAN by mode
  (SG 9.13); drugs by intended use (080.012 needs DA; 130.000 needs REG and DLS; SG Tables 7-18,
  7-20); devices by intended use (081.001-081.002 need DEV, DFE, LST; SG Table 11-18; 21 CFR
  1.76); biologics by intended use (BLN or STN; SG 5.11); radiation products the Form FDA 2877
  declaration codes RA-RD plus ACC or ANC where relevant (SG 13.10); radiation-emitting medical
  devices (DEV/RED) carry both the device and the RAD sets. COS and TOB: optional.

### R-7. Flags and disclaimers

- CBP's definitions (ATC, Oct 14 2026, p.3-4): **FD1** "FDA data may be required 801(a)"; **FD2**
  "FDA data Required 801(a)"; **FD3** "FDA Prior Notice Data may be required 801(m)"; **FD4** "FDA
  Prior Notice Data is required 801(m)". FD1 and FD3 are "may" flags, FD2 and FD4 "required". "The
  triplet of HTS code, Agency code, and Program code must always yield one HTS flag", and if PGA data
  is sent it "will be validated in its entirety" whatever the flag (ATC). FD0 appears only in older
  FDA text (Regulatory Procedures Manual ch. 9, March 2024) and not in CBP's current table: treated as
  obsolete.
- FDA's own wording (fda.gov "Harmonized Tariff Schedule and FD Flags", current as of Oct 25 2017)
  calls FD2 "regulated by FDA, but is not food", while CBP's FD2 row covers program FOO as well. We
  follow CBP's table, which is the one ACE enforces. FDA also warns that a missing flag "does not mean
  that the product is not FDA-regulated", and its Entry Submission page (Oct 9 2024) says brokers
  "are expected to transmit FDA data for HTS codes that do not have an FD flag" when the goods are
  FDA-regulated. So the panel can be opened on any line.
- A non-food FDA-regulated product on an FD3 line is filed with its own program's data (for example
  COS), which carries no Prior Notice. FDA's inspection manual (IOM 2026, 6.1.6.1) still describes an
  AoC `PND` for this case, but the SG change log (v2.3.2) deleted PND from the food chapters and FDA's
  AoC list of Oct 14 2026 does not include it, and that list says any unlisted code is rejected. FDA
  ACE Support confirmed on Dec 21 2026 that PND has not been a valid AoC code since 2015 (F3). The
  app never sends PND.
- FDA accepts only disclaimer **A** (not FDA-regulated) and **F** (US-made goods to an FTZ, entry
  type 21 only); "No other codes are accepted" (SG Table 5-3). When disclaiming, program and
  processing are both `FDA`.
- CBP's PGA Error Dictionary v16 (June 2026, cbp.gov/document/guidance/pga-error-messages) settles
  the disclaimer cases: **P00** data missing per flag (no data and no disclaimer on a flagged line
  where the flag is enforced); **PL1** "PGA DATA REQUIRED. DISCLAIM NOT ALLOWED" (a disclaimer on
  FD2 or FD4); **PR9** for FD1 or FD3 "the only disclaim allowed is A"; **PU9** a disclaimer on a
  tariff not flagged for that agency is rejected; **PCF** a disclaimer that also carries data. Same
  rule as error 597 in the AE dictionary.
- CBP's PGA Flag Enforcement Table (Pub 5340-0226, Oct 27 2026,
  cbp.gov/document/guidance/pga-flag-enforcement-table) enforces FDA flags, PN and non-PN, on the
  SE and the AE certified for release for entry types 01, 02, 03, 07, 11, 12, 13, 21, 23, 52 and SE
  type 86. Its footnote 3: entry summaries filed without release certification "should not have PGA
  data"; regulated cargo needs an SE or an AE certified for release.

Resulting decision table, applied by code:

| Flag on the line | Data | Disclaimer A | No data, no disclaimer |
|---|---|---|---|
| FD1 | allowed | allowed | rejected (P00, where enforced) |
| FD2 | required | rejected (PL1) | rejected (P00) |
| FD3 | allowed (PN data if food; the product's own program data if not food) | allowed | rejected (P00) |
| FD4 | required, with PN | rejected (PL1) | rejected (P00) |
| none | allowed | rejected (PU9) | allowed |

### R-8. Prior Notice (21 CFR Part 1 Subpart I, eCFR current to Dec 16 2026)

- **Scope (1.277(a)):** all food for humans and animals imported or offered for import, including
  gifts, samples, transshipments, food for later export and food entering an FTZ. "Food" excludes
  food contact substances and pesticides (1.276(b)(5)(i)), so CCW lines never need PN; it includes
  feed, pet food, dietary supplements, infant formula, alcoholic beverages, bottled water and live
  food animals. Exemptions (1.277(b)): personal food carried by a traveller, homemade personal
  gifts, food exported without leaving the port of arrival, USDA-exclusive meat, poultry and egg
  products, diplomatic bags. No low-value exemption (CBP, PGA policies on 321 entries, June 2020).
- **Deadlines (1.279(a)):** submitted **and confirmed by FDA** at least 2 hours before arrival by
  road, 4 hours by rail or air, 8 hours by water; not earlier than 30 days before arrival through
  ABI/ACE (15 through FDA's PNSI, 1.279(b)). PN counts as submitted only once FDA confirms it
  (1.279(d)). "Port of arrival" is the port of unloading for air and water and the first border
  crossing by land, which can differ from the port of entry (1.276(b)(11)).
- **How (1.280, as amended by 90 FR 46045, Sept 25 2025, effective Oct 27 2025):** through CBP's
  ABI/ACE or FDA's PNSI; PNSI is mandatory only when the broker's or self-filer's system or the
  ABI/ACE interface is down (1.280(b)). Any person with knowledge of the data may submit; a
  transmitter may send for them (1.278). In ACE, PN goes three ways: inside the entry (SG chapter 9,
  our version 1), stand-alone on the PE/PX transaction (CBP PE/PX chapter rev 11, July 20 2026; out
  of scope), or by quoting an earlier PN's 12-digit confirmation number in PG14 (SG chapter 10).
- **Data (1.281(a)):** submitter and transmitter; entry type and number; complete product code,
  common name, quantity from largest container to smallest package, lot or code numbers for
  low-acid canned, acidified food and infant formula; manufacturer (registration number with city
  and country, or full address and the reason there is no registration), or grower or consolidator
  for natural-state food; country of production; shipper; country of shipment; anticipated port,
  date and time of arrival; importer, owner and ultimate consignee (not for T&E); mode, carrier,
  bill, vessel and voyage, flight, trip, containers, rail car as applicable; any country that refused
  the article. SG chapter 9 maps each to a PG record or to the entry's own SE15 or bill data (SG
  Table 9-3).
- **Changes (1.282):** anything other than quantity, arrival or shipment information means a new
  PN; to cancel a PN sent through ABI, the entry is cancelled.
- **Confirmation:** returned through ABI/ACE with a "PN received" message (FDA PN Q&A Ed. 4, 13.1);
  on the SO it is SO71 reference qualifier 01 (PGAStat). It confirms only that the submission is
  complete and facially valid.
- **Consequences (1.283, 1.284):** food with no, inaccurate or late PN is subject to refusal under
  FD&C Act 801(m)(1), held at the port or moved under bond as general order merchandise, and not
  delivered to the importer, owner or consignee; post-refusal PN within 10 calendar days and review
  requests within 5 (added by the 2025 rule). Food from an unregistered facility is held under
  801(l) (1.285).

### R-9. FSVP importer, FEI and DUNS

- **FSVP (21 CFR 1.509(a)):** for each line entry of food, the FSVP importer's name, email and a
  unique facility identifier recognized by FDA. DUNS is the only accepted identifier; ACE has rejected
  `UNK` since July 24 2022; a food facility registration number or EIN is not acceptable (FDA FSVP UFI
  fact sheet, June 2022, fda.gov/media/159216/download). The FSVP importer is the US owner or
  consignee at entry, or a designated US agent (1.500, 1.509(b)). Exempt lines (1.501: HACCP juice
  and seafood, research or evaluation, personal consumption, certain alcoholic beverages,
  transshipment, food for processing and export, US goods returned, USDA products) carry PG23 `RNE`
  (research) or `FSX` (all other exemptions).
- **Food facility registration** must include an FDA-recognized UFI since Oct 1 2020 (21 CFR
  1.232(a)(2)); for food the registration number travels as an AoC (`PFR`, `SFR`, `IFR`, and so on),
  not as the entity id.
- **FEI** (qualifier 47, 1-10 digits) is an identifier FDA assigns to firms. FDA's FEI Portal
  (accessdata.fda.gov/scripts/feiportal/) looks up an FEI by name and address; its API needs a user
  and key requested from FDA by email; no terms or rate limits are published; no bulk file exists.
  For food, FEI and DUNS on MF, DEQ and FD1 are "optional, but encouraged" (IQRG pp.15-19); for
  biologics and devices FDA prefers FEI (IQRG; SG chapter 5).

### R-10. How FDA's answers come back

- Over ABI (PGAStat, introduction): PGA status arrives in SO70/SO71 (with SO72 comments) inside the
  cargo release and entry summary status notifications (SO, UC); stand-alone PN uses PO70/PO71.
- Line-level status codes we map: 01 DATA UNDER PGA REVIEW, 02 HOLD INTACT, 04 DATA REJECTED PER
  PGA REVIEW, 07 MAY PROCEED, 08 PN ONLY - PGA DATA RELATED ENFORCEMENT ACTION, 10 DOCUMENT
  REQUIRED, 11 INTENSIVE - EXAM/SAMPLE, 12 DOCS REQUIRED - SATISFIED, 13 EXAM - RESOLVED, 15
  DOCUMENT AVAILABLE FOR TRADE FROM PGA. Reason codes include 23 RELEASED, 40 REFUSED, 26 PN DATA
  REJECTED, 30/31/52 PN refusals, 13 informative. The entry-level status rolls up from lines (any
  line on hold makes the entry hold intact). SO71 reference qualifier 01 carries the PN
  confirmation number.
- If any PN line is rejected, the trade gets only the reject and must cancel and resubmit
  (PGAStat p.8).
- Outside ABI: FDA sends its **Notice of FDA Action** (sampled, detained, released, refused) to the
  filer, importer of record and consignee itself, by email or as a download in FDA's ITACS; "The
  distribution of the notices is made by the FDA, not the filer" (IOM6 6.1.6.2). Documents FDA asks
  for are best sent through ITACS (IOM6 6.2.3). Version 1 links to ITACS from a "documents
  required" status; it does not integrate with it.

### R-11. Certification

No current primary source requires an FDA-specific certification test. SG v2.6, MS and FDA's ACE
page are silent; 19 CFR 143.5 requires a participant to demonstrate its system through testing
under CBP's ABI publication. The ABI Requirements chapter (July 1 2022) says the client
representative "discusses with the participant development and testing of other system
capabilities" and that "previously qualified users may be subject to retesting". The 2015 FDA
pilot notice (80 FR 52051) required "a software program that has completed ACE certification testing
for the PGA Message Set"; that was a pilot and is historical. The HTS chapter tells filers to "check
with your client representative to determine if you are eligible to file your PGA data
electronically". CBP's error dictionary has P40 "Invalid PGA Profile", which suggests a per-filer
PGA profile exists on CBP's side. Our three accepted FDA scenarios cover food with PN in
the entry, a food contact article and a disclaimer. Whether our production profile is open for every
FDA program, or CBP wants more CERT testing first, no source settles: **Open question C1** for the
client rep.

## What `origin/staging` already has (checked 2026-12-18 at e807f01)

### Engine: record definitions and builder

`server/src/abi-engine/pga/recordDefs.ts` transcribes MS (July 2026). `pga/builder.ts`
(`buildPgaLine`) assembles one OI plus PG sets per CBP line; `ae/builder.ts` and
`cargoRelease/builder.ts` both call it, so the AE and SE paths can carry PGA data. Tests:
`abi-engine/__tests__/pga.test.ts` (23 cases).

| Record | Purpose for FDA | Defined | Built | Gap |
|---|---|---|---|---|
| OI | Commercial description, one per HTS | yes | yes | none |
| PG01 | Agency, program, processing, intended use, disclaimer | yes | yes | none |
| PG02 | Item type P, qualifier FDP, 7-char product code | yes | yes | Component ('C') items not modelled; FDA only uses P |
| PG04 | Active ingredient (drugs, biologics, animal drugs; SG tables 5-7, 7-7, 14-4) | **no** | no | **Gap** for DRU, BIO, VME |
| PG06 | Country of production / growth (39 / 262), country of shipment (CSH), refusing country (294) | yes | yes | none |
| PG07 | Trade or brand name | yes | yes | none |
| PG10 | Common or usual product name | yes | yes | none |
| PG13 | License plate issuer (privately owned vehicle, PN by land) | **no** | no | Gap; only needed for PN on POV crossings (not v1) |
| PG14 | **PN confirmation number** when PN was already filed through FDA (SG 10.7, 12N) | **no** | no | **Gap for v1**: needed whenever the user filed PN separately |
| PG19/20/21 | Entity, address, point of contact | yes | yes | none |
| PG22 | Substantiating documents (not used by FDA) | yes | yes | n/a |
| PG23 | Affirmation of Compliance (entity-level and line-level) | yes | yes | none |
| PG24 | Remarks (SG 5.12 and similar) | **no** | no | Gap; optional for FDA |
| PG25 | Temperature, lot number, PGA line value (SG 9.15; lot required for LACF/AF with PN) | yes | **no** | **Gap**: defined, not emitted |
| PG26 | Packaging levels and quantities | yes | yes | none |
| PG27 | Container numbers (required for PN on containerized water cargo) | yes | yes | none |
| PG28 | Express tracking number; container dimensions for LACF/AF (SG 9.18) | **no** | no | Gap; needed for express couriers and LACF/AF without VOL |
| PG30 | Anticipated arrival, location | yes | yes | none |
| PG55 | Additional roles | yes | no | Not sent: every SG chapter says "Not supported by FDA at this time" (e.g. 9.20) |
| PG60 | Overflow for long names, addresses, emails (qualifiers ENA, AD1-AD5, ECI, EMA, INA) | yes | **no** | **Gap**: without it a long name or email is cut, not continued |
| PG00 | Data substitution (send a repeated entity once) | yes | no | Optional; a size optimisation |

The briefing said the engine "builds every FDA record". It does not: PG04, PG13, PG14, PG24 and PG28
are missing, and PG25 and PG60 are defined but never written. PG14 and PG60 are needed in version 1.

### Engine: the three FDA scenarios CBP accepted in certification

`server/src/abi-engine/scenarios/index.ts` (all on the AE, certified for cargo release where the
entry type has one):

| Scenario | Name in CBP's package | FDA content | What it proves |
|---|---|---|---|
| 009 | Quota Informal (type 12, chocolate, HTS 1806.90.15 flagged FD4) | SG chapter 9 food combined entry: FOO/PRO, PG06 39 + CSH, entities MF, DEQ, FD1, DFP, UC, PNS, PNT, FSV, PG23 PFR, VES, VFT, PG26, PG27, PG30 | Prior Notice inside the entry works on our engine; CERT rejected the first attempt without PN (FPS1) and accepted the combined set |
| 083 | FDA Entry (coffee makers, food contact article) | SG chapter 10: FOO/CCW, IUC 130.029, product code 52AOJ51, entities MF (FEI, qualifier 47), DEQ, FD1 with phone, DP, PG26, PG30 | A non-PN FDA set; FEI as entity id (a MID is not accepted); contact phone required |
| 086 | PGA Form Disclaimers (radio receivers) | OI + PG01 only, agency/program/processing all `FDA`, disclaimer A | The disclaimer path |

What the scenarios do **not** cover: drugs, devices, radiation-emitting products, cosmetics,
biologics, tobacco, animal drugs, feed, LACF/AF, FSVP exemptions, PN previously filed (PG14), and any
FDA data on a stand-alone cargo release (SE). Whether production needs more than this is Open
question C1.

The scenario code also records the CERT error codes each fix answered (FP00, FPS1, FPE5, FPDL, FPDM,
FPN9, FPW5, FPF6, FP93, FPI9). They are the best evidence we have of what ACE checks, and the
pre-filing checks below reuse them.

### Status parsing

- `cargoRelease/responseParser.ts` parses SO70 (PGA processing disposition), SO71 (detail and
  document codes) and SO72 (comments to trade), version-aware (Processing Group versions blank to
  04, SO Note 7). `apps/uc/parser.ts` parses the same groupings inside the UC.
- **Gap:** nothing downstream reads them. `services/cbp/entryVerdicts.ts` settles the cargo release
  verdict only; no table stores PGA statuses; the inbox and shipment pages show none. A line "DATA
  UNDER PGA REVIEW" then "MAY PROCEED" (SO example, SO-44) is parsed and dropped.

### Flag hints

- `server/src/data/pga-flags.json` (110 HTS prefixes, 51 FDA rows) and
  `services/compliance/pgaFlags.ts`: a curated chapter or heading table. Its own header says "These
  are hints to check, not the CBP per-tariff PGA flag file." Used by `GET /api/compliance/pga-lookup`,
  the Risk tab's PGA lookup card and the draft review's "PGA items to check" section.
- `abi-engine/apps/htsQuery/` parses CBP's HTS query response, **including the WL record: up to 20
  PGA flag codes per 10-digit tariff number** (HTS chapter p. HTS-79), and the HTS file update
  defines the matching VL record (p. HTS-44). It is wired only to the staff certification console
  (`routes/certConsole.ts`). This is CBP's own per-tariff flag data, reachable over our ABI
  connection.

### Validation and errors

- `abi-engine/validate/entrySummary.ts` has no PGA rules.
- `refdata/aeErrorDictionary.ts` holds CBP's 56 generic PGA errors (P00 "PGA Data Missing per PGA
  Flag" to P54, plus 317-319 on the PGA data included indicator and 597 "cannot be both disclaimed
  and submitted"). Error 318: the 10-record PGA Data Included indicator cannot be Y or F when the
  cargo release certification indicator is A; the mapper must respect it.

### App

- Entry wizard (`src/pages/ABIDocumentWizard.tsx`, `src/components/abi-wizard/Step1..6`): no PGA
  fields. Entry types offered: 01, 03, 11 (86 shown disabled).
- Entry payload: `AbiDocument.payload` JSON (`ABIDocumentBody` in `src/api/client.ts`; items under
  `manifest[].invoices[].items[]`). PGA data will live per item in the same payload.
- Saved parties: the foreign IOR work (draft PR #242, not merged as of today) adds saved importers;
  the FDA party book below follows the same pattern and must land after it.
- Document extraction (`docs/specs/document-extraction.md`, flag `DOC_EXTRACTION`, staff on
  staging) reads bills of lading, invoices and packing lists for the ISF only; entry prefill is a
  planned later phase whose mapper does not exist yet.

### Gap summary by FDA program

| Program (PG01) | Engine records | Rules in code | Certified on CERT | App |
|---|---|---|---|---|
| FOO food, PN in entry (NSF, PRO, FEE, ADD, DSU) | yes, except PG25 lot (LACF/AF) and PG28 | none | yes (009, PRO) | none |
| FOO food, non-PN or PN already filed | needs PG14 | none | CCW only (083) | none |
| FOO / CCW food contact | yes | none | yes (083) | none |
| COS cosmetics | yes | none | no | none |
| RAD radiation-emitting (REP) | yes | none | no | none |
| DEV devices (NED, RED) | yes | none | no | none |
| DRU drugs | needs PG04 | none | no | none |
| VME animal drugs and devices | needs PG04 | none | no | none |
| BIO biologics | needs PG04 | none | no | none |
| TOB tobacco | yes | none | no | none |
| Disclaimer (A) | yes | none | yes (086) | none |

## Version 1 design

### Shape: a shared PGA engine, FDA as its first adapter

The module is a PGA compliance engine, not an FDA feature with room left over: everything that is the
same for every agency is built once, agency-neutral, and FDA is the first adapter plugged into it.
Version 1 builds only the FDA adapter, because each agency's rules are a separate body of primary
sources (its own CBP-published supplemental guide), a separate CERT question, and a separate golden
set; building a second adapter without a customer for it would be untested rules.

| Shared engine (built once, in `services/pga/`) | Per agency (an adapter, in `services/pga/<agency>/`) |
|---|---|
| Payload envelope per line: agency, program, processing, disclaimer, typed `data` | The `data` type and its wizard sub-form |
| Flag lookup and cache for every agency's flags (CBP's WL record returns all of them), and the decision table shape (data, disclaimer, neither) | Which flags are the agency's, which disclaimer codes it accepts |
| Party book (`PgaParty`) with an open set of identifier types | Which roles and identifiers the agency requires |
| Product memory (`PgaProductProfile`) | Which product identifiers it uses (FDA product code, EPA chemical, NHTSA model) |
| Pre-filing check runner, issue shape, severity, CERT error mapping | The rule tables (from its supplemental guide) |
| Mapper to engine `PgaSet[]`, PGA line numbering, OI, disclaimer-only sets (already in `buildPgaLine`) | `toSets` for its records |
| Status storage and inbox display from SO70-72 / UC (keyed by agency code) | Its status labels where it uses agency-specific reason codes |
| Reference-data job runner, screening framework and AI suggestion harness | Its lists (Import Alerts for FDA), its golden set |
| Feature flag pattern: one `PGA_<AGENCY>` flag per adapter | |

**Generality test (in version 1, no UI):** CBP accepted a second agency's set in our certification,
scenario 085 (DOT/NHTSA HS-7). Task 3 rebuilds 085 through a test-only NHTSA adapter stub on the
shared engine and must produce the lines CBP accepted. If the shared layer cannot carry it without
FDA-specific changes, the design is wrong and is fixed before the wizard is built.

```
wizard line ──▶ payload items[].pga[] ──▶ FDA adapter ──▶ PgaSet[] ──▶ buildPgaLine ──▶ AE (after 50-record)
                 { agency, program,         rules,         (engine     (exists)
                   processing, disclaimer,  mapping        input type,
                   data: FdaLineData }      (new)          exists)
```

- **Payload (per item, in `AbiDocument.payload`):** `pga: PgaDeclaration[]`, where
  `PgaDeclaration = { agency: 'FDA'; program; processing?; disclaimer?: 'A'; data?: FdaLineData }`.
  The envelope is agency-neutral; `data` is typed per agency. Another agency later adds its own
  `data` type and adapter; nothing in the envelope changes.
- **Adapter interface (server, `services/pga/types.ts`):**
  `interface PgaAdapter { agency; flags: { FD1: 'may', FD2: 'required', ... }; disclaimer: { codes,
  onMayFlag, programCode?, processingCode? }; check(decl, entry, path): PgaIssue[];
  toSets(decl, entry): PgaDataSet[] }`. `createPgaEngine(adapters)` (`services/pga/engine.ts`) keys
  them by agency code and owns what is shared: the envelope checks (PCF, empty, disclaimer code), the
  R-7 decision table derived from each adapter's flag levels (P00, PL1, PR9, PU9), and the mapping to
  `PgaLineInput` with each agency's sets kept together. Version 1 registers
  `FDA` only (plus the test-only NHTSA stub). Flag handling, the per-line panel, status storage and
  the inbox are agency-neutral; the FDA rules live in the adapter.
- **`FdaLineData`** (one PGA line; a CBP line may carry several when goods split across product
  codes, SG section 3 and MS p.13): product code; intended use code; trade name; common name;
  country of production or growth, country of shipment, refusing countries; entity references by
  role (manufacturer or grower or consolidator, shipper, FDA importer, deliver-to, owner, ultimate
  consignee, FSVP importer, PN submitter and transmitter, device initial importer); affirmations
  (code plus value, entity-scoped or line-level); packaging levels and base quantity; lot number,
  temperature and line value; PN fields (confirmation number if already filed, else the in-entry PN
  facts: vessel, voyage or flight or trip, carrier name, rail car, containers, arrival port and
  time); active ingredients (later programs).

Entry-level facts already on the entry (mode of transport, bill, carrier, port of unlading, arrival
date, containers on the manifest, importer of record) are **read from the entry, not retyped**. The
FDA panel shows them as "from the entry" and only asks for what the entry lacks.

### New tables (Prisma; additive, org-scoped where they hold customer data)

| Table | Holds | Why |
|---|---|---|
| `PgaParty` | An org's reusable FDA parties: name, address (PG19/PG20 limits, with one PG60 continuation), DUNS, FEI, food facility, device or drug registration number (one of each, no EIN), contact (name, phone, one email) | Brokers file the same manufacturers and shippers repeatedly; FEI and registrations are typed once and checked once. Same pattern as saved importers (PR #242). |
| `PgaProductProfile`, `PgaProductParty` | An org's product memory: description or SKU, HTS, program, processing, product code, intended use, default AoC values, and which party has which role. Never what changes per shipment (VES, VFT, CAN, RNO) or an unknown intended use | Second shipment of the same product is filled from the first, after the user confirms. |
| `PgaFlagCache` | HTS-10 to CBP flag codes, source (`cbp-hts-query`, `cbp-hts-file`), as-of date, fetched at | Authoritative flag lookup (see Flags). |
| `PgaStatusEvent` | Per entry: agency, program, CBP line and PGA line range, entry-level and line-level status, reason code, document code, hold type, message, SO72 comments, action date-time, raw record, source (SO or UC) | FDA status in the inbox; audit trail. |
| `FdaReference*`, `FdaImportAlert*` | Known product codes, intended use codes, AoC codes, Import Alerts (see Reference data) | Pick lists, checks, AI candidates, screening. Not org-scoped; read-only to users. |

Audit: every create, edit and confirm of FDA data writes the existing `AuditLog` (who, when, before
and after), and every AI suggestion accepted or rejected is logged with its source, model and
version. FDA data that went to CBP is already kept as the transmitted lines on `CbpTransmission`.

### Where FDA data enters the wizard (per line)

Step 5 (invoices and items) gains an **FDA** row under each item, shown only when the item's HTS has
an FDA flag or the user opens it ("Add FDA data").

1. **Flag line.** "CBP flags this tariff FD2: FDA data is required" or "FD1: FDA data may be
   required, or disclaim". Source and date are shown ("CBP tariff data, as of Dec 18"). If only the
   curated hint is available, the wording is "May be FDA-regulated (our hint, not CBP's flag)".
2. **Regulated or not.** Per the decision table in R-7: for FD1 and FD3, two buttons, "Not
   FDA-regulated (disclaim A)" and "Add FDA data"; for FD2 and FD4 only "Add FDA data" (a
   disclaimer draws PL1); with no FDA flag, "Add FDA data" only, behind a link, since a bare
   disclaimer draws PU9.
3. **What it is.** Program and processing (food: natural state, processed, feed, additives, dietary
   supplement, food contact; cosmetic; radiation-emitting; device: non-radiation or radiation), then
   the product code, in two steps: search FDA's own product list by name (see Reference data), the
   user's own past codes first, then choose the two middle letters by FDA's names for them
   (packaging and process for food, material for tableware, form for cosmetics). The suggestion
   chips from "AI suggestions" sit above it, and a link opens FDA's Product Code Builder in a new
   tab. A typed code is accepted if its structure is valid and its industry fits the program (SG
   Table 4-1), even when FDA's list does not have it; it is then marked "not in FDA's list" and
   warned about rather than refused, since FDA may have added it after we read the list.
4. **Intended use.** A pick list filtered to the codes SG allows for that program and processing
   (SG per-program IUC tables, Appendix E), required or optional per SG (for example mandatory for
   cosmetics since v2.5.12, optional for FOO except CCW).
5. **Parties.** One row per role SG requires for that program (food in-entry PN: Table 9-14; other
   programs: Tables 5-12, 6-11, 7-12, 10-12, 11-11, 12-11, 13-12, 14-12), each a picker over
   `PgaParty` with "same as importer of record" and "same as consignee" shortcuts. FSVP importer
   appears for FOO lines unless an exemption applies (industry 16 or 32, or the FSX or RNE
   affirmation; SG Table 9-15).
6. **Affirmations.** Only the AoC codes that apply are shown, each with its syntax checked inline
   (for example PFR 11 digits, FCE 5 digits, SID `CCYYMMDDnnn`). Required ones are derived by rule
   from program, product code and mode (for example LACF or acidified by process indicator E, F or
   I requires FCE, SID and VOL or PG28 dimensions, SG Table 9-21 and Note 3).
7. **Prior Notice.** For FOO lines whose product code passes FDA's PN test (SG 9.4: industry codes
   02-05, 07, 09, 12-18, 20-42, 45-46, 69-72, and the listed 50, 52 and 54 cases): "Prior Notice
   goes with this entry" (default) or "Already filed with FDA" with the 12-digit confirmation number
   (PG14). In-entry PN shows only the mode-specific facts the entry does not already hold (SG Table
   9-3: vessel and voyage for ocean, flight for air, trip and carrier for truck, rail car for rail).
8. **Packaging and quantity.** Defaulted from the item's quantity and unit, editable; FDA units
   from SG Appendix D.

The panel can copy one line's FDA data to other lines with the same HTS and product (common on
food invoices). A line's FDA status chip ("Ready", "Needs 3 fields", "Disclaimed") rolls up to the
Step 6 review and the pre-flight card.

### Pre-filing checks (code, never the model)

Run on every save and before transmit, in `services/pga/fda/check.ts`, returning the same issue shape
the wizard already renders (field path, message, severity). Errors block transmit; warnings do not.

Errors (each cites its SG table or the CERT code it prevents):

- Flagged line with neither FDA data nor an allowed disclaimer (P00, FP00 on 009).
- Disclaimer on FD2 or FD4 (PL1); disclaimer other than A on FD1 or FD3 (PR9); disclaimer on a
  line with no FDA flag (PU9); disclaimer and data on one line (PCF, AE error 597). These checks
  apply only when the flag came from CBP's data; on a hint they are warnings.
- Program, processing and product code industry inconsistent with SG Table 4-1; product code not
  exactly 7 characters or not structured as SG Table 5-6 (industry numeric, subclass and process
  indicator a letter or `-`). A code FDA's list does not have is a warning, not an error,
  and says whether the product or only its two middle letters are unknown.
- Intended use code not in the allowed list for the program and processing, or missing where
  mandatory.
- Mandatory entity role missing, a role sent twice on one PGA line, or a role not allowed (FPDL,
  FPDM: for example DP on a chapter 9 PN line).
- Exactly one of MF, FDC, DFI on a PN food line (SG Table 9-14 note 3); grower or consolidator only for
  natural-state food.
- Entity identifier pairs: DUNS exactly 9 digits (code 16), FEI 1 to 10 digits (code 47); code and
  number both or neither (SG Table 9-17). A MID is not an FDA entity id (FPF6 on 083).
- FSVP importer: DUNS, full US address with a state in the 50 states, DC or PR, and an email, unless
  exempt (SG Table 9-15, PG20 notes 3-4).
- PG21 contact: name and phone mandatory except for FSV; one plain email address (SG 9.12 and its
  email examples); PNS and PNT contacts required for in-entry PN (FPI9 on 083 was a missing phone).
- Prior Notice in entry: country of production and country of shipment (PG06 39 or 262 plus CSH,
  FPE5 on 009); VES and VFT by mode; CAN when no carrier code is filed; PG27 when containerized by
  water (FPW5); PG30 arrival with Schedule D port; PFR or FME with the manufacturer (FPN9).
- PN already filed: 12-digit confirmation number present.
- LACF or acidified food: FCE, SID, and VOL or PG28 dimensions; lot numbers (PG25).
- Every text field: uppercase, CBP character set, length within the record, overflow continued in
  PG60 with the right qualifier rather than cut.

Warnings:

- PN timing: the entry carries PN and is being transmitted less than 2 (road), 4 (rail, air) or 8
  (water) hours before the arrival time on the entry, or more than 30 days before it (21 CFR
  1.279(a)-(b), R-8). PN counts only once FDA confirms it, so the warning allows for a margin.
  Not a block (Q7).
- Possible Import Alert match (see Import Alert screening).
- Curated hint says FDA may apply but CBP's flag data has no FDA flag (the user decides).
- A party's FEI could not be confirmed against FDA's published data.

### FDA status in the inbox

1. Inbound SO and UC messages already parsed: the dispatcher handlers
   (`services/cbp/transmissionHandlers.ts`, via `services/cbp/pgaStatus.ts`) write each SO70
   grouping (with its SO71 and SO72) to `PgaStatusEvent`, keyed by entry, CBP line and PGA line.
   Duplicate deliveries are idempotent (same entry, line range, codes and action time).
   `summarizeResponse` now reads the entry number from SO and UC, which until then went to the
   unmatched list.
2. The entry's FDA status is the **most recent** status per line by action time (SO Note 8), shown
   with a label fixed in code from CBP's PGA Status Notification Codes (R-10):

   | Line status (reason) | Label | Needs the user? |
   |---|---|---|
   | 01 | Under FDA review | no |
   | 07 | FDA: may proceed | no |
   | 07 with reason 23 | Released by FDA | no |
   | 10 | Documents required (document code shown) | yes |
   | 12 | Documents received | no |
   | 11 | Exam or sample | yes (arrange availability) |
   | 13 | Exam resolved | no |
   | 02 | FDA hold (hold type: set by CBP for FDA, or by FDA) | yes |
   | 04, or reason 40 | Rejected or refused (message verbatim) | yes |
   | 08, reasons 26, 30, 31, 52 | Prior Notice problem (message verbatim) | yes |
   | 15 | Document from FDA available | yes |
   | anything else | "FDA status update", code and message verbatim | shown, not interpreted |

   An unknown code is never guessed at. The PN confirmation number (SO71 qualifier 01) is stored
   and shown on the line.
3. Inbox row: a small FDA chip beside the existing cargo release chip; the entry detail page gets an
   FDA timeline per line with SO72 comments verbatim and the time received.
4. Notifications: a status that needs action (documents required, hold, refused) sends the existing
   in-app and email notification to the filer, under a new preference "FDA status changes".
5. Wording rule: "May proceed" is shown as "FDA: may proceed" with the note "FDA can still examine
   or sample the goods". The app never says "approved" or "cleared by FDA".

What does not come through ABI (FDA's notices of action, requests for records, and documents FDA
asks for) is covered in Rules; the inbox links to where the user answers them.

### Document extraction prefill (after its entry mapper exists)

Extraction's steps 1-3 and 5 are agency-neutral; entry prefill adds a mapper. For FDA it maps only
facts the documents state, through the same four states (Filled, Check, Conflict, Not found) and
gates G1-G7 of `docs/specs/document-extraction.md`:

| FDA field | From | Highest state allowed |
|---|---|---|
| Manufacturer name and address | invoice "Manufacturer"/"Made by" block | Filled (G1-G7) |
| Shipper name and address | bill of lading "Shipper" | Check (shipper on a bill is not always FDA's shipper) |
| Country of production | invoice "Country of origin" | Check (origin and FDA production country can differ) |
| Containers, vessel, voyage, carrier | bill of lading | Filled (already read for ISF) |
| FEI, DUNS, food facility registration, listing numbers | any document, only under a matching printed label ("FEI", "FDA Reg. No.", "DUNS") and passing the format check | Check, never Filled; confirmed against `PgaParty` or FDA data when available |
| Trade name, common name, lot numbers | invoice or packing list line | Check |
| Product code, intended use, AoC choice | never from extraction | Suggestion only (next section) |

### Reference data

| Data | Source | How we get it | Refresh |
|---|---|---|---|
| Program, processing, industry ranges, entity roles, PG01-PG60 rules per program | SG v2.6 tables | transcribed into typed constants with table references, like `recordDefs.ts` | on each SG release (FDA lists the change log; a CI-free monthly check by a staff job that compares the published version string) |
| Intended use codes | CBP Appendix R + SG Appendix E and per-program IUC tables | transcribed | with SG and Appendix R releases |
| AoC codes, syntax, scope | FDA AoC page + SG per-program AoC tables | transcribed; per-program required logic in code | with SG releases |
| FDA product codes (7 chars) | **FDA's Product Code Builder API** (CSMS 17-000156, March 2017; docs at accessdata.fda.gov/scripts/ora/pcb/apidocs; base `https://www.accessdata.fda.gov/rest/pcbapi/v1`). It returns each industry's classes, subclasses and process indicators with their names (`/industryclass/{id}`, `/industrysubclass/{id}`, `/industrypic/{id}`), its products (`/industryproduct/{id}`, `/productcodeindustry/{id}`), product name search (`/product/name`) and a single-code check (`/productcode/{code}`). Requests carry `Authorization-User` and `Authorization-Key` headers; keys are requested through FDA's OII Unified Logon or by email to OIIWebApplicationTechTeam@fda.hhs.gov, which also gives help. Until the key is granted: FDA's import refusal data (Data Dashboard CSV and API, weekly) and Import Alert product lines | `npm run fda:load-reference` reads the dashboard's refusals CSV and saved Import Alert pages into `FdaReferenceProductCode` with sources and first and last seen dates, plus codes from our users' accepted filings (`--filings`, code only, no customer text). **The API's key was granted Dec 30 2026.** `npm run fda:refresh-product-list` reads every level into `server/src/data/fda/productCodeList.generated.json`: FDA's 3,041,333 codes are exactly 19,101 products times the subclasses and process indicators each industry allows (classes 52B, 52D, 52E and 52Y take one of each), so the file holds those, and the command writes nothing unless they give back exactly the codes FDA lists. A person runs it and the change is reviewed; no server holds the key. Import Alerts write `--` for "any packaging or process": FDA takes no such food code on an entry, so the picker leaves those out | weekly, server-side only (the API refuses browser calls) |
| PGA flags per HTS-10 | CBP, via ABI HTS query (WL) and the HTS file update (VL) | see Flags | see Flags |
| Import refusals | FDA Data Dashboard API (see Past refusals of a firm) | scheduled fetch | weekly |
| Import Alerts | FDA (see Import Alert screening) | none approved yet | daily once there is |
| FEI existence and firm name | FDA FEI Portal API (key requested from FDA by email; no published terms) | lookup on save of a party, cached; format check only until we hold a key (Q9) | per lookup, cache 30 days |

### Flags: which source is authoritative and how it stays fresh

**CBP's per-tariff flags are authoritative; our curated table is a hint.** ACE enforces the flag
CBP holds for each HTS-10, agency and program (ATC). CBP publishes the flag definitions and the
enforcement table but **no public per-HTS list of flags**; the mapping reaches ABI filers through
the HTS chapter of the CATAIR (March 2023, still marked draft):

- **HTS query** (record W, up to 100 tariff numbers per request; reply record **WL** with up to 20
  three-character PGA codes per tariff). Our engine already parses WL (`apps/htsQuery/`).
- **HTS file and change feed:** ABI participants receive the complete HTS extract and then batched
  change transactions; record **VL** "updates data in the user's HTS file when there are PGA
  indicators". CBP announces each update by CSMS ("HSU" plus a number; 26 such messages from
  February to November 13 2026, two to four a month).
- Caveats in the same chapter: its contents table calls VL and WL "for future use", its example list
  shows only EP and FS codes, and it says to "check with your client representative to determine if
  you are eligible to file your PGA data electronically". USITC's public HTS export, which we ingest
  (`refdata/usitcHts.ts`), has no PGA field.

Design (task 6):

1. `PgaFlagCache` keyed by HTS-10 holds CBP's codes with source and as-of date.
2. On first use of an HTS-10 in a draft, a WL query fills the cache (batched, at most 100 per
   request, rate-limited like other ABI queries). Cached entries are refreshed when CBP announces
   an HTS update, and in any case after 7 days for HTS numbers used in the last 90 days.
3. If CBP rejects an entry with P00, PL1, PR9 or PU9, the cache entry for that HTS is refreshed
   at once and the flag shown on the line is corrected.
4. If the WL query is not available to us (C2), or a query fails, the line shows the curated hint
   with the label "our hint, not CBP's flag" and the pre-filing check falls back to a **warning**,
   never an error, because we would be guessing at CBP's enforcement.
5. If we can receive the HTS file with VL records (C2), we load it in full and the query becomes a
   fallback.

The curated `pga-flags.json` stays for the Risk tab's lookup card and the draft review, relabelled
where CBP data exists ("CBP flags this tariff FD3" beats "chapter 20: FDA may apply").

## AI suggestions (product code, intended use, which affirmations apply)

### The accuracy rule

The document-extraction rule applies unchanged: **a value is never silently wrong.** A suggestion is
shown with its source, is never pre-ticked, and nothing reaches the line until the user picks it.
Every sentence the user reads is written by our code from fixed reason codes; the model returns
codes and pointers in a fixed schema, never prose for the screen.

What the AI may suggest, and what it may not:

| Field | AI role | Why |
|---|---|---|
| FDA product code (7 chars) | ranks products retrieved from FDA's own product list; the user picks packaging and process | the hard, slow part for users |
| Program and processing | derived from the chosen product code's industry (SG Table 4-1) by code; the AI only breaks ties | deterministic once the code is known |
| Intended use code | suggests from the description, limited to the codes SG allows for the program | short list, often obvious from the invoice ("for retail sale") |
| Which AoC codes apply | **rules, not AI**: derived from program, product code (process indicator), mode and parties | SG states the conditions exactly |
| AoC values (registration, listing, FEI, DUNS numbers) | **never AI** | identifiers must come from the user, a document or FDA data |

### How it works (same division of labour as the HTS classifier and extraction)

1. **Understand (model):** from the line's description, HTS and program, return what the product is,
   three to eight search phrases, and the likeliest FDA classes, chosen from FDA's own class names.
2. **Retrieve (code):** products from FDA's list (`productCodeList.ts`, 19,101 products), only in the
   industries Table 4-1 allows for the program. The two likeliest classes are shown to the model
   whole; where another class is cut, its heading says "12 of 91 products shown".
3. **Rank (model):** at most three products, each with the words of the line that justify it.
4. **Verify (code, then a different model):** the product was among the candidates, the industry is
   allowed, the quoted words are really in the line. A second model answers blind. The first
   suggestion is unmarked only if both agree on FDA's class; otherwise it says "Check". Device and
   radiation codes have no class names (FDA calls the letter "portion of device code"), so there
   both must name the same product.
5. **Abstain:** too vague returns no suggestion and our fixed question that would decide it; when
   nothing fits and there is nothing to ask, it says so. Code decides one case itself: FDA's "not
   elsewhere classified" product never comes first for a line that says no more than its class does
   ("CHEESE 200 CTNS"); the user gets a question. That product is for goods FDA has no entry for, not for goods nobody named.

A suggestion is a product, not a finished code: the invoice rarely states FDA's packaging and process
letters, so picking one opens the picker on those two. Devices and radiation products have one
fixed pair of letters and go straight to the line. A suggestion disappears when the line's
description, kind of product or tariff number changes.

### How a suggestion is shown and confirmed

Above the product code picker: up to three chips, each FDA's product code (two dots where packaging and process are
still to pick), its name and the words it was read from (for example "from: 'MILK CHOCOLATE BARS 100G'"). A chip
shows the decoded parts (industry, class, subclass, process indicator, product) on hover or focus. Picking a chip fills the
picker, which the user can still change; the line records `source: 'ai'`, the model and version, and
the candidates shown. Lines filled from a product profile show `source: 'profile'`; typed codes
`source: 'user'`. Nothing AI-sourced is ever sent unless the user picked it, and the transmit
confirmation lists how many FDA fields came from a suggestion.

### Evaluation (precision first)

- **Golden set:** 400 lines, stratified by program (food at least 200; cosmetics, RAD and devices
  at least 50 each; drugs at least 25 for later), plus 60 deliberately vague descriptions. Two
  sources, no customer data:
  - **FDA's own refusal and Import Alert lines** (Data Dashboard import refusals, Oct 2016 onward,
    weekly; Import Alert product lines), where FDA states the product code. Rows whose description
    is just the code's own wording are dropped, because they would test lookup, not understanding.
  - **Invoice-style descriptions written blind** by a separate agent from a list of real products
    (the extraction work showed content written by the builder flatters the result), each coded in
    FDA's Product Code Builder and recorded with the builder path (Q10).
  Stored as a fixture with each row's source and date. Split 25% development, 75% held out and
  unopened until the release run. The known-code list may contain the truth codes (it is a list
  of codes, not answers), but never a held-out row's description.
- **Script:** `server/src/services/pga/fda/suggest/evalCli.ts` (development split by default; the held-out split only with `--release`), same report shape as the HTS classifier's `evalCli.ts`. The set is built by `goldenCli.ts` from saved Import Alert pages and kept in `suggest/__fixtures__/goldenSet.json`.
- **Scoring:** a suggestion is **wrong** if its first chip differs from truth at industry plus
  class (positions 1-3; for devices and radiation products, the product itself), and **misleading** if any shown chip is in the wrong industry. Coverage is
  the share of lines that get any suggestion.
- **Release gate for the flag beyond staff (proposed; confirm after the first run, as with the
  classifier):**
  - first-chip precision at industry plus class: at least 95% on lines where a suggestion is shown;
  - the right product within the chips shown: at least 80% (was "exact 7-character match"; changed
    Dec 31 2026, because the packaging and process letters are now the user's to pick);
  - no line failed to get an answer;
  - zero suggestions in an industry not allowed for the HTS's flags (enforced by code, so this is a
    test of the code);
  - all 60 vague descriptions abstain with a question;
  - intended use: at least 98% precision where suggested;
  - coverage is reported, with no target: precision is bought with coverage, never the reverse.
- **Results go in this spec** under "Evaluation results", with the run date, model, set version and
  cost, the way extraction records them. Never quote a number from a development set as accuracy.

### Evaluation results

**Release run, Dec 31 2026: the gate is NOT met. `FDA_SUGGEST` stays off.**
Set `blind-1`, held-out split, opened once. Models gpt-5.5 (low effort) with gpt-4o as second
opinion, build `fda-suggest-3`.

| Measure | Result | Gate |
|---|---|---|
| First suggestion in the right class (171 lines, 170 answered) | 94.1% | 95%: **not met** |
| Right product among the suggestions | 95.9% | 80%: met |
| Suggestions outside the allowed industries | 0 | 0: met |
| Lines that failed to get an answer | 0 | 0: met |
| Vague lines that got a question instead of a guess (47) | 42 | all: **not met** |
| Right where the suggestion carries no "Check" (158 lines) | 95.6% | reported |
| Time for one suggestion | 7.4 s typical, 11.5 s slow | reported |

First suggestion by program: food 93 of 100, devices 35 of 37, radiation 11 of 12, cosmetics 21 of
21. Intended use was suggested 5 times and is not scored, because the set holds no answer for it;
its own gate (98%) is therefore still open. Cost is about $0.03 a suggestion, estimated from the
development run.

What the 10 wrong first suggestions look like: in 7 the right product was the second suggestion,
several of them goods FDA lists in two places (cottonseed, meat tenderizer, C-arm X-ray systems).
The five guesses were "noodles", "pet treats", "shrimp product", "skin care set" and "LED light
device", mostly answered with FDA's "not elsewhere classified" product.

**Limits of this number.** The answers come from FDA's list and the lines were written from it by a
separate agent, so no line is a real invoice and none asks for a product FDA does not list. No
broker has checked the answers: the spot-check of 50 (Q10) was not done before this run. With 171
lines the result is good to about 4 points either way.

**This split is now spent.** Do not tune on these lines and score them again. The next attempt needs
new held-out lines, written blind the same way, and the spot-check first.

**Since that run (build `fda-suggest-4`), vague lines.** Of 12 guesses on our practice lines
(60 earlier ones and 33 we wrote ourselves), nine were the "not elsewhere classified" product given to a
line that only names a group. The rule above now stops those, and the prompt names the rest ("salmon product", "laser device").
On development lines only, so not an accuracy figure: 60 of 60 earlier vague lines and 32 of 33 new ones
get a question; 29 of 32 short but clear lines ("halloumi cheese", "lipstick 500 pcs") still get a
suggestion, one fewer than before; first suggestions on the 278 lines of blind-1 are as good as before
(262 right against 260).

**Next release run.** Set blind-2 is ready and unopened: 319 new product lines and 60 new vague ones,
kept out of this public repository until the run. First a broker checks 50 of its answers (Q10). One
run, up to 1,137 AI calls.

### The two test sets

- **`blindSet.json` (blind-1), now development only:** 278 lines, 171 of them spent by the run above.
  Products drawn from FDA's list by program, each described as an invoice line by a separate
  agent that saw FDA's names but never the prompts. A person can check any answer in FDA's list.
- **`goldenSet.json` (golden-1), Import Alerts, no longer carries the gate:** 400 lines whose answer is
  the code an importer declared on a refused entry. Many are plainly wrong (oolong tea as "Olives,
  Juice"; the same words with two different codes), so it scores the declarants. On its development
  lines this build scores lower than the old one (42.7% against 52.6%), because the old one chose
  only among the codes the answers came from. Its held-out product lines are still unopened; its 47
  held-out vague lines were used in the run above and are development now.

## Past refusals of a firm (task 13, first part; Ibrahim, Dec 31 2026)

**Why this comes first.** FDA's site does not take automated requests for its Import Alert pages, so the
daily read below needs an approved source first (Ibrahim asks FDA). FDA does offer its import refusals through an official API
(Data Dashboard, with our key), and each row carries the firm's FEI, which Import Alerts lack.

**What it is not.** A past refusal is not an Import Alert, and no refusal does not mean no alert. The
screen says so. It is a warning only: it blocks nothing and asks for no confirmation.

**Data.** `POST https://api-datadashboard.fda.gov/v1/import_refusals`, the last three years, read in full
once a week, two weeks of dates per request, one request at a time (Dec 31 2026: 113,627 rows,
20,007 firms, 44,260 entries in 2.5 minutes, exactly FDA's own totals). In FDA's answers
`statuscode` 400 means success and 412 means no rows. A request whose rows do not add up to FDA's own
total (after three tries), two weeks of the past without a refusal, or a read far smaller than what we
hold, changes nothing: we keep the last good copy. The screen
shows the date of the newest refusal we hold. The job runs only where `FDA_DASHBOARD_USER` and
`FDA_DASHBOARD_KEY` are set and `FDA_PGA` is not off. `npm run fda:load-refusals` does the same by hand.

**Counting.** A row is one entry line. We count shipments: distinct entries.

**Who is compared.** The manufacturer, grower or consolidator, and the shipper of each FDA line.

| Match | Rule | Said as |
|---|---|---|
| Number | the firm's FEI, leading zeros aside | "FDA refused goods from this firm in 3 shipments since January 2024" |
| Name | no refusal under its FEI, or no FEI given: the same name in the same country, with case, accents, punctuation and legal forms (Ltd, GmbH, PT) left out. All FEIs FDA holds under the name count together | "... from a firm with the same name in the same country", with the city FDA has, "It may be another firm", and "under another FDA number" when the firm has an FEI of its own. A name can stand for many sites: 1,249 of 17,657 have more than one FEI, the most 73 |

Names must be the same, not alike: a near match would warn about strangers. So a name spelled another way
is missed, which is one more reason to fill in the FEI.

**"Not the same firm".** On a name match with a saved firm the user can say so. It is kept per firm and
FEI, recorded in the history, shown in one quiet line, and can be undone. A new FEI under the same name
warns again.

**Open:** confirm FDA's terms for showing this data before customers see it.

## Import Alert screening (waits for an approved source)

### What FDA publishes (checked 2026-12-18)

- Import Alerts at accessdata.fda.gov/cms_ia/ (browse by country, industry, number, date). Each
  alert page has a header (number, published date, type such as DWPE, name, reason, guidance,
  product description with product codes, charge) and firm lists grouped by country: the **Red
  List** (firms and products subject to detention without physical examination), the **Green
  List** (firms that met the criteria for exclusion) and, on some alerts, a Yellow List
  (intensified surveillance). Each firm block gives name, address and date published; each product
  line gives the product code, description, notes and problems. **There is no FEI field**; an FEI
  appears only now and then inside the notes.
- Format: HTML pages only. No CSV, XML, API or per-alert feed; a weekly email summary exists (FDA
  Import Alerts FAQ, current as of Oct 9 2024). The FDA Data Dashboard API has endpoints for
  inspections, citations, compliance actions and import refusals, **none for Import Alerts**.
- FDA's caveats, which our wording must carry: an alert is guidance to FDA staff that "does not
  operate to bind FDA or the public"; lists change; a change of name, ownership or location can
  change a firm's status; and "not all detentions are due to Import Alert violations".

### What we match, and how strongly

| Signal | Match rule | Shown as |
|---|---|---|
| FEI | exact, only where the alert's notes state one | "Possible match: same FEI as a Red List firm on Import Alert NN-NN" |
| Firm name + country | normalised name (case, punctuation, legal suffixes removed) similar above a fixed threshold, same country; address similarity raises it | "Possible match: a firm with a similar name in the same country is on the Red List of Import Alert NN-NN" |
| Product + country (country-wide alerts) | the line's product code falls under the alert's product codes (industry and class, or the full code where the alert lists it) and the country of production is the alert's country, on alerts that cover all firms in a country | "Import Alert NN-NN covers this kind of product from this country" |
| Green List | the same rules against Green Lists | shown next to any Red List hit: "The same firm appears on the Green List of NN-NN" |

Parties screened: the manufacturer (or grower or consolidator) and the shipper of each FDA line.

### How a hit is shown

- A warning on the line and in the pre-flight card, never an error and never a block. The text is
  written by code and says "possible match", names the alert with its number, title and link, the
  list (Red, Green, Yellow), the firm entry as FDA publishes it, our data's fetch date, and FDA's
  caveat in one line: "FDA decides at entry; this is a lookup of FDA's published list, not a
  determination."
- The user can mark a hit "Not the same firm" (with an optional note); it is stored on the party,
  logged, and not shown again for that party and alert unless the alert's firm entry changes.
- No score is shown as a percentage; strength is shown as which signals matched.

### Data and refresh

A scheduled job (daily, 06:00 UTC) fetches the alert index, then each alert page whose published
date changed, politely (one request at a time, cached by last modified), parses the header, lists
and product lines into `FdaImportAlert`, `FdaImportAlertFirm` and `FdaImportAlertProduct`, and
keeps the previous day's copy for comparison. If a parse fails or the page structure changes, the
job keeps the last good data, marks it stale after 3 days, and the warning text then says "Import
Alert data last updated on <date>". An entry is re-screened at transmit time against the current
data. Parsing is covered by tests over saved copies of a few alert pages.

Not in version 1: alerting users when a firm they use is newly listed (a good follow-up once the data is stable).

## Flag

`FDA_PGA` = `off | staff | all` (default off; the pattern is one `PGA_<AGENCY>`-style flag per
adapter), read with `seesRollout` like `INBOND_NATIVE` and
`AIR_AMS_NATIVE` (`server/src/config/env.ts`). `FDA_PGA_PROD_ENABLED` = false until the client rep
answers C1 and Ibrahim says go; while false no FDA data reaches CBP's production environment (the
wizard can still save it). While `FDA_PGA` is off: no FDA
panel, no FDA fields accepted by the payload schema beyond what is there today, no new jobs except
reference-data loading (harmless). `staff` on staging first; `all` on staging only after the CERT
runs in the plan pass; production only after Ibrahim's go and the client-rep answer to C1.

## Tech stack, commands, structure

Same stack as the rest of the app. New code:

```
server/src/services/pga/            agency-neutral: adapter registry, flags, status events
server/src/services/pga/fda/        rules (check.ts), mapper (toSets.ts), suggestions, screening
server/src/data/fda/                transcribed SG tables (typed, with table references)
server/src/services/pga/fda/reference/  known product codes: loader (npm run fda:load-reference), search
server/src/services/pga/fda/suggest/  suggestions, golden set builder, evaluation harness
src/components/abi-wizard/fda/      per-line FDA panel, pickers, party book
```

```bash
cd server && npx vitest run src/services/pga src/abi-engine/__tests__/pga.test.ts
cd server && npx tsc --noEmit -p tsconfig.build.json
npx tsc --noEmit -p tsconfig.app.json
npx vitest run src/components/abi-wizard
```

## Testing strategy

- **Engine:** every new record (PG04, PG14, PG24, PG25, PG28, PG60 continuation) gets byte-exact
  tests against the SG example layouts and MS formatting rules.
- **Rules:** table-driven tests per program and processing; every CERT error code in the scenario
  notes (FP00, FPS1, FPE5, FPDL, FPDM, FPN9, FPW5, FPF6, FP93, FPI9) has a test that the pre-filing
  check catches the case first.
- **Round trip:** the three certified scenarios (009, 083, 086) rebuilt from app-shaped payloads
  through the adapter must produce the same PG lines CBP accepted (golden-file tests).
- **CERT:** each program in scope is sent on CBP's certification environment from the real wizard
  flow before the flag goes to `all` on staging (task 12).
- **UI:** component tests for the panel states; a Playwright path for one food line with in-entry
  PN.

## Boundaries

- Always: cite the SG or MS table for every rule in code comments; keep FDA identifiers and AI
  suggestions separately sourced; run both typechecks with their explicit configs; staging first.
- Ask first: schema migrations beyond the tables listed; any new paid data source; sending a new
  program in production; any wording that tells a user goods are admissible.
- Never: pre-tick an AI suggestion; send a disclaimer the flag forbids; invent or default an FDA
  identifier; claim FDA support in marketing or public copy before production proof; name CBP or
  FDA staff, prospects, pricing or connection details in this public repository.

## Success criteria

1. The five version-1 program groups (Q1 default) pass CERT from the wizard on the first clean send.
2. No FDA-flagged line can be transmitted without data or an allowed disclaimer (test plus CERT).
3. SO and UC PGA statuses are stored and shown, unknown codes verbatim, within one inbound cycle.
4. AI suggestion release gate met on the held-out set and recorded here.
5. Past refusals, and Import Alerts once we may read them, show possible matches with source and date and never block a filing.
6. The flag is off in production until Ibrahim's go; no public copy changes.

## Task breakdown (small PRs to `staging`, each green: tests and both typechecks; flag off)

Order is by dependency. Each PR is at most about five files of logic plus tests.

| # | PR | Depends on | Size |
|---|---|---|---|
| 1 | Engine: PG14, PG24, PG25 emit, PG28, PG60 continuation; PG04 definition | none | 2-3 days |
| 2 | FDA rules data: transcribe SG Tables 4-1, entity roles, IUC, AoC, PN test, per program, with table refs | none | 3-4 days |
| 3 | `services/pga` shared engine (envelope, adapter registry, check runner) + FDA mapper; golden tests rebuilding 009, 083, 086, and 085 through a test-only NHTSA stub | 1, 2 | 4 days |
| 4 | FDA pre-filing checks (`check.ts`) wired into the entry validator and transmit path | 2, 3 | 3-4 days |
| 5 | Tables `PgaParty`, `PgaProductProfile`; routes under `/api/v1/pga`; FEI and DUNS format checks. **Built Dec 30 2026** (the foreign IOR rule shipped Dec 28, which replaced PR #242) | after PR #242 lands | 2-3 days |
| 6 | Flags: `PgaFlagCache`, HTS query fetch over ABI, fallback to hint, staff refresh | C2 answer | 3 days |
| 7 | Wizard per-line FDA panel: flag line, disclaim, program, product code picker, IUC, parties. **Built Dec 30 2026.** The line's hint comes from the HTS number until task 6 loads CBP's flags; the server owns every choice and message; food takes a Prior Notice confirmation number, filing one is task 8 | 3-6 | 5-7 days |
| 8 | Wizard: Prior Notice (in entry or already filed), FSVP, LACF/AF, packaging; pre-flight card. **Built Dec 30 2026.** What the trip says is typed once and holds for every Prior Notice of the entry; the line's own quantity is offered by a button, never filled in silently; lot numbers may be given for any food and are required for canned, acidified and infant food; a can's size is asked only when its volume is. Not in the form yet: a parcel by express courier (PG28 tracking number) and a privately owned vehicle (PG13 licence plate) | 7 | 4-5 days |
| 9 | Status: `PgaStatusEvent` from SO/UC, inbox chip, entry FDA timeline, notifications | none (parallel) | 3-4 days |
| 10 | Known product codes loader (refusal data, Import Alert lines) + search picker | 2 | 2-3 days |
| 11 | AI suggestions + golden set + eval harness; staff-only until the gate passes | 10 | 6-8 days |
| 12 | CERT runs per program from the wizard; fix what CBP returns | 8, C1 answer | 1-2 weeks elapsed |
| 13 | Past refusals first; then Import Alert loader + screening + display | 5, 10; Import Alerts: an approved source from FDA | 4-5 days |
| 14 | Document extraction FDA mapper | extraction entry mapper | 3-4 days |

**Effort:** about **9 to 13 weeks** of build for tasks 1-13 at the pace of the in-bond and air
work, with CERT elapsed time on top. Task 14 waits for extraction's entry phase.

**Earliest sensible start:** the week of **January 11 2027**, if the foreign IOR rule (PR #242) is
in production by January 5. Tasks 1-4 and 9 do not touch the wizard or the party tables and can
start then; task 5 starts only after #242 is merged, because both add saved-party tables and touch
the same wizard step. A realistic first production FDA line, given CERT turnaround, is **late March
to April 2027**.

## Risks

| Risk | Effect | Mitigation |
|---|---|---|
| Production needs more than the three certified FDA scenarios (C1) | weeks of CERT per program | ask the client rep before task 12; program groups can ship one at a time |
| Our ABI profile may not allow the HTS query or tariff file (C2) | no authoritative flags | keep the curated hint as a labelled fallback; ask early |
| SG changes (v2.6 is March 2026; FDA revises yearly) | rules drift | rules carry table refs; a monthly check of the published version |
| AI product codes look right and are wrong | wrong FDA data, holds, refusal | never pre-ticked, held-out gate, industry restricted by flag, abstain |
| Import Alert matching implies certainty | user reliance, liability | "possible match" wording, sources shown, never blocks |
| Conflicts with PR #242 in the wizard and parties | rework | start the wizard tasks after #242 merges |
| Scope creep to other agencies | delay | shared engine built once; no second real adapter in version 1 |
| Shared engine turns out FDA-shaped | rework when the second agency comes | the 085 NHTSA rebuild test in task 3 |
| Users with goods FDA refuses blame the app | support load, reputation | clear wording: FDA decides; the app files and reports |

## Decisions (2026-12-18, Ibrahim: "Approve defaults")

Every question for Ibrahim below is settled at its recommended default:

1. Version 1 programs: food (all processing codes, PN in the entry or already filed), food contact
   (CCW), cosmetics, radiation-emitting products, devices, and disclaimers. Drugs, VME, biologics and
   tobacco wait for a customer.
2. Build starts the week of Jan 11 2027 with the parts that do not touch the wizard; wizard and party
   work only after PR #242 merges.
3. AI suggestions are in version 1, staff-only until the held-out gate passes.
4. Import Alert screening is in version 1 as a warning only (task 13). Dec 31 2026: past refusals first,
   Import Alerts once FDA gives an approved way to read them.
5. FDA parties live in a separate `PgaParty` table, same UI pattern as saved importers.
6. No cargo-release-only (SE first) path in version 1.
7. Prior Notice timing warns, never blocks.
8. This spec is published as a docs-only PR to `staging` (done: PR #295).
9. Ibrahim requests the Product Code Builder API and FEI API keys by email to the OII Web
   Application Tech Team, and the Data Dashboard API key through OII Unified Logon; until then FEI format checks only, refusal data from the CSV download and
   codes from Import Alerts.
10. We code the blind golden-set descriptions in FDA's Product Code Builder and record each path;
    Ibrahim (or a broker he trusts) spot-checks 50 before the release run.
11. The client-rep questions C1-C4 go now, as one short email that Ibrahim sends. Questions F1-F3
    go to FDA ACE Support the same way. Nothing is sent by the build sessions.
12. The second adapter is chosen from customer demand after FDA is live.

## Open questions (as asked)

### For Ibrahim (each with the default I recommend; all decided above)

| # | Question | Recommended default |
|---|---|---|
| Q1 | Which FDA programs are in version 1? | **Food (all processing codes, PN in the entry or already filed), food contact (CCW), cosmetics, radiation-emitting products, devices, and disclaimers.** Drugs, animal drugs and devices (VME), biologics and tobacco in a version 1.1 once a customer asks; they need PG04 and the largest AoC tables. |
| Q2 | When does building start? | **Week of Jan 11 2027** for the parts that do not touch the wizard (engine records, rules, mapper, checks, FDA status in the inbox); wizard and party work only after the foreign IOR PR #242 is merged. |
| Q3 | Do AI suggestions ship in version 1? | **Yes, staff-only until the held-out gate passes.** The code search and product memory ship without them, so the feature does not wait on the evaluation. |
| Q4 | Is Import Alert screening in version 1? | **Yes, as a warning only,** after the wizard work (task 13). |
| Q5 | FDA parties: one book with the saved importers from #242, or a separate one? | **Separate `PgaParty` table, same UI pattern.** FDA roles need FEI, DUNS and registration numbers an importer record does not have; one book can come later if users ask. |
| Q6 | A cargo-release-only path (SE first, summary later) for FDA goods? | **No in version 1.** The app files the AE certified for release, which FDA and CBP accept. Revisit if brokers need release before the summary is ready. |
| Q7 | Prior Notice timing: block or warn when the entry is sent too close to arrival? | **Warn only.** The user may have filed PN through FDA, and arrival times change. |
| Q8 | Publish this spec as a docs-only draft PR to `staging` in the public repo? | **Yes.** It is built only on public FDA and CBP sources and names no staff, prospects, pricing or connection details. |
| Q9 | Request FDA keys for the FEI Portal API and the Data Dashboard API (account and key requests are yours to make)? | **Yes, both, in January.** Until then: FEI format checks only; refusal data from the dashboard's CSV download. |
| Q10 | Who codes the blind golden-set descriptions with FDA's Product Code Builder? | **We code all of them in the builder and record each path; you (or a broker you trust) spot-check 50 before the release run.** |
| Q11 | Send the client-rep questions C1-C4 now, or with the next in-bond or air message? | **Now, as one short email,** so C1's answer is back before the CERT task. |
| Q12 | Which agency is the second adapter, and when? | **Decide from customer demand after FDA is live.** Candidates by what our users ship: EPA (chemicals, engines), APHIS (plants, Lacey Act), NHTSA (vehicle parts; our engine already passed 085). |

### For our CBP client representative (one email, no source settles these)

| # | Question | Why it matters | Default until answered |
|---|---|---|---|
| C1 | What testing and production authorization does CBP require before we transmit PGA data in production? Our certification included FDA scenarios (food with PN in the entry, a food contact article, a disclaimer) and a DOT/NHTSA HS-7 set. (a) Is our production profile enabled for the FDA PGA message set on AE certified for cargo release for every FDA program, or does CBP want further CERT testing (per program, per port, or for SE and AE separately) first? (b) Does each additional agency (EPA, APHIS, NHTSA and others) need its own testing or enablement? CBP's error dictionary has P40 "Invalid PGA Profile". | Decides whether task 12 is a formality or weeks of CERT, and what each later agency costs. | Treat it as needing CERT per program and per agency; `FDA_PGA_PROD_ENABLED` stays false. |
| C2 | Do the HTS query (WL) and HTS file update (VL) records carry the FD1-FD4 flags for every HTS-10 today, or are they still "for future use"? Are we eligible to receive the full HTS extract with PGA indicators, and how is it refreshed? | Authoritative flags vs hints. | Use the WL query if CERT returns FD codes; otherwise hints with warnings only. |
| C3 | For FDA flags, when is a missing-data result P00 (reject) and when PU2 (informational), by entry type and transaction? | Whether our check is an error or a warning on types 01, 03, 11. | Error, since the Flag Enforcement Table lists those types as enforced. |
| C4 | Is the March 2023 draft HTS chapter still the governing spec for the HTS query and update records? | Record layouts we build to. | Build to it; recheck on any CBP update. |

### For FDA ACE Support (public help desk, technical questions only)

| # | Question | Default until answered |
|---|---|---|
| F1 | Does FDA publish the import product codes behind the Product Code Builder as a file or API that software vendors may use, with the name of each level: industry, class, subclass, process indicator and product? | **Answered Dec 21 2026: yes, the PCB API** (see Reference data). Its key was granted Dec 30 2026 and the full list is loaded. |
| F2 | For the FEI Portal API: may a software vendor use it to check FEIs its users enter, and with what limits? | ACE Support does not handle it (Dec 21 2026). The FEI Portal team's mailbox answered only with its FEI-number auto-reply. FDA's FEI API docs route key requests to OIIWebApplicationTechTeam@fda.hhs.gov (email address for the user name, name, organization); asked there with the PCB key request. Format check only until answered and a key is granted (Q9). |
| F3 | The IOM (2026, 6.1.6.1) says a non-food FDA product on an FD3 line can be disclaimed from Prior Notice with AoC `PND`, but PND is not on FDA's AoC list of Oct 14 2026 and the SG deleted it from the food chapters. Is PND still accepted? | **Answered Dec 21 2026: no, not valid since 2015.** Never send PND; file the product's own program data. |
