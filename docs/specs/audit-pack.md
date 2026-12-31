# Spec: the audit pack

Status: built, measured and reviewed; waits for a yes for staging. Builds on `activity-history.md` and `filing-documents.md`.

## Objective

CBP asks a broker for the records of a filing, a client or a period, and gives 30 days (19 CFR 111.25, 163.6). The broker downloads one file that holds all of it and can be read without our app, today and in five years.

Done when:

1. An owner or admin downloads the pack of one filing, of one client, or of all filings sent in a period.
2. It opens offline in any browser: a list of the filings, and a page for each. Nothing in it runs a script or loads from the internet.
3. The CBP messages in it are, letter for letter, those that were sent and received. The one exception is our connection password, which is blanked and said to be.
4. Every file is in a list with its SHA-256 checksum. A stored document that is missing or was changed is named as such, never left out in silence.
5. A pack of 50 entries downloads whole; a download that breaks off never looks complete.
6. Each download is in the history: who, what for, how many filings.

## What is in it

```
index.html                 what was asked for, when, by whom; the filings; what is missing
checksums.txt              in the form `sha256sum -c` reads
filings/<number>/index.html
filings/<number>/messages/01-sent-AE.txt, 02-answer-AX.txt ...
filings/<number>/documents/01-invoice.pdf ...
filings/<number>/entry-summary.pdf      entries only: the data copy the app makes already
client/index.html, client/documents/...    the client's pack only
```

The page of a filing: its data, until when to keep it, the messages in order with their time and state, the approvals, the documents (also the replaced ones, with the reason), and who did what. An entry brings its ISF with it, and its cargo release is part of it.

The client's pages: numbers, powers of attorney, bonds, suppliers and importer checks, with their files.

## Design

**Made while it downloads.** Nothing is stored on the server, so there is no copy to protect or to clean up. Files go in one after the other, so a large pack does not need more memory than a small one. When something fails halfway, the connection is cut. A proxy in between can make that look finished to the browser, so our screen saves a pack only when it ends with the closing record of a zip.

**Limits.** Up to 500 filings and 1 GB of documents. For a client or a period, the screen first says how much it is; over the limit it asks for a shorter period. One pack at a time for each company.

**Whose messages.** Only messages tied to a send of the filing, or matched to it. A CBP message with answers for several filings is stored cut into one row for each; only those rows are taken, never the whole message. An air message stays one row, so it is cut while the pack is made.

**What is not in it is said.** Sends through the gateway we used before, files removed from the client's records, answers we could not tell apart: the first page names them. An answer we hold but could not handle yet is in the pack, marked as such, when it carries the tag of our send. One that carries no tag (air), or stands behind the first in an unread message with several, cannot be traced to a filing until it is handled.

**The password.** Characters 9 to 14 of the first record (A) of a message hold our connection password. The last record (Z) has the same place. Both are replaced by `*` before anything else is done with the text, and so is the password we use now wherever else it stands.

**Names of files** in the pack are ours, made of letters, digits and dashes; the name a file was uploaded with is on the page. All text on the pages is escaped.

**Who.** Owners and admins. The pack holds importer numbers in full, as CBP needs them, and those can be Social Security numbers. The screen says so.

**A period** is by the day the filing was first sent, in Washington. Drafts that never left are not in it. A client and a period can be combined. A pack of one filing can be made of a draft too.

**The words** of the history are those of the screen. The server has its own copy of the two files, and a test fails when they differ.

**Zip** with `fflate`, which is small, has no dependencies and is in our lock file already.

## Tasks

1. The pack of one filing: messages, documents, page, checksums, history. Tests: another company, an operator, the password, a message with several answers, a missing and a changed file, odd file names, HTML in a name.
2. A client and a period, with the count beforehand and the limits.
3. The buttons: on each filing, on the client, and for a period in Settings, Activity.
4. Measure a pack of 50 entries; review; then ask before staging. Measured on Dec 31 2026 with made-up data: 50 entries with their ISFs and 100 documents, 95 MB, under 4 seconds on a Mac; all 200 messages equal to the stored text apart from the password, all checksums right, 344 MB of memory at the highest.

## Boundaries

- Always: record each download; say what is missing.
- Ask first: packs through the public API; keeping packs on the server; sending one to anybody.
- Never: put a password, a key or another company's data in it; say that it fulfils the broker's duty.

## Open questions

1. For a lawyer: whether this form is enough for 163.5 and 111.25.
2. Whether brokers want a list of entry numbers to choose by, beside client and period.
