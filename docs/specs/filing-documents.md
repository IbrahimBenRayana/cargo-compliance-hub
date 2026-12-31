# Spec: documents on every filing, kept as the law asks

Status: ready to build. Builds on the document store (`documents`, `document_links`) and `activity-history.md`.

## Objective

A broker keeps the papers of a filing with the filing, can find them years later, and can show that they are the ones that were there. When CBP asks, nothing is missing because it hung on another record or because somebody removed it.

Done when:

1. An entry, an in-bond and an air waybill hold documents, as an ISF does. An entry made from an ISF also shows the ISF's documents.
2. After a filing was sent, none of its documents can be taken away. One that is wrong is marked as replaced, with a reason, and stays readable.
3. Each filing says until when its documents must be kept, and why.
4. A stored file that is changed or lost after its upload is found and our staff are told.
5. Every upload, download and mark is in the history of the filing.

## What the law asks

| Rule | Says | What we do |
|---|---|---|
| 19 CFR 111.23(b), 163.4 | Five years from the date of entry | The day shown is the entry date plus five years |
| 111.23(b) | A power of attorney until revoked, then five years after that or after the client stops being active, whichever is later | Shown on the power of attorney |
| 111.23(b) | The check of an importer: five years from the check | Shown on the check |
| 163.4 | Shorter for some papers (packing lists), longer for drawback claims | Never shorter than five years; longer only by hand |
| 163.5 | An index, readable copies, one working copy and one backup elsewhere | List and search, checksum, off-site copy of the uploads |
| 111.25, 163.6 | Produce within 30 days | The audit pack, next part |

A lawyer should confirm the table, and what applies to an ISF or an in-bond without an entry. Until then these use the date of arrival, or of the first send where there is none, and the screen says "at least".

## Design

**Nothing is erased.** The app has no way to erase a document, and this adds none. So the date is information: no job deletes when it passes. Erasing after the term, and a hold for a dispute, come only when a customer needs them; the columns `retain_until` and `legal_hold` stay unused until then.

**One store.** New documents of entries, in-bonds and air waybills go straight into `documents` with a link. ISF documents keep going through `filing_documents` and its mirror, so the version before still works. Reading is from `documents` for all.

**One route for all kinds:** `/api/v1/records/:kind/:id/documents` for list, upload, download, remove and replace. The ISF addresses that exist stay and use the same code. What a file is comes from its content. A viewer reads the list and downloads nothing, as in client files. This changes ISF downloads, which a viewer can do today.

**Remove or replace.** Before the first send a document can be removed: hidden, and in the history. From the first send on (the test `deleteDraft` uses, so also a send that failed) it can only be marked as replaced. The check and the change happen under the lock of the filing, so a send at the same moment is seen.

**Kinds of document:** commercial invoice, packing list, bill of lading, certificate of origin, agency document, delivery order, notice from CBP, other. Names already stored keep working.

**Files are read again.** The present check reads each new file once. A second one goes over the oldest-checked files each night, at most a set amount, so that all are read within a month, and tells our staff of a file that is gone or has another checksum.

## Data

`documents` gets `replaced_at`, `replaced_by`, `replaced_reason`, `replaced_by_document_id` and `checked_at`. Only adds.

## Screens

- **Documents** on the entry, in-bond and air pages: the panel the ISF has, made for all. Those from the ISF are listed under "From the ISF" and are changed there.
- Under the title: "Keep until at least Dec 31, 2031 (five years from entry)".
- Replaced ones are folded away at the end, with the reason.

## Tasks

1. Table, service and route for all kinds; list, upload, download, remove, replace; history. Tests: another company, a viewer, a send at the same moment, the ISF through its old address.
2. The date to keep until, for filings, powers of attorney and importer checks.
3. The panel on the entry, in-bond, air and ISF pages.
4. Reading stored files again each night, and telling our staff.
5. Review, then staging.

## Boundaries

- Always: keep the file, check its content, record each download.
- Ask first: erasing anything; storage that costs money; documents through the public API.
- Never: send a document to CBP from here, or say that keeping papers here fulfils the broker's duty.

## Open questions

1. For a lawyer: the table above, and for how long we keep documents after a company leaves.
2. Whether the limit of 10 MB a file is enough for scanned sets. It stays for now.
