# Spec: sending documents to CBP (DIS), native

Status: approved December 31, 2026; being built, off by default. Not certified by CBP: no product or marketing copy may say that we send documents to CBP until it is.

## Objective

CBP asks for papers about an entry: an invoice, a packing list, a certificate. Today the app tells the broker so and leaves them to send the papers elsewhere. With this, the broker sends them from the entry through our own engine to CBP's Document Image System (DIS), and sees whether CBP took them.

Done when:

1. A broker picks a document on an entry, says what it is, sees exactly what will be sent, and sends it.
2. A request from CBP on the entry has a button that answers it, with CBP's request number already filled in.
3. The entry shows, for each document sent: waiting, received, refused with CBP's reason, or CBP's later review result.
4. A correction or cancellation of a release that needs a document sends the document first, with the same reference.
5. Staff can build and send every DIS test message from the certification console, to CBP's test system only, and see the exact message first without sending.
6. With the switch off, nothing changes for anyone.

## What CBP requires

Sources are at the end. "IG" is the DIS Implementation Guide, revision 55, August 28, 2026, with its page.

### How it travels

| Point | Rule | Source |
|---|---|---|
| Ways in | An XML message by MQ, secure FTP or web service. Some documents also by email | IG 24 |
| Ways back | XML over MQ for the first three, if the sender has an outbound queue; by email for email | IG 24 |
| Connection | Same address and queue manager as other MQ applications; one inbound queue for everybody, one outbound queue per port and filer code | IG 24, 25 |
| Security agreement | An existing one covers MQ, FTP and web service | IG 15 (revision 18) |
| Size | 100 MB per message. Base64 adds a third, so about 73 MB of files | IG 24 |
| Pages | No limit stated | |

**We use MQ.** We have that connection, FTP and web service need another one, and their answers come back over MQ anyway. Email is not used: its answers would not reach the app.

CBP still has to confirm that our connection may use the DIS queues and that our outbound queue exists (question 2).

### The message

One `MessageEnvelope` (namespace `http://cbp.dhs.gov/DIS`) with a header and one `DocumentSubmissionPackage`:

| Part | Content | Source |
|---|---|---|
| Header | `MessageID` (unique, up to 50), type `DocumentSubmission`, time sent (U.S. Eastern), and the transmitter's and preparer's code and port, as in the ABI A and B records | IG 31, 32 |
| `ActionCode` | `ADD`, `REPLACE` or `DELETE` | IG 34 |
| `TradeTransaction` | What the document is about: an entry, entry summary, bill, ISF, export number or FTZ admission | IG 34 to 37 |
| `CBPRequestID` | The Action Identification Number from CBP's notice; `UNSOLICITED` when nobody asked; `UNKNOWN` when CBP asked without a number | IG 37, 40 |
| `DocumentHeader` | `DocumentID` (up to 50, never used again), label, file name (never used again; not `& ' < > " % /`), type | IG 38 |
| `GovtAgencyList` | The agencies that may see it | IG 34 to 40, schema |
| `DocumentObject` | The file, base64 | IG 40 |

We send one document per message, so that one bad file never takes another with it.

Preferred file types: PDF, GIF, PNG, JPG, and Excel for some programs. TIF is discouraged (IG 40, 41).

### Labels

Every document carries a label from Appendix A (IG 52 to 90). The ones a broker needs most:

| Our kind | CBP label | Code |
|---|---|---|
| Commercial invoice | `COMMERCIAL_INVOICE` | CBP02 |
| Packing list | `PACKING_LIST` | CBP01 |
| Bill of lading | `BILL_OF_LADING` | CBP11 |
| Pro forma invoice | `PROFORMA_INVOICE` | CBP13 |
| Certification of origin, outside the older agreements | `CERTIFICATION_OF_ORIGIN` | CBP164 |
| Entry summary package | `ENTRY_SUMMARY_PACKAGE` | CBP20 |
| Notice to Mark (Form 4647) answer | `CBPF_4647` | CBP25 |
| Photo | `PHOTO_OR_IMAGE` | CBP37 |
| APHIS certificates, supporting papers, permits | `APH_CERT_STAT_DOCS`, `APH_SUPPORTING_DOCS`, `APH_PERMIT_APP_DOCS` | APH01 to APH03 |
| Other | `OTHER` | CBP03 |

The table in the engine has the 40 labels an import entry needs, word for word from Appendix A. It leaves out what is removed, "for CEEs use only", "internal government use only" or "not for trade use", and what this version does not send (drawback, vessel, export, CBMA). The Federal Register notice (80 FR 62082) names the guide's list as the complete list of what may be sent. The broker always confirms the label. APHIS warns when it does not match the document named in the entry's agency data.

### When a document may be sent

