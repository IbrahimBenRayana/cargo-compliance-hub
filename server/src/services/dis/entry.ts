/**
 * Sending a document of an entry to CBP (docs/specs/dis.md, "In the app").
 *
 * One submission is one message: its row is made while the entry's row is
 * held, in the transaction that stores the message, and never sent again. The
 * screen makes the submission's id, so what it showed is what goes, and the
 * same click twice is one send.
 */
import type { DisSubmission as Submission, Prisma } from '@prisma/client';
import { z } from 'zod';
import { buildDisMessage, DIS_LABELS, disLabel, DisValidationError, type BuiltDis, type DisSubmission as DisMessage } from '../../abi-engine/dis/index.js';
import { prisma } from '../../config/database.js';
import { env } from '../../config/env.js';
import type { ApprovalAsk, SendAs } from '../approvals/gate.js';
import { DIS_APPLICATION } from '../cbp/dispatcher.js';
import { endedByCbp } from '../cbp/entryLifecycle.js';
import { checkEntryFiler, loadOrgCbpConfig, SIGMA_FILER_CODE } from '../cbp/filerIdentity.js';
import { transmitNative } from '../cbp/nativeTransmit.js';
import { agencyName } from '../cbp/pgaStatus.js';
import { CbpSenderMissingError, requireCbpSender } from '../cbp/sender.js';
import { cbpDisTransport, cbpTrafficConfig } from '../cbp/transport.js';
import { withoutSsn } from '../clients/clientRecords.js';
import { entryAccountRefusal } from '../entryAccount.js';
import { MAX_CARGO_REFERENCES } from '../../abi-engine/ae/builder.js';
import { RELEASE_ENTRY_TYPES } from '../cbp/nativeEntry.js';
import { releaseBefore } from '../cbp/releaseHold.js';
import { DIS_ENTITY, reachedCbp } from './answers.js';
import { correctionDocuments, referenceOf } from './references.js';
import { requestsOf, type CbpRequest } from './requests.js';
import { DisFileError, readFileForCbp } from './file.js';
import { outcome, Refused, type Caller, type Outcome } from './outcome.js';
import { toLookAt, toSend } from './turns.js';

/** Who else may see a document, beside the agency that owns it. FDA is not among them: it takes papers through ITACS. */
export const OTHER_AGENCIES = ['APH', 'ATF', 'CPS', 'DEA', 'EPA', 'FSI', 'FWS', 'NHT', 'NMF', 'TTB'] as const;

export const entrySendSchema = z.object({
  submissionId: z.string().uuid(),
  documentId: z.string().uuid(),
  label: z.string().refine((l) => disLabel(l) !== undefined, 'Choose what the document is.'),
  agencies: z.array(z.enum(OTHER_AGENCIES)).max(OTHER_AGENCIES.length).default([]),
  /** Nobody asked, CBP asked without a number, or CBP's request number. */
  request: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('unsolicited') }).strict(),
    z.object({ kind: z.literal('unknown') }).strict(),
    // One of CBP's notices on the entry, by its key (requests.ts): the number is read from there.
    z.object({ kind: z.literal('notice'), key: z.string().min(1).max(80) }).strict(),
    z.object({ kind: z.literal('number'), id: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{1,30}$/, "Enter CBP's request number as it is in the notice.").refine((n) => n !== 'UNSOLICITED' && n !== 'UNKNOWN', "Enter CBP's request number as it is in the notice.") }).strict(),
  ]),
  /** The submission whose document this one takes the place of. */
  replaces: z.string().uuid().optional(),
  /** It supports the next correction of the release, which then names it. */
  forCorrection: z.boolean().optional(),
});
export type EntrySendRequest = z.infer<typeof entrySendSchema>;

type Db = Prisma.TransactionClient;
const ENTRY = { cargoRelease: true } as const;
type Entry = Prisma.AbiDocumentGetPayload<{ include: typeof ENTRY }>;
const refuse = (httpStatus: number, code: string, error: string) => new Refused(outcome(httpStatus, code, error));

