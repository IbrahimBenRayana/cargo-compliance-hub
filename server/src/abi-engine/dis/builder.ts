/**
 * One document to CBP's Document Image System as an XML message.
 *
 * Fields: DIS Implementation Guide rev. 55 (Aug 28 2026), p. 31 to 41. Order
 * and required parts: CBP's XML schema (June 2024), which decides where the
 * two differ (docs/specs/dis.md). One document per message, so a bad file
 * never takes another with it.
 *
 * The file goes in last and by itself: `forLog` gives the same message with
 * the file named by its checksum, so no file content is ever stored in the
 * message log.
 */
import { disLabel } from './labels.js';

export type DisAction = 'ADD' | 'REPLACE' | 'DELETE';
/** From CBP's preferred list (guide p. 40). Excel, for CBMA only, is not sent yet. */
export const DIS_EXTENSIONS = ['PDF', 'JPG', 'PNG'] as const;
export type DisExtension = (typeof DIS_EXTENSIONS)[number];

export interface DisSubmission {
  /** Made by us, never used twice; CBP repeats it in its validation. */
  messageId: string;
  sentAt: Date;
  /** As in the ABI A record. */
  transmitter: { filer: string; port: string };
  /** As in the ABI B record. */
  preparer: { filer: string; port: string };
  /** Port the document is meant for, usually the port of entry. */
  portCode?: string;
  action: DisAction;
  transaction:
    | { kind: 'entry'; filer: string; /** 8 digits: number and check digit. */ number: string; /** The DIS reference on a release correction or cancellation (SE20). */ reference?: string }
    | { kind: 'bill'; scac: string; number: string; house?: string; reference?: string };
  /** number: the Action Identification Number of CBP's notice. unknown: CBP asked without one. */
  request: { kind: 'unsolicited' } | { kind: 'unknown' } | { kind: 'number'; id: string };
  sender: { name: string; email: string; phone?: string };
  document: {
    /** Never used twice; CBP repeats it in its review. */
    id: string;
    label: string;
    /** Never used twice. */
    fileName: string;
    extension: DisExtension;
    description?: string;
    comment?: string;
    /** Agencies that should see it besides the one that owns it. */
    agencies?: string[];
  };
}

export interface DisIssue { field: string; message: string }

export class DisValidationError extends Error {
  constructor(readonly issues: DisIssue[]) {
    super(`DIS message not valid: ${issues.map((i) => `${i.field}: ${i.message}`).join('; ')}`);
    this.name = 'DisValidationError';
  }
}

export interface BuiltDis {
  /** The message to send. No file only for a withdrawal. */
  withFile(file: Buffer | null): string;
  /** How many bytes that will be, with a file of this size. */
  lengthWith(fileBytes: number): number;
  /** The same message for the log and the dry run, without the file's content. */
  forLog(file: { sha256: string; bytes: number } | null): string;
}