- Needed for the **release**: with or without a request.
- Supporting the **entry summary**: only when CBP asks.
- Copies must be legible, complete and unaltered, and the originals are kept under 19 CFR Part 163.

All three are from 80 FR 62082 (October 15, 2015).

### How CBP asks

| Notice | Means | Today in the app | Answer by DIS |
|---|---|---|---|
| Summary status (UC), type 1 | Invoice data | Told to the broker | Yes |
| UC, type 2 | Entry summary package | Told to the broker | Yes |
| UC, type 3 | Specific documents | Told; points to the import specialist or the ACE Portal | Not settled (question 6); stays as it is |
| Release status (SO) 96 | A document for this entry | Told, with the document type | Yes |
| SO 84, 85 | A document before a correction or cancellation | Told | Yes |
| SO, agency status 10 | An agency wants a document | Shown on the agency status | From the document itself ("Yes, without a number"), if Appendix A has a label for that agency; the notice has no button of its own |

**FDA is not in Appendix A.** FDA takes its documents through its own system, ITACS. A request from FDA keeps its present "Open FDA ITACS" link and never offers DIS.

### Correction or cancellation of a release

The release message says "document sent" with an indicator (SE13) and a reference we choose (SE20, qualifier `DIS`), unique per entry. The document goes **before** that message and carries the same reference. A reference is never used for another document of the entry, so with one document per message each has its own.

In the app a correction of the release is a replacement of an entry that was filed together with it. That replacement has room for four references (Entry Summary Create/Update, ESF-21, ESF-41 and ESF-56). A release sent on its own, and the cancellation of a release, cannot be corrected or sent from the app yet (`release-first.md`), so there a document can answer CBP's request, and the correction or cancellation itself is made in ACE.

### In-bond

The current schema has no field for an in-bond number; the 7512 number was removed in 2014 (IG 19). An in-bond document can only be tied to its bill. Not in the first version (question 7).

### How CBP answers

1. **Validation**, for the message and for each document: `PASSED` or `FAILED` with text (IG 42 to 47). It repeats our `MessageID` and `DocumentID`. Passed means the basic checks only. It is **not** acceptance.
2. **Review**, later and only sometimes: `ACCEPTED`, `REJECTED` or `UNDER_REVIEW`, a comment, and a reason such as poor image quality, no matching transaction or an incomplete set (IG 48 to 51). CBP says that not every document gets one (CSMS 60341431).

A slow answer is no reason to send again.

### Where the guide and the schema differ

The schema decides, and CBP is asked (question 4).

| Point | Guide | Schema (June 2024 package) |
|---|---|---|
| `PackageIdentifier` | Present; needed for CBMA | Absent |
| Contact of the sender | Not described | Name and email required |
| `DocumentObject` on `DELETE` | Leave out | Required |
| Agency list | Required | Optional, but not empty when present |
| Order in the document header | Differs | Decides |
| Sample messages | Said to be in the package | None in it |

### Certification

CBP requires a test before production. We found no published DIS test script or number of tests, so CBP has to give us one. Our own list, to be ready before then:

| # | Test | Expected |
|---|---|---|
| 1 | Unsolicited invoice on an entry, PDF | Passed |
| 2 | The same with JPG and PNG | Passed |
| 3 | Answer to a request, with its number | Passed |
| 4 | Answer to a request without a number (`UNKNOWN`) | Passed |
| 5 | Packing list tied to a bill | Passed |
| 6 | `REPLACE`, then `DELETE` | Passed |
| 7 | APHIS document with the agency named | Passed |
| 8 | Document with a reference, then a release correction with it | Passed; correction processed |
| 9 | Unknown label; repeated `DocumentID`; unknown entry | Failed, with a reason we show |
| 10 | A file near our size limit | Passed |
| 11 | A review result from CBP | Shown on the document |

## What we have and what is new

| Part | Have | New |
|---|---|---|
| Connection | MQ bridge with an ABI and an air channel; air already carries raw text | A `dis` channel with an MQ connection of its own, so that a large document holds up no filing; its limits; reading its answers |
| Limits | Bridge: 8 MB per request, 1 MB per air message, 4 MB per answer | 20 MB for `dis` only. **CBP's channel file has to allow it too**: on a local queue manager 14 MB passed with a 100 MB channel, and was refused at once, with nothing queued, with the usual 4 MB one (question 5) |
| Sending once | `transmitNative`: claim, record, off-site copy, no blind resend | A form of it that keeps the files out of the stored message |
| Requests | UC and SO are read, and people are told | The request number is kept with the notice; the requests are read from CBP's messages, not stored a second time |
| Release correction | The engine can write the indicator and checks for the reference | A replacement of the entry sets them for documents sent ahead of it |
| Documents | On an ISF: 10 MB per file, content checked | Documents on entries are on staging; the screens here use them |
| Certification console | Release, summary, ISF and air | A DIS card |
| XML | A parser is installed (`fast-xml-parser`) | Builder and reader for DIS |