const readEntry = async (db: Db, orgId: string, id: string): Promise<Entry> => {
  const entry = await db.abiDocument.findFirst({ where: { id, orgId }, include: ENTRY });
  if (!entry) throw refuse(404, 'NOT_FOUND', 'Entry not found.');
  return entry;
};

/** The number CBP knows the entry by. */
async function numberOf(db: Db, entry: Entry): Promise<string> {
  // The one CBP accepted, whatever was typed into the entry since for a replacement.
  let held = entry.cbpState === 'ON_FILE' ? (entry.acceptedVersion as { payload?: { entryNumber?: string } } | null)?.payload?.entryNumber : null;
  // It can have taken only the release and turned the summary down: then that of the message it answered.
  if (entry.cbpState !== 'ON_FILE' && entry.cargoReleaseStatus === 'ACCEPTED' && entry.releaseAnswerId) {
    held = (await db.cbpInboundMessage.findUnique({ where: { id: entry.releaseAnswerId }, select: { transmission: { select: { entryNumber: true } } } }))?.transmission?.entryNumber;
  }
  return String((entry.cargoRelease?.cbpState === 'ON_FILE' && entry.cargoRelease.entryNumber) || held || entry.entryNumber || '').replace(/-/g, '').toUpperCase();
}

/** Whether the app can send CBP a correction of its release: a replacement of an entry filed together with it, once CBP answered the last one. */
const correctable = async (db: Db, entry: Entry): Promise<boolean> => {
  if (!RELEASE_ENTRY_TYPES.has(entry.entryType) || entry.cbpState !== 'ON_FILE' || entry.pendingAction) return false;
  const before = await releaseBefore(entry.id, db);
  return before.ok && !before.released;
};

/** CBP ties a document to an entry it holds, by its summary or its release. Null when it does. */
function notAtCbp(entry: Entry): Outcome | null {
  const release = entry.cargoRelease;
  if (entry.status === 'CANCELLED' || endedByCbp(entry) || release?.cbpState === 'CANCELLED') return outcome(409, 'DIS_ENTRY_ENDED', 'This entry was cancelled at CBP, so no document can be sent for it.');
  if (entry.cbpState === 'ON_FILE' || release?.cbpState === 'ON_FILE' || entry.cargoReleaseStatus === 'ACCEPTED') return null;
  return outcome(409, 'DIS_ENTRY_NOT_AT_CBP', 'CBP does not have this entry yet. Documents can be sent once CBP accepted it.');
}

/** Why no document can go from this server now, whatever the entry. */
function serverRefusal(): Outcome | null {
  if (cbpTrafficConfig.transport === 'mock') return env.NODE_ENV === 'production' ? outcome(503, 'CBP_NOT_CONNECTED', 'This server is not connected to CBP.') : null;
  const open = cbpTrafficConfig.environment === 'PROD' ? env.DIS_PROD_ENABLED : env.DIS_CERT_SEND;
  return open ? null : outcome(409, 'DIS_SEND_OFF', 'Sending documents to CBP is not open yet. You can prepare one and look at it.');
}

/** The papers on the entry, and those on the ISF it was made from. */
const ofEntry = (entry: Entry) => ({
  orgId: entry.orgId, deletedAt: null,
  links: { some: { OR: [{ entityType: 'abi_document', entityId: entry.id }, ...(entry.filingId ? [{ entityType: 'filing', entityId: entry.filingId }] : [])] } },
});

type Sent = Submission & { sendStatus: string; reached: boolean; answered: boolean; entryNumber: string | null };
/** What was sent for the entry, the newest first, without what never left. */
async function sentOf(db: Db, entryId: string): Promise<Sent[]> {
  const rows = await db.disSubmission.findMany({ where: { abiDocumentId: entryId, certTest: null }, orderBy: { createdAt: 'desc' } });
  const sends = await db.cbpTransmission.findMany({ where: { entityType: DIS_ENTITY, entityId: { in: rows.map((r) => r.id) }, status: { not: 'FAILED' } }, select: { entityId: true, entryNumber: true, status: true, lastError: true, _count: { select: { inbound: true } } } });
  const of = new Map(sends.map((s) => [s.entityId, s]));
  return rows.flatMap((r) => {
    const s = of.get(r.id);
    return s ? [{ ...r, sendStatus: s.status, reached: reachedCbp(s), answered: s._count.inbound > 0, entryNumber: s.entryNumber }] : [];
  });
}

