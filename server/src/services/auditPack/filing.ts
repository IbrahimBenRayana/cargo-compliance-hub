/** One filing in the pack: its page, its messages, its documents. */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { prisma } from '../../config/database.js';
import logger from '../../config/logger.js';
import { withoutSsn } from '../clients/clientRecords.js';
import { heldFiling, SUBMISSIONS, type FilingKind } from '../deleteDraft.js';
import { uploadsDir } from '../docExtraction/store.js';
import { keepUntil } from '../documents/keepUntil.js';
import { entrySummaryPdf, WITH_FILER } from '../entrySummaryPdf.js';
import { filingHistory, type HistoryLine } from '../history/read.js';
import { factWords, fieldWords, valuesMissing, valueWords, whatWords, whoDid } from '../history/words/historyWords.js';
import { messagesOf } from './messages.js';
import { clock, html, link, page, problems, table, time } from './pages.js';
import type { ZipOut } from './zip.js';

export const KIND_WORDS: Record<FilingKind, string> = { filing: 'ISF', abi_document: 'Entry', inbond_filing: 'In-bond', air_house_waybill: 'Air waybill' };
const DOCUMENTS: Record<string, string> = { commercial_invoice: 'Commercial invoice', packing_list: 'Packing list', bol: 'Bill of lading', certificate_of_origin: 'Certificate of origin', agency: 'Agency document', delivery_order: 'Delivery order', cbp_notice: 'Notice from CBP' };
const KEPT_FROM = { entry: 'the entry', arrival: 'the arrival date', sent: 'the day it was sent' };
/** What a stored file may be called at its end. */
const ENDING = /\.(pdf|jpg|png|webp|doc|xls|docx|xlsx|csv|txt)$/;
const SENT_AS: Record<string, string> = { REQUESTED: 'Asked for', OWN_SEND: 'Sent by someone who may approve', EMERGENCY: 'Sent without approval, as an emergency' };
const APPROVAL: Record<string, string> = { REQUESTED: 'waiting', APPROVED: 'approved', RETURNED: 'sent back', USED: 'sent', CANCELLED: 'ended' };
const STATUS: Record<string, string> = {
  QUEUED: 'Not sent yet', SENDING: 'Being sent', SENT: 'Sent, no answer yet', UNKNOWN: 'It is not known whether CBP got it', ACCEPTED: 'Accepted', REJECTED: 'Rejected', CONDITIONAL: 'Answered, not final', FAILED: 'Did not leave: CBP did not get it', NOT_RECEIVED: 'CBP did not have it', UNHANDLED: 'Received, but not handled by MyCargoLens yet',
  DOCUMENT_RECEIVED: 'Received by CBP, which is not an approval', DOCUMENT_UNDER_REVIEW: 'CBP is reviewing it', DOCUMENT_ACCEPTED: 'Accepted', DOCUMENT_REJECTED: 'Rejected', DOCUMENT_REFUSED: 'Refused',
};
/** Meant for CBP, which does not have it. */
const NOT_THERE = new Set(['QUEUED', 'FAILED', 'NOT_RECEIVED']);
const two = (n: number) => String(n).padStart(2, '0');
/** Safe as the name of a file on every system, and as part of a path. */
export const safe = (s: string) => s.normalize('NFKD').replace(/[^A-Za-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);

interface About { number: string | null; status: string; client: string | null; isf: string | null; data: object }
async function aboutOf(orgId: string, kind: FilingKind, id: string): Promise<About> {
  const where = { id, orgId };
  const client = { select: { name: true } };
  if (kind === 'abi_document') {
    const e = await prisma.abiDocument.findFirstOrThrow({ where, include: { client, cargoRelease: { select: { status: true, acceptedAt: true, releaseDate: true, summaryDue: true } } } });
    return { number: e.entryNumber, status: e.status, client: e.client?.name ?? null, isf: e.filingId, data: { entryType: e.entryType, sentAt: e.sentAt, respondedAt: e.respondedAt, cargoRelease: e.cargoRelease, ...(e.payload as object) } };
  }
  if (kind === 'filing') {
    const { client: c, id: _id, orgId: _org, version: _v, lastEditor: _l, createdById: _c, clientId: _cl, lastTransmissionId: _t, pendingChanges: _p, rejectedChanges: _r, status, ...data } = await prisma.filing.findFirstOrThrow({ where, include: { client } });
    return { number: data.houseBol || data.masterBol, status, client: c?.name ?? null, isf: null, data };
  }
  if (kind === 'inbond_filing') {
    const i = await prisma.inbondFiling.findFirstOrThrow({ where, include: { client, events: { select: { action: true, status: true, occurredAt: true }, orderBy: { occurredAt: 'asc' } } } });
    return { number: i.inbondNumber, status: i.status, client: i.client?.name ?? null, isf: null, data: { entryType: i.entryType, submittedAt: i.submittedAt, acceptedAt: i.acceptedAt, arrivedAt: i.arrivedAt, exportedAt: i.exportedAt, cancelledAt: i.cancelledAt, events: i.events, ...(i.payload as object) } };
  }
  const a = await prisma.airHouseWaybill.findFirstOrThrow({ where });
  return { number: `${a.mawbPrefix}-${a.mawbSerial} ${a.hawbNumber}`, status: a.status, client: null, isf: null, data: { sentAt: a.sentAt, ...(a.payload as object), carrierDetail: a.carrierDetail } };
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** Every value that is filled in, with the path to it. Lines are numbered from 1, as on the screen. */
export function* filledIn(v: unknown, at = ''): Generator<[field: string, value: string]> {
  if (v === null || v === undefined || v === '' || (typeof v === 'string' && UUID.test(v))) return;
  if (v instanceof Date) yield [at, v.getTime() % 86_400_000 === 0 ? valueWords(v.toISOString()) : clock(v)];
  else if (typeof v === 'object') for (const [k, x] of Object.entries(v)) yield* filledIn(x, `${at && `${at}.`}${Array.isArray(v) ? Number(k) + 1 : k}`);
  else yield [at, valueWords(v, at)];
}

export interface PackedFiling { kind: FilingKind; number: string; client: string | null; status: string; folder: string; keepUntil: string | null; messages: number; documents: number; test: boolean; problems: string[] }

/** The ISF an entry was made from, for the pack to bring along. */
export const isfOf = async (orgId: string, kind: FilingKind, id: string): Promise<string | null> =>
  (kind === 'abi_document' ? (await prisma.abiDocument.findFirst({ where: { id, orgId }, select: { filingId: true } }))?.filingId ?? null : null);

/** The days it was handed to the gateway to CBP we used before. Those messages were not ours, so we do not have them as they were sent. */
async function gatewayDays(orgId: string, id: string): Promise<string[] | null> {
  const [calls, isf, entry] = await Promise.all([
    prisma.submissionLog.findMany({ where: { orgId, method: 'POST', AND: [{ OR: [{ filingId: id }, { correlationId: id }] }, { OR: SUBMISSIONS.map((url) => ({ url: { startsWith: url } })) }] }, select: { createdAt: true }, orderBy: { createdAt: 'asc' } }),
    prisma.filing.count({ where: { id, orgId, ccFilingId: { not: null } } }),
    prisma.abiDocument.count({ where: { id, orgId, ccDocumentId: { not: null } } }),
  ]);
  if (calls.length === 0 && isf + entry === 0) return null;
  return [...new Set(calls.map((c) => c.createdAt.toLocaleDateString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric' })))];
}

/** Files by the id they are linked to, oldest first, with a checksum that is compared to the one of the upload. */
export async function addDocumentsOf(zip: ZipOut, orgId: string, entityType: string, ids: string[], folder: string, wrong: string[], within = 'documents') {
  const documents = await prisma.document.findMany({ where: { orgId, deletedAt: null, links: { some: { entityType, entityId: { in: ids } } } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], include: { uploadedBy: { select: { firstName: true, lastName: true, email: true } } } });
  const rows = [];
  for (const [i, d] of documents.entries()) {
    const name = withoutSsn(d.fileName);
    const bytes = await readFile(path.join(uploadsDir(), d.storagePath)).catch((err) => { logger.error({ err, documentId: d.id }, '[AuditPack] A stored file could not be read'); return null; });
    const file = `${within}/${two(i + 1)}-${safe(name.replace(/\.[^.]*$/, '')) || 'document'}${ENDING.exec(d.storagePath)?.[0] ?? ''}`;
    if (!bytes) wrong.push(`The document "${name}" is missing: its stored file could not be read.`);
    else {
      if (d.sha256 && createHash('sha256').update(bytes).digest('hex') !== d.sha256) wrong.push(`The document "${name}" is not the file that was uploaded: its checksum is different.`);
      await zip.add(`${folder}/${file}`, bytes);
    }
    rows.push({ ...d, name, file: bytes ? file : null, by: d.uploadedBy ? [d.uploadedBy.firstName, d.uploadedBy.lastName].filter(Boolean).join(' ') || d.uploadedBy.email : '' });
  }
  return rows;
}
export const documentTable = (rows: Awaited<ReturnType<typeof addDocumentsOf>>) => (rows.length === 0 ? html`<p>None.</p>` : table(['File', 'Kind', 'Added', 'By', 'Replaced'], rows.map((d) => [
  d.file ? link(d.file, d.name) : `${d.name} (missing)`, DOCUMENTS[d.documentType] ?? 'Other', time(d.createdAt), d.by, d.replacedAt && [time(d.replacedAt), `: ${d.replacedReason ?? ''}`],
])));

export const historyTable = (lines: HistoryLine[]) => table(['Time', 'Who', 'What', 'Details'], lines.map(({ at, ...rest }) => {
  const l = { ...rest, at: at.toISOString() };
  return [time(at), whoDid(l), whatWords(l), [
    factWords(l).map((f) => html`<p>${f}</p>`),
    l.changes.map((c) => html`<p>${fieldWords(c.field)}${valuesMissing(c) ? ' changed' : [': ', c.from !== undefined && `was ${valueWords(c.from, c.field)}, `, `now ${valueWords(c.to, c.field)}`]}</p>`),
    l.more > 0 && html`<p>And ${l.more} more that are not listed.</p>`,
  ]];
}));

/** Null when the company has no such filing. `taken`: folders that are there already. */
export async function addFiling(zip: ZipOut, orgId: string, kind: FilingKind, id: string, taken: Set<string>): Promise<PackedFiling | null> {
  const held = await heldFiling(prisma, kind, id, orgId, false);
  if (!held) return null;
  const about = await aboutOf(orgId, kind, id);
  const number = about.number ?? 'without a number';
  const base = safe(`${KIND_WORDS[kind]} ${about.number ?? id.slice(0, 8)}`);
  let folder = `filings/${base}`;
  // Two can have one number, and some systems do not tell capitals apart.
  for (let n = 2; taken.has(folder.toLowerCase()); n += 1) folder = `filings/${base}-${n}`;
  taken.add(folder.toLowerCase());
  const wrong: string[] = [];

  const { messages, unclear, inexact, kept } = await messagesOf(orgId, kind, id);
  if (unclear > 0) wrong.push(`${unclear} ${unclear === 1 ? 'message' : 'messages'} from CBP also answered other filings, and the part about this one could not be told apart. Ask MyCargoLens for ${unclear === 1 ? 'it' : 'them'}.`);
  if (inexact > 0) wrong.push(`${inexact} ${inexact === 1 ? 'message' : 'messages'} from CBP held characters that text cannot hold, so ${inexact === 1 ? 'it is' : 'they are'} not here letter for letter. ${kept === inexact ? ' MyCargoLens keeps what was received.' : ''}`);
  const gateway = await gatewayDays(orgId, id);
  if (gateway) wrong.push(`This filing was sent, or was tried to be sent, through a gateway${gateway.length > 0 ? ` on ${gateway.join('; ')}` : ''}. Those messages and their answers are not here.`);
  else if (held.sent === 'was_sent' && messages.length === 0) wrong.push('This filing was sent, but its messages are not here: it did not go through our own connection to CBP.');
  const test = messages.some((m) => m.environment === 'CERT');
  const files: string[] = [];
  for (const [i, m] of messages.entries()) {
    const file = `messages/${two(i + 1)}-${m.way === 'received' ? 'answer' : NOT_THERE.has(m.status!) ? 'not-received' : 'sent'}-${safe(m.application) || 'message'}.txt`;
    await zip.add(`${folder}/${file}`, m.text);
    files.push(file);
  }

  const documents = await addDocumentsOf(zip, orgId, kind, [id], folder, wrong);
  let pdf: Buffer | null = null;
  if (kind === 'abi_document' && about.status !== 'CANCELLED') {
    try {
      pdf = await entrySummaryPdf(await prisma.abiDocument.findFirstOrThrow({ where: { id, orgId }, include: WITH_FILER }));
    } catch (err) {
      logger.error({ err, entry: id }, '[AuditPack] The data copy could not be made');
      wrong.push('The data copy of the entry summary could not be made.');
    }
    if (pdf) await zip.add(`${folder}/entry-summary.pdf`, pdf);
  }

  const approvals = await prisma.filingApproval.findMany({ where: { orgId, OR: [{ entityType: kind, entityId: id }, ...(kind === 'abi_document' ? [{ entityType: 'document', content: { path: ['entryId'], equals: id } }] : [])] }, omit: { content: true }, orderBy: { requestedAt: 'asc' } });
  const history: HistoryLine[] = [];
  let whole = true;
  for (let n = 1, last = 1; n <= last; n += 1) {
    const read = (await filingHistory(orgId, kind, id, n, 500))!;
    last = read.pagination.totalPages; whole = read.whole;
    history.push(...read.data);
  }
  const until = held.sent ? await keepUntil(prisma, kind, id) : null;

  await zip.add(`${folder}/index.html`, page(`${KIND_WORDS[kind]} ${number}`, html`
<p>${link('../../index.html', 'All filings')}</p>
<h1>${KIND_WORDS[kind]} ${number}</h1>
<p class="note">${about.client && `Client: ${about.client}. `}Status in MyCargoLens: ${valueWords(about.status.toLowerCase().replace(/_/g, ' '))}.${held.sent === 'entry_was_sent' && ' This ISF was not sent. It is here because an entry made from it was.'}${until && ` Keep the records until at least ${valueWords(until.on)}, five years from ${KEPT_FROM[until.from]}.`}</p>
${problems(wrong)}
<h2>Messages with CBP</h2>
${messages.length === 0 ? html`<p>None.</p>` : table(['Time', 'Message', 'What', 'State'], messages.map((m, i) => [
    time(m.at), link(files[i], files[i].slice(9)), `${m.way === 'received' ? 'Received from CBP' : NOT_THERE.has(m.status!) ? 'Meant for CBP' : 'Sent to CBP'}${m.environment === 'CERT' ? ', test system' : ''}${m.cut ? '. Our part of a message that also answered other filings' : ''}`, m.status && (STATUS[m.status] ?? m.status),
  ]))}
${messages.length > 0 && html`<p class="note">${inexact === 0 && 'As sent and received, letter for letter. '}Only our connection password is replaced by ******.</p>`}
<h2>Documents</h2>
${documentTable(documents)}
${pdf && html`<p>${link('entry-summary.pdf', 'Data copy of the entry summary')}, made on ${clock(new Date())} from the entry as it was in MyCargoLens then. It is not the official form.</p>`}
${approvals.length > 0 && html`<h2>Approvals</h2>${table(['Asked', 'By', 'How', 'Result', 'Decided', 'By', 'Note'], approvals.map((a) => [
    time(a.requestedAt), a.requestedByName, SENT_AS[a.kind] ?? a.kind, APPROVAL[a.status] ?? a.status.toLowerCase(), time(a.decidedAt), a.decidedByName, [a.note, a.endedWhy].filter(Boolean).join(' '),
  ]))}`}
<h2>What is filled in</h2>
<p class="note">As it was in MyCargoLens when this was made. What CBP was told at each time is in the messages.</p>
${table(['Field', 'Value'], [...filledIn(about.data)].map(([f, v]) => [fieldWords(f), v]))}
<h2>Who did what</h2>
${!whole && html`<p class="note">This filing is older than the full history, so earlier changes can be missing here.</p>`}
${historyTable(history)}`));
  return { kind, number, client: about.client, status: about.status, folder, keepUntil: until?.on ?? null, messages: messages.length, documents: documents.length, test, problems: wrong };
}