## Design

### In the app

**From the documents of an entry.** Each document has "Send to CBP". It opens a short form: what the document is (our kind chosen in advance), which earlier document it takes the place of, which other agencies need it, and which request it answers. Under it: the file name CBP will see, the entry number, the size. "Send" is the only button that transmits.

**From a request.** The documents of the entry list what CBP asked for, each with "Send documents": it asks which document, then opens the same form with the request chosen. The notice on the entry and in the inbox leads there. The request is marked as answered only when CBP's validation passes, and says "sent, waiting for CBP" until then.

CBP's system can ask for the invoices or the package without a number and send a copy with the number later (UC chapter, ESS-23, Note 2). The two are one request. A request an officer made is always its own. A document that CBP refuses or rejects does not answer a request. CBP's number is the entry's own, so several requests can share it, also two of an officer on one day, which then differ only in their words: a document sent with the number typed in answers only a request that came before it and asks for that kind of document.

**For a correction.** Where the app can send one, the form has "It supports a correction I still have to send". The next replacement then names the document, unless CBP refused or rejected it or another took its place. If CBP has not confirmed the document yet, the sender is asked first. A correction that CBP rejects (the summary, its release part, or the request later with SO 86) or never got does not use the document up: the next one names it again. A document that takes the place of one meant for a correction is meant for it too, also when CBP rejected the first one. When the correction that named the first one is still open or was taken, the next one names the new copy only if CBP turns that one down. A document CBP already has can be sent once more for a correction. When more than four wait, the last four go and the sender is told.

**Stopped before sending, in plain words:** a file type or size CBP or we do not take; an entry CBP does not have yet; an entry summary document that nobody asked for; the same file already sent with the same label, unless another copy took its place since. All of this goes by the entry number CBP has: what was sent under an earlier number is shown with that number and does not count.

**What the broker sees per document:**