/** What the message says about CBP's request, and which notice it answers. */
interface Asked { request: DisMessage['request']; id: string; answers: string | null; /** When we heard of that notice. */ heardAt?: Date }
async function askedBy(db: Db, entry: Entry, entryNumber: string, request: EntrySendRequest['request']): Promise<Asked> {
  if (request.kind !== 'notice') return { request, id: request.kind === 'number' ? request.id : request.kind.toUpperCase(), answers: null };
  const found = (await requestsOf(db, entry, entryNumber)).find((r) => r.key === request.key || r.before.includes(request.key));
  if (!found) throw refuse(409, 'DIS_NO_SUCH_REQUEST', 'This request of CBP is not on the entry any more. Reload the page.');
  return found.number ? { request: { kind: 'number', id: found.number }, id: found.number, answers: found.key, heardAt: found.heardAt } : { request: { kind: 'unknown' }, id: 'UNKNOWN', answers: found.key, heardAt: found.heardAt };
}
/** Requests can have no number, and CBP's number is the entry's own (ESS-22, E2), so several can share it. */
const sameRequest = (s: Submission, asked: Asked) => s.requestId === asked.id
  && (s.answers === asked.answers || (asked.id !== 'UNKNOWN' && (!s.answers || !asked.answers) && !(asked.heardAt && s.createdAt < asked.heardAt)));

/** Where a request stands: answered only once CBP said it has a document for it. */
function answerTo(r: CbpRequest, sent: Sent[]): 'OPEN' | 'WAITING' | 'ANSWERED' {
  const to = sent.filter((s) => s.reached && (s.answers
    ? s.answers === r.key || r.before.includes(s.answers)
    // Its number was typed in: for this one only when sent after it, as what it asks for.
    : r.number !== null && s.requestId === r.number && s.createdAt >= r.heardAt && (!r.label || s.label === r.label)));
  if (to.some((s) => s.sendStatus !== 'CONDITIONAL' && ['RECEIVED', 'UNDER_REVIEW', 'ACCEPTED'].includes(s.state))) return 'ANSWERED';
  return to.some((s) => s.sendStatus === 'CONDITIONAL' || s.state === 'WAITING') ? 'WAITING' : 'OPEN';
}
/** Of each document at CBP the last one sent: the others were replaced by it. */
const latest = (sent: Sent[]) => {
  const there = sent.filter((s) => s.reached && s.state !== 'REFUSED');
  return there.filter((s, i) => there.findIndex((o) => o.disDocumentId === s.disDocumentId) === i);
};
const labelName = (label: string) => disLabel(label)?.name ?? label;
/** The latest of each document at CBP that a new one can take the place of. */
const replaceable = (sent: Sent[]) => latest(sent).filter((s) => ['RECEIVED', 'UNDER_REVIEW', 'ACCEPTED', 'REJECTED'].includes(s.state));