const eastern = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', hourCycle: 'h23', timeZoneName: 'longOffset',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
});
/** U.S. Eastern time with its offset (guide p. 32). */
export function easternTime(at: Date): string {
  const p = Object.fromEntries(eastern.formatToParts(at).map(({ type, value }) => [type, value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}${p.timeZoneName.replace('GMT', '')}`;
}

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
/** ASCII only, so the character set of the queue cannot change a name. */
const escape = (text: string): string => text.replace(/[&<>"']/g, (c) => ENTITIES[c]).replace(/[^\x20-\x7e]/gu, (c) => `&#${c.codePointAt(0)};`);

/** An element; left out when it has no content. */
const el = (name: string, content: string | undefined): string => (content ? `<DIS:${name}>${content}</DIS:${name}>` : '');
const value = (name: string, text: string | undefined): string => el(name, text && escape(text));

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\ud800-\udfff\ufffe\uffff]/u;

function issuesOf(s: DisSubmission): DisIssue[] {
  const issues: DisIssue[] = [];
  const need = (field: string, ok: boolean, message: string) => { if (!ok) issues.push({ field, message }); };
  const text = (field: string, v: string | undefined, max: number, required = false) =>
    need(field, v === undefined ? !required : (!required || v.trim() !== '') && v.length <= max && !CONTROL.test(v), `${required ? 'must be' : 'can be'} up to ${max} characters on one line`);
  const filer = (field: string, v: string) => need(field, /^[A-Z0-9]{3}$/.test(v), 'must be a 3-character filer code');
  const port = (field: string, v: string) => need(field, /^\d{4}$/.test(v), 'must be a 4-digit port code');

  text('messageId', s.messageId, 50, true);
  filer('transmitter.filer', s.transmitter.filer);
  port('transmitter.port', s.transmitter.port);
  filer('preparer.filer', s.preparer.filer);
  port('preparer.port', s.preparer.port);
  if (s.portCode !== undefined) port('portCode', s.portCode);
  if (s.transaction.kind === 'entry') {
    filer('transaction.filer', s.transaction.filer);
    need('transaction.number', /^\d{8}$/.test(s.transaction.number), 'must be the 8 digits of the entry number');
  } else {
    need('transaction.scac', /^[A-Z0-9]{2,4}$/.test(s.transaction.scac), 'must be the code of the bill issuer');
    text('transaction.number', s.transaction.number, 100, true);
    text('transaction.house', s.transaction.house, 20);
  }
  text('transaction.reference', s.transaction.reference, 50);
  if (s.request.kind === 'number') text('request.id', s.request.id, 30, true);
  text('sender.name', s.sender.name, 100, true);
  need('sender.email', s.sender.email.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(s.sender.email), 'must be an email address');
  text('sender.phone', s.sender.phone, 30);

  const d = s.document;
  text('document.id', d.id, 50, true);
  need('document.label', disLabel(d.label) !== undefined, 'is not a document we can send to CBP');
  const known = DIS_EXTENSIONS.includes(d.extension);
  need('document.extension', known, `must be one of ${DIS_EXTENSIONS.join(', ')}`);
  if (known) {
    need('document.fileName', d.fileName.length <= 200 && !CONTROL.test(d.fileName) && !/[&'<>"%/\\]/.test(d.fileName) && d.fileName.toUpperCase().endsWith(`.${d.extension}`), `must be up to 200 characters, end in .${d.extension.toLowerCase()} and have none of & ' < > " % / \\`);
  }
  text('document.description', d.description, 50);
  text('document.comment', d.comment, 100);
  need('document.agencies', (d.agencies ?? []).every((a) => /^[A-Z]{3}$/.test(a)), 'must be 3-letter agency codes');
  return issues;
}

const REQUEST = { unsolicited: 'UNSOLICITED', unknown: 'UNKNOWN' } as const;

/** Throws DisValidationError with every problem at once. */
export function buildDisMessage(s: DisSubmission): BuiltDis {
  const issues = issuesOf(s);
  if (issues.length > 0) throw new DisValidationError(issues);

  const { transaction: t, document: d, request: r } = s;
  const owner = disLabel(d.label)!.agency;
  const withdrawal = s.action === 'DELETE';
  const header = value('MessageID', s.messageId) + value('MessageType', 'DocumentSubmission') + value('SentDateTime', easternTime(s.sentAt))
    + value('TransmitterID', s.transmitter.filer) + value('TransmitterSiteCode', s.transmitter.port)
    + value('PreparerID', s.preparer.filer) + value('PreparerSiteCode', s.preparer.port);
  // SINGLE_TXN needs a filer code and entry number; anything else is CONTINUOUS (guide p. 35).
  const transaction = t.kind === 'entry'
    ? value('TransactionCategory', 'SINGLE_TXN') + el('Entry', value('EntryNumber', t.number) + value('Filer', t.filer) + value('ReferenceNumber', t.reference))
    : value('TransactionCategory', 'CONTINUOUS') + el('Bill', value('SCAC', t.scac) + value('BillNumber', t.number) + value('HouseBillNumber', t.house) + value('ReferenceNumber', t.reference));
  const request = r.kind === 'number'
    ? value('CBPRequestID', r.id) + value('CBPRequestType', 'ACEActionNumber')
    : value('CBPRequestID', REQUEST[r.kind]);
  const document = el('DocumentHeader', value('DocumentID', d.id) + value('DocumentLabel', d.label) + value('CompleteFileName', d.fileName)
      + value('FileExtensionType', d.extension) + value('DocumentDescription', d.description) + value('DocPreviouslySubmitted', s.action === 'ADD' ? 'N' : 'Y'))
    // The guide requires the list, the schema an agency in it: the owner sees the document anyway.
    + el('GovtAgencyList', [...new Set([owner, ...(d.agencies ?? [])])].map((a) => value('GovtAgency', a)).join(''))
    + value('Comment', d.comment);

  const before = '<?xml version="1.0" encoding="UTF-8"?><DIS:MessageEnvelope xmlns:DIS="http://cbp.dhs.gov/DIS">'
    + `${el('MessageHeader', header)}<DIS:MessageBody><DIS:DocumentSubmissionPackage>`
    + value('SubmittedToPortCode', s.portCode) + value('ActionCode', s.action) + el('TradeTransaction', transaction) + el('CBPRequest', request)
    + el('SenderPOCInfo', value('SenderPOCName', s.sender.name) + value('SenderPOCEmail', s.sender.email) + value('SenderPOCPhoneNumber', s.sender.phone))
    // For a withdrawal the guide wants no DocumentObject and the schema one: it is there, and empty.
    + `<DIS:DocumentData>${document}<DIS:DocumentObject>`;
  const after = '</DIS:DocumentObject></DIS:DocumentData></DIS:DocumentSubmissionPackage></DIS:MessageBody></DIS:MessageEnvelope>';

  return {
    withFile(file) {
      if (withdrawal ? file !== null : !file || file.length === 0) throw new Error(withdrawal ? 'A withdrawal carries no file' : 'The file is missing or empty');
      return before + (file?.toString('base64') ?? '') + after;
    },
    // All of it is ASCII.
    lengthWith: (fileBytes) => before.length + 4 * Math.ceil(fileBytes / 3) + after.length,
    forLog: (file) => before + (file ? `[file: ${file.bytes} bytes, sha256 ${file.sha256}]` : '') + after,
  };
}