| State | Words |
|---|---|
| Sent, no answer | Sent, waiting for CBP |
| Validation passed | CBP received it. This is not an approval |
| Validation failed | CBP refused it: (CBP's text) |
| Review accepted | CBP accepted it |
| Review rejected | CBP rejected it: (reason, comment). Send a better copy |
| Under review | CBP is reviewing it |
| Not certain that it left | We are checking whether CBP has it. Do not send it again |

A refusal or rejection also goes to the inbox. A document that was sent cannot be removed, only replaced (`filing-documents.md`); its replacement goes to CBP as `REPLACE` only when the broker sends it.

### In the server

**Engine** (`server/src/abi-engine/dis/`): label table, builder, reader. No database, no network. The builder writes in schema order and escapes all text. The reader refuses document types and entities (XXE) and has a size limit.

**`dis_submissions`** (only adds): organization, entry, document, label, agencies, action, `disDocumentId`, file name sent, request, reference, SHA-256 and size of the file as sent, state, CBP's texts, times. One row is one message, never sent twice. `answers` is the notice it answers and `carried_by` the correction that last named it. Its row in `cbp_transmissions` says whether it left, and that row's correlation tag is the `MessageID`. `disDocumentId` is the row's own id; a replacement or withdrawal carries that of the document it is about (question 8).

**Files stay out of the message log.** `cbp_transmissions.wire_text` holds the message with the file replaced by its SHA-256 and size. The file is in the document store. When off-site copies are on, the encrypted copy made before each send has the file beside that message; after a restore the report names a file that is not here and the copy that has it. Before a send the file is read, compared with its stored SHA-256, and refused if it differs. This way the exact message can be made again.

**Answers.** Validation is matched on `MessageID`, review on `DocumentID` and, when several messages carried it, the file name; both only to a submission of the same environment. An answer that matches nothing is kept and our staff are told. A review never goes back to an earlier state because messages arrive out of order: CBP's own time in the message decides. A clear answer settles an unclear one; answers that say the opposite stay for our staff. When CBP answers what our staff had marked as not received, the document gets what the answer says and our staff are told.

**Limits at first.** 10 MB per file, as uploads have now; one file per message; PDF, JPG, PNG. Excel comes with CBMA, if a customer needs it. Word, WebP, CSV and text files are refused with "Save it as PDF". The whole server sends one document at a time and looks at two, because a large one takes memory and time that filings need; who waits too long is told that nothing was sent.

### Security

- Only people who may send the entry may send its documents. Every lookup includes the organization.
- The type is read from the content, not the name. The name sent to CBP is made by us.
- File content never goes into a log, an error or the message log.
- Each send, answer and download is in the history of the entry.
- When approvals are on, sending a document needs one, as a filing does (decision 2).

### Switch

`DIS_NATIVE` = `off` (default), `staff`, `all`. `DIS_PROD_ENABLED` = `false` (default) refuses CBP production whatever the switch says. Certification sends always refuse production. `DIS_CERT_SEND` = `false` (default) keeps the tests from CBP's test system too, until CBP is ready and Ibrahim says go: they can be built and looked at. It opens the documents of entries to CBP's test system too, for whoever `DIS_NATIVE` lets in, as their entries go there already. Off is the rollback; answers to what was already sent are still read.

## Tasks

Each is one PR to `staging`, off by default.

| # | Task | Done when | Needs |
|---|---|---|---|
| 1 | Engine: label table, builder, reader | Built messages pass CBP's schema in tests; every answer form is read; hostile XML is refused | |
| 2 | Bridge: `dis` channel | A 14 MB message passes a local queue unchanged; ABI and air limits are as before | |
| 3 | Switch, table, sending service, dry run | The dry run shows the exact message; the message log has no file content; a changed file is refused | 1, 2 |
| 4 | Reading answers | All states above, out of order and repeated, on a real database | 3 |
| 5 | Certification card | The tests can be built and dry-run; sending is off until CBP is ready and Ibrahim says go | 3, 4 |
| 6 | Sending from an entry | Broker flow works end to end against the local loopback; answers are in the history of the entry; `DIS_PROD_ENABLED` is checked | 4, documents on entries on staging |
| 7 | Answering requests, and correction or cancellation with a document | Button on UC 1 and 2, SO 84, 85, 96; the document goes before the correction | 6 |
| 8 | Security and code review, then check on staging | No open finding; switch `staff` on staging | 7 |

Tasks 1 to 5 are all that certification needs and do not wait for the screens.

## Commands and tests

```bash
npm --prefix server test
```

```bash
npx tsc --noEmit -p tsconfig.app.json
```

```bash
npx tsc --noEmit -p server/tsconfig.build.json
```

- Unit: builder and reader against CBP's schema, one test per rule above, names with special characters.
- Database: one claim per submission, another organization, repeated and early answers, approval.
- Bridge: real local queue, large message, unchanged bytes.
- Browser: sending from an entry, answering a request, each state, on desktop and phone.

Code follows its neighbours: engine as `abi-engine/airAms`, console as `services/cbp/airAmsCert.ts`.

## Boundaries

- **Always:** show the message before a certification send; cite the guide in the engine; say "received", never "accepted", after validation.
- **Ask first:** any send to CBP's test system; switching on anywhere; more than 10 MB; storage that costs money.
- **Never:** send again by itself; send a document nobody chose; use DIS for FDA; claim certification before CBP gives it.

## Not in this spec

Email to DIS, drawback, export and vessel documents, CBMA and USMCA packages, FTZ, in-bond, ISF bond documents, documents through our public API.

## Decisions (Ibrahim, December 31, 2026)

1. First version for entries only, the rest later.
2. Approval before sending also covers documents, where a company has it on.
3. 10 MB per file at first.

## Questions for CBP

1. Who tests DIS with us, with which script, and on which test entries and bills?
2. May our MQ connection use the DIS queues in test and production, and does our outbound queue exist?
3. For a customer's entry sent by us as service center: whose code and port go in transmitter and preparer?
4. Which schema version is current, and where are the sample messages? Which side is right on each difference above?
5. Largest MQ message on our connection, and the character set and format CBP expects?
6. May a type 3 request (specific documents) be answered through DIS?
7. How should a document about an in-bond be tied to it?
8. Which field names the document that a `REPLACE` or `DELETE` is about? The guide says that `DocumentID` and the file name are never repeated (IG 38). We repeat the `DocumentID`, and on a `DELETE` also the file name.
9. May one correction name several documents, each with its own reference? After SO 84, is the document alone enough, or does the correction have to be sent again with the reference?

## Sources

- DIS Implementation Guide, revision 55, August 28, 2026: https://www.cbp.gov/document/guidance/ace-dis-implementation-guide
- DIS XML schema package: https://www.cbp.gov/document/guidance/ace-dis-xml-schema
- 80 FR 62082, October 15, 2015, use of DIS in ACE: https://www.federalregister.gov/citation/80-FR-62082
- CSMS 60341431, status messages after review: https://content.govdelivery.com/accounts/USDHSCBP/bulletins/398bcb7
- ACE CATAIR, Cargo Release; Entry Summary Status Notification (UC); Cargo Release Status Notification (SO): https://www.cbp.gov/trade/ace/catair
- APHIS Core message set guide, document warnings: https://www.cbp.gov/trade/ace/catair
- FDA ITACS: https://www.fda.gov/industry/import-systems/itacs-questions-answers
- 19 CFR Part 163: https://www.ecfr.gov/current/title-19/chapter-I/part-163