/** What the form needs, and what became of each document sent before. */
export async function readEntryDocuments(orgId: string, entryId: string): Promise<Outcome> {
  const entry = await prisma.abiDocument.findFirst({ where: { id: entryId, orgId }, include: ENTRY });
  if (!entry) return outcome(404, 'NOT_FOUND', 'Entry not found.');
  const sent = await sentOf(prisma, entry.id);
  const entryNumber = await numberOf(prisma, entry);
  // CBP has the others under a number that is no longer this entry's.
  const current = sent.filter((s) => s.entryNumber === entryNumber);
  const people = await prisma.user.findMany({ where: { id: { in: sent.flatMap((s) => s.createdById ?? []) }, orgId }, select: { id: true, firstName: true, lastName: true, email: true } });
  const nameOf = new Map(people.map((p) => [p.id, [p.firstName, p.lastName].filter(Boolean).join(' ') || p.email]));
  const canReplace = new Set(replaceable(current).map((s) => s.id));
  const requests = await requestsOf(prisma, entry, entryNumber);
  const corrections = await correctionDocuments(prisma, entry.id, entryNumber);
  const next = new Set(notAtCbp(entry) ? [] : corrections.next.map((d) => d.id));
  return {
    httpStatus: 200,
    body: {
      labels: DIS_LABELS.map(({ label, name, agency }) => ({ label, name, agency: agency === 'CBP' ? null : agencyName(agency) })),
      agencies: OTHER_AGENCIES.map((code) => ({ code, name: agencyName(code) })),
      /** Why nothing can be sent for this entry at all; `closed` only says why it cannot leave now. */
      cannotSend: notAtCbp(entry)?.body.error ?? null,
      closed: serverRefusal()?.body.error ?? null,
      /** What CBP asked for, the newest first. */
      requests: requests.map((r) => ({ key: r.key, what: r.what, number: r.number, label: r.label, otherType: r.otherType, askedOn: r.askedOn, before: r.before, state: answerTo(r, current) })),
      canCorrect: await correctable(prisma, entry),
      sent: sent.map((s) => ({
        id: s.id, documentId: s.documentId, action: s.action, label: s.label, labelName: labelName(s.label), agencies: s.agencies, request: s.requestId, fileName: s.fileName,
        state: s.state, sendStatus: s.sendStatus, cbpTexts: s.cbpTexts, answered: s.answered, createdAt: s.createdAt, by: nameOf.get(s.createdById ?? '') ?? null, canReplace: canReplace.has(s.id),
        correction: next.has(s.id) ? 'NEXT' : corrections.named.has(s.id) ? 'NAMED' : null,
        /** One that takes its place goes with the next correction too. */
        passesOn: corrections.passOn.has(s.id),
        otherNumber: s.entryNumber === entryNumber ? null : s.entryNumber,
      })),
    },
  };
}

/** The rules that depend on what was sent before. Read again while the entry is held. */
async function checkAgainst(db: Db, entryId: string, entryNumber: string, request: EntrySendRequest, asked: Asked, sha256: string): Promise<Submission | null> {
  const sent = (await sentOf(db, entryId)).filter((s) => s.entryNumber === entryNumber);
  const last = new Set(latest(sent).map((s) => s.id));
  // One the next correction does not name can go once more, for that.
  const named = request.forCorrection ? new Set((await correctionDocuments(db, entryId, entryNumber)).next.map((d) => d.id)) : null;
  // Until CBP answered clearly, not for another request either: it can be there already.
  const open = (s: Sent) => s.state === 'WAITING' || s.sendStatus === 'CONDITIONAL';
  if (sent.some((s) => s.reached && s.fileSha256 === sha256 && s.label === request.label && (open(s) || (last.has(s.id) && sameRequest(s, asked) && s.state !== 'REJECTED' && (!named || named.has(s.id)))))) {
    throw refuse(409, 'DIS_ALREADY_SENT', 'This file was already sent to CBP as the same document. A slow answer is no reason to send it again.');
  }
  if (!request.replaces) return null;
  const earlier = replaceable(sent).find((s) => s.id === request.replaces);
  if (!earlier) throw refuse(409, 'DIS_NOT_REPLACEABLE', 'CBP does not have that document, has not answered it yet, or it was replaced already. Reload the page.');
  if (earlier.label !== request.label) throw refuse(422, 'DIS_OTHER_LABEL', `A replacement has to be the same kind of document: ${labelName(earlier.label)}.`);
  return earlier;
}

/** `replaces`: the document it takes the place of, so one more is not one too many. */
async function checkCorrection(db: Db, entry: Entry, entryNumber: string, replaces?: string): Promise<void> {
  if (entry.pendingAction) throw refuse(409, 'DIS_CORRECTION_PENDING', 'CBP has not answered what you sent last for this entry. Send a document for the next correction after that.');
  if (!(await correctable(db, entry))) throw refuse(409, 'DIS_NO_CORRECTION', 'The app cannot send CBP a correction of this release, so no document can go ahead of one. Send it without that.');
  if ((await correctionDocuments(db, entry.id, entryNumber)).next.filter((d) => d.id !== replaces).length >= MAX_CARGO_REFERENCES) throw refuse(409, 'DIS_CORRECTION_FULL', `A correction can name ${MAX_CARGO_REFERENCES} documents, and that many are waiting for it.`);
}

interface Prepared {
  entry: Entry;
  document: { id: string; fileName: string };
  file: Awaited<ReturnType<typeof readFileForCbp>>;
  filerCode: string;
  entryNumber: string;
  action: 'ADD' | 'REPLACE';
  message: DisMessage;
  asked: Asked;
  forCorrection: boolean;
  build: (messageId: string) => BuiltDis;
}

/** Everything but the sending. Throws Refused when it cannot go. */
async function prepare(caller: Caller, entryId: string, request: EntrySendRequest): Promise<Prepared> {
  const entry = await readEntry(prisma, caller.orgId, entryId);
  const document = await prisma.document.findFirst({ where: { id: request.documentId, ...ofEntry(entry) } });
  if (!document) throw refuse(404, 'NOT_FOUND', 'Document not found.');
  const ended = notAtCbp(entry);
  if (ended) throw new Refused(ended);
  if (document.replacedAt) throw refuse(409, 'DIS_DOCUMENT_REPLACED', 'This document was marked as replaced. Send the one that took its place.');
  // CBP takes papers that support the summary only when it asked for them (80 FR 62082).
  if (request.label === 'ENTRY_SUMMARY_PACKAGE' && request.request.kind === 'unsolicited') throw refuse(422, 'DIS_NOT_ASKED', 'CBP takes an entry summary package only when it asked for it. Say which request this answers.');

  const config = await loadOrgCbpConfig(caller.orgId);
  if (config?.gateway === 'CC') throw refuse(409, 'DIS_LEGACY_ROUTE', 'Documents cannot be sent on the legacy filing route.');
  const entryNumber = await numberOf(prisma, entry);
  const filer = checkEntryFiler(config, entryNumber);
  if (!filer.ok) throw refuse(422, filer.code, filer.message);

  const asked = await askedBy(prisma, entry, entryNumber, request.request);
  const file = await readFileForCbp(document);
  const earlier = await checkAgainst(prisma, entry.id, entryNumber, request, asked, file.sha256);
  // In place of one that was for a correction, it is for that one too, whatever became of it: see carriedBy where it is stored.
  const forCorrection = !!request.forCorrection || !!earlier?.reference;
  if (request.forCorrection) await checkCorrection(prisma, entry, entryNumber, earlier?.id);
  const sender = requireCbpSender();
  const user = await prisma.user.findUniqueOrThrow({ where: { id: caller.id }, select: { firstName: true, lastName: true, email: true } });
  const portOfEntry = String((entry.payload as { location?: { portOfEntry?: unknown } } | null)?.location?.portOfEntry ?? '');
  const action = earlier ? 'REPLACE' : 'ADD';
  const message: DisMessage = {
    messageId: '', sentAt: new Date(), action,
    // As in the A and B records of the entry itself; CBP is asked (docs/specs/dis.md, question 3).
    transmitter: { filer: sender.idCode, port: sender.siteCode },
    preparer: { filer: filer.filerCode, port: filer.filerCode === SIGMA_FILER_CODE ? sender.siteCode : portOfEntry },
    transaction: { kind: 'entry', filer: entryNumber.slice(0, 3), number: entryNumber.slice(3), ...(forCorrection && { reference: referenceOf(request.submissionId) }) },
    request: asked.request,
    sender: { name: `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim() || user.email, email: user.email },
    document: {
      id: earlier?.disDocumentId ?? request.submissionId, label: request.label, extension: file.extension,
      // Made by us: what a customer calls a file can hold a name or a number that is not for CBP. Never used twice, as CBP wants.
      fileName: `${request.label}-${request.submissionId.replace(/-/g, '').slice(0, 12).toUpperCase()}.${file.extension.toLowerCase()}`,
      ...(request.agencies.length > 0 && { agencies: [...request.agencies].sort() }),
    },
  };
  const build = (messageId: string) => buildDisMessage({ ...message, messageId });
  build('CHECK');
  return { entry, document, file, filerCode: filer.filerCode, entryNumber, action, message, asked, forCorrection, build };
}

/** Passes the message on, or gives the reason there is none. */
async function withMessage(turn: typeof toSend, caller: Caller, entryId: string, request: EntrySendRequest, run: (p: Prepared) => Promise<Outcome>): Promise<Outcome> {
  try {
    return await turn(async () => run(await prepare(caller, entryId, request)));
  } catch (err) {
    if (err instanceof Refused) return err.result;
    if (err instanceof DisFileError) return outcome(422, 'DIS_FILE', err.message);
    if (err instanceof DisValidationError) return outcome(422, 'DIS_DATA_INCOMPLETE', 'CBP would refuse this document as it is.', err.issues);
    if (err instanceof CbpSenderMissingError) return outcome(409, err.code, 'Our CBP connection is not set up on this server.');
    throw err;
  }
}

/** What CBP will see, and nothing is sent or stored for it. */
export const previewDocument = (caller: Caller, entryId: string, request: EntrySendRequest): Promise<Outcome> => withMessage(toLookAt, caller, entryId, request, async ({ message: m, file, entryNumber, build }) => ({
  httpStatus: 200,
  body: {
    fileName: m.document.fileName, fileBytes: file.bytes.length, entryNumber, action: m.action,
    messageBytes: build('X'.repeat(21)).lengthWith(file.bytes.length),
  },
}));

export async function sendDocument(caller: Caller, entryId: string, request: EntrySendRequest, sendAs: SendAs): Promise<Outcome> {
  const closed = serverRefusal();
  if (closed) return closed;
  return withMessage(toSend, caller, entryId, request, async (p) => {
    const unpaid = await entryAccountRefusal(caller.orgId);
    if (unpaid) return unpaid;
    const { entry, document, file, message: m } = p;
    const { id: requestId, answers } = p.asked;
    const reference = p.forCorrection ? referenceOf(request.submissionId) : null;
    const about = { label: m.document.label, name: labelName(m.document.label), agencies: m.document.agencies ?? [], agencyNames: (m.document.agencies ?? []).map(agencyName), request: requestId, ...(answers && { answers }), ...(reference && { forCorrection: true }), ...(request.replaces && { replaces: request.replaces }) };
    const ask: ApprovalAsk = {
      kind: 'document', recordId: document.id, action: 'SEND',
      // What stays the same between asking and sending: not the message's own numbers, time or file name.
      lines: [`ENTRY ${p.entryNumber}`, `${m.action} ${request.replaces ? m.document.id : ''}`, `LABEL ${m.document.label}`, `AGENCIES ${about.agencies.join(' ')}`, `REQUEST ${requestId}`, ...(answers ? [`ANSWERS ${answers}`] : []), ...(reference ? ['FOR A CORRECTION'] : []), `FILE ${file.sha256}`],
      port: m.preparer.port, clientId: entry.clientId,
      content: { entryId: entry.id, document: { id: document.id, fileName: withoutSsn(document.fileName), ...about } },
      warnings: [], sameBill: [], earlierSendUnknown: false, duplicateReason: null, userId: caller.id, sendAs,
    };
    const { bytes, sha256 } = file;
    let changed: Outcome | null = null;
    let carriedBy: string | null = null;
    const sent = await transmitNative({
      transport: cbpDisTransport,
      orgId: caller.orgId,
      environment: cbpTrafficConfig.transport === 'mock' ? 'MOCK' : cbpTrafficConfig.environment === 'PROD' ? 'PROD' : 'CERT',
      application: DIS_APPLICATION,
      action: m.action[0],
      entityType: DIS_ENTITY,
      entityId: request.submissionId,
      filerCode: p.filerCode,
      entryNumber: p.entryNumber,
      buildWire: (tag) => {
        const built = p.build(tag);
        return { sent: [built.withFile(bytes)], stored: [built.forLog({ sha256, bytes: bytes.length })] };
      },
      file: { name: m.document.fileName, sha256, bytes },
      claim: {
        take: async (tx) => {
          try {
            await tx.$queryRaw`SELECT id FROM abi_documents WHERE id = ${entry.id}::uuid FOR UPDATE`;
            const now = await readEntry(tx, caller.orgId, entry.id);
            const ended = notAtCbp(now);
            if (ended) throw new Refused(ended);
            if (await numberOf(tx, now) !== p.entryNumber) throw refuse(409, 'DIS_CHANGED', 'The entry number at CBP just changed. Nothing was sent. Reload the page.');
            // Whoever takes the document off its filing waits here, and finds it sent (filingDocuments.ts).
            const [held] = await tx.$queryRaw<Array<{ ok: boolean }>>`SELECT deleted_at IS NULL AND replaced_at IS NULL AS ok FROM documents WHERE id = ${document.id}::uuid FOR UPDATE`;
            if (!held?.ok) throw refuse(409, 'DIS_DOCUMENT_REPLACED', 'This document was just removed or marked as replaced. Reload the page.');
            if (request.forCorrection) await checkCorrection(tx, now, p.entryNumber, request.replaces);
            const earlier = await checkAgainst(tx, entry.id, p.entryNumber, request, p.asked, sha256);
            // The correction it takes over: named again only when CBP turns that one down.
            carriedBy = request.forCorrection ? null : earlier?.carriedBy ?? null;
            // CBP tells documents apart by these names, and they start with an id the screen made.
            if (await tx.disSubmission.count({ where: { OR: [{ id: request.submissionId }, { orgId: caller.orgId, OR: [{ fileName: m.document.fileName }, ...(reference ? [{ reference }] : [])] }] } }) > 0) throw refuse(409, 'DIS_ALREADY_SENT', 'This was already sent, or tried. Reload the page.');
          } catch (err) {
            if (!(err instanceof Refused)) throw err;
            changed = err.result;
            return false;
          }
          await tx.disSubmission.create({
            data: {
              id: request.submissionId, orgId: caller.orgId, abiDocumentId: entry.id, documentId: document.id, createdById: caller.id,
              disDocumentId: m.document.id, action: m.action, label: m.document.label, agencies: about.agencies, fileName: m.document.fileName,
              fileSha256: sha256, fileBytes: bytes.length, requestId, answers, reference, carriedBy,
            },
          });
          return true;
        },
        prior: { kind: 'dis_submission' },
        audit: { userId: caller.id, action: p.action === 'REPLACE' ? 'dis.native_replace' : 'dis.native_add', details: { abiDocumentId: entry.id, documentId: document.id, name: withoutSsn(document.fileName), label: m.document.label, requestId, ...(answers && { answers }), ...(reference && { reference }), sha256 } },
        approval: () => ask,
      },
    });
    if (sent.refusal) return sent.refusal;
    if (sent.status === 'NOT_CLAIMED') return changed ?? outcome(409, 'DIS_CHANGED', 'Something changed while this was being sent. Nothing was sent. Reload the page.');
    if (sent.status === 'FAILED') return outcome(502, 'DIS_NOT_SENT', sent.message ?? 'The document could not be sent. CBP did not get it; you can try again.');
    return { httpStatus: 202, body: { submissionId: request.submissionId, status: sent.status } };
  });
}
