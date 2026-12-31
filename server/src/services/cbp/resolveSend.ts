/**
 * Our staff settle a send that ended UNKNOWN: nobody could tell whether CBP received it.
 *
 *   RECEIVED      CBP has it: it is SENT, and waits for the answer like any other
 *   NOT_RECEIVED  CBP does not have it: its record goes back to what it was, so
 *                 it can be sent again
 *
 * The second one is dangerous: if CBP has it after all, the next send is a
 * double filing. It is refused while anything we hold says CBP answered, or
 * could, and it is a status of its own, not FAILED: an answer that still comes
 * is matched to it, changes nothing, and alerts our staff (unanswered.ts).
 *
 * The decision, the undo and the audit entry are one database transaction.
 */
import type { CbpTransmission, Prisma } from '@prisma/client';
import { prisma } from '../../config/database.js';
import logger from '../../config/logger.js';
import { ANSWERED_AFTER_ALL } from './airAmsVerdicts.js';
import { scopeWhere } from './dispatcher.js';
import { answersRead, processInbound } from './inboundJob.js';
import { isChange } from './latestSend.js';
import { heldSend, repeatsRejection } from './releaseVerdicts.js';
import { summarizeResponse } from './responses.js';
import { UNSOLICITED, couldBeAbout, isAir, queueOf, type AnswersRead } from './unanswered.js';
import { restore, type PriorState } from './unsentRollback.js';

/** CBP usually answers within minutes; before this, waiting is the better answer. */
export const RESOLVE_AFTER_MINUTES = 30;

export interface HeldMessage { id: string; application: string | null; receivedAt: Date; /** When it is not one of the stored messages. */ text?: string }

export type ResolveResult =
  | { ok: true; status: 'SENT' | 'NOT_RECEIVED' }
  | { ok: false; code: 'NOT_FOUND' | 'NOT_UNKNOWN' | 'TOO_SOON' | 'NOT_RESTORABLE' | 'QUEUE_NOT_READ' | 'CBP_ANSWERED' | 'REVIEW_MESSAGES' | 'RECORD_CHANGED'; error: string; messages?: HeldMessage[] };

export interface ResolveRequest {
  id: string;
  outcome: 'RECEIVED' | 'NOT_RECEIVED';
  reason: string;
  checkedWhere: string;
  /** The messages of a REVIEW_MESSAGES refusal that staff have read. One that came in since is not among them. */
  reviewed: string[];
  userId: string;
  ipAddress?: string;
  userAgent?: string;
}

class Refusal extends Error {
  constructor(readonly result: Extract<ResolveResult, { ok: false }>) { super(result.code); }
}
const refuse = (code: Refusal['result']['code'], error: string, messages?: HeldMessage[]): never => {
  throw new Refusal({ ok: false, code, error, ...(messages && { messages }) });
};

export async function resolveSend(request: ResolveRequest): Promise<ResolveResult> {
  const read = request.outcome === 'NOT_RECEIVED'
    ? answersRead(await processInbound().catch((err) => { logger.error({ err }, '[CBP] Could not read the queue before settling a send'); return null; }))
    : null;
  try {
    const { status, after } = await prisma.$transaction((db) => decide(db, request, read), { timeout: 15_000 });
    // The undo is done either way; the sweeper repeats an announcement that fails here.
    await after?.().catch((err) => logger.warn({ err, transmissionId: request.id }, '[CBP] Could not announce a release that landed during an undone change; the sweeper repeats it'));
    return { ok: true, status };
  } catch (err) {
    if (err instanceof Refusal) return err.result;
    throw err;
  }
}

async function decide(db: Prisma.TransactionClient, request: ResolveRequest, read: AnswersRead | null) {
  // Answers, and a second person deciding, wait here until this is done.
  await db.$queryRaw`SELECT id FROM cbp_transmissions WHERE id = ${request.id}::uuid FOR UPDATE`;
  const tx = await db.cbpTransmission.findUnique({ where: { id: request.id } });
  if (!tx) return refuse('NOT_FOUND', 'Transmission not found.');
  const maybeRejected = request.outcome === 'NOT_RECEIVED' && await mayBeRejected(tx, db);
  if (tx.status !== 'UNKNOWN' && !maybeRejected) return refuse('NOT_UNKNOWN', `This send is ${tx.status}. Only one with an unknown outcome can be settled here.`);

  const started = tx.sendStartedAt ?? tx.createdAt;
  let reviewedMessages: string[] = [];
  let after: (() => Promise<void>) | null = null;
  if (request.outcome === 'NOT_RECEIVED') {
    reviewedMessages = await requireNoAnswer(db, tx, started, request.reviewed, read);
    after = await putBack(db, tx);
  }

  const status = request.outcome === 'NOT_RECEIVED' ? 'NOT_RECEIVED' as const : 'SENT' as const;
  await db.cbpTransmission.update({
    where: { id: tx.id },
    data: status === 'SENT' ? { status, sentAt: tx.sentAt ?? started, lastError: null } : { status, lastError: 'We checked, and CBP did not receive this.' },
  });
  await db.auditLog.create({
    data: {
      // The customer's own audit page lists their organization's entries; our notes are not for it.
      orgId: null, userId: request.userId, action: 'cbp.send_resolved', entityType: 'cbp_transmission', entityId: tx.id,
      oldValue: { status: tx.status },
      newValue: { status, orgId: tx.orgId, reason: request.reason, checkedWhere: request.checkedWhere, reviewedMessages },
      ipAddress: request.ipAddress ?? null, userAgent: request.userAgent ?? null,
    },
  });
  return { status, after };
}

/** Returns the messages staff had to read first. */
async function requireNoAnswer(db: Prisma.TransactionClient, tx: CbpTransmission, started: Date, reviewed: string[], read: AnswersRead | null): Promise<string[]> {
  if (Date.now() - started.getTime() < RESOLVE_AFTER_MINUTES * 60_000) refuse('TOO_SOON', `Wait ${RESOLVE_AFTER_MINUTES} minutes after the send: CBP may still answer.`);
  if (tx.sendProtocol !== 2 && !tx.priorState) refuse('NOT_RESTORABLE', 'An earlier version of the app sent this and did not keep what to put back. A developer has to settle it.');
  if (!read?.[queueOf(tx)]) refuse('QUEUE_NOT_READ', 'The CBP queue could not be read to its end just now, so an answer may be waiting there. Try again in a minute. If it stays like this, look under Unreadable on the CBP traffic page.');
  const held = await heldMessages(db, tx);
  if (held.answers.length > 0) refuse('CBP_ANSWERED', 'We hold a CBP message that shows CBP has this filing, or that is not handled yet.', held.answers);
  if (held.unclear.some((m) => !reviewed.includes(m.id))) refuse('REVIEW_MESSAGES', 'These CBP messages could be about this send. Read them before you decide.', held.unclear);
  return held.unclear.map((m) => m.id);
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** How CBP writes the numbers of this send: texts to search for, and whether a message really names one. */
function numbersOf(tx: CbpTransmission): { texts: string[]; named: (rawText: string) => boolean } {
  // CBP leaves up to two blanks between the filer code and the rest of an entry number.
  const entry = tx.entryNumber ? ['', ' ', '  '].map((gap) => tx.entryNumber!.slice(0, 3) + gap + tx.entryNumber!.slice(3)) : [];
  const abi = [...entry, tx.isfTransactionNumber, tx.inbondNumber].filter((n) => n !== null);
  // A waybill number has no fixed length: H1 is not H10. "-M" marks a master, another letter a part of a split shipment.
  const awb = tx.awbKey ? new RegExp(`${escape(tx.awbKey)}(?:-[A-Z])?(?![A-Za-z0-9-])`) : null;
  return {
    texts: [...abi, ...(tx.awbKey ? [tx.awbKey] : [])],
    named: (rawText) => abi.some((n) => rawText.includes(n)) || !!awb?.test(rawText),
  };
}

/** Rejections without our tag that repeat an earlier one word for word, and so were not taken for the answer to this send. */
async function repeats(db: Prisma.TransactionClient, tx: CbpTransmission): Promise<Set<string>> {
  const { entryNumber } = tx;
  if (!entryNumber) return new Set();
  const rows = await db.cbpInboundMessage.findMany({
    where: { environment: tx.environment, application: 'SX', userDataTag: null, matchedEntityType: null, dispatchedAt: { not: null }, receivedAt: { gte: tx.createdAt } },
    select: { id: true, application: true, rawText: true },
  });
  const { named } = numbersOf(tx);
  const found = await Promise.all(rows.filter((r) => named(r.rawText)).map(async (r) =>
    (await repeatsRejection(tx, entryNumber, summarizeResponse(r.application, r.rawText.split('\n')))) ? [r.id] : []));
  return new Set(found.flat());
}

/** A release still waiting, while CBP repeated an earlier rejection: perhaps that is its answer. Our staff may settle it then. */
export const mayBeRejected = async (tx: CbpTransmission, db: Prisma.TransactionClient = prisma): Promise<boolean> =>
  tx.status === 'SENT' && tx.entityType === 'cargo_release' && (await repeats(db, tx)).size > 0;

/** What CBP sent since: `answers` show, or may show once handled, that it has this send; `unclear` is for a person to read. */
async function heldMessages(db: Prisma.TransactionClient, tx: CbpTransmission): Promise<{ answers: HeldMessage[]; unclear: HeldMessage[] }> {
  const air = isAir(tx);
  const { texts, named } = numbersOf(tx);
  const about = couldBeAbout(tx);
  // An earlier send of the same record that we also took for not received, and that CBP answered after all.
  const earlier = tx.entityId
    ? await db.cbpTransmission.findMany({ where: { entityType: tx.entityType, entityId: tx.entityId, status: 'NOT_RECEIVED', id: { not: tx.id } }, select: { id: true, userDataTag: true, lastError: true } })
    : [];
  const earlierIds = earlier.map((t) => t.id);
  // Its tag came back on answers we could not tell apart, so they are not linked to it.
  const earlierTags = earlier.filter((t) => t.lastError === ANSWERED_AFTER_ALL).map((t) => t.userDataTag);
  const rows = await db.cbpInboundMessage.findMany({
    where: {
      environment: tx.environment,
      OR: [
        { transmissionId: tx.id },
        { userDataTag: tx.userDataTag },
        { transmissionId: { in: earlierIds }, matchedEntityType: 'cbp_transmission' },
        { userDataTag: { in: earlierTags } },
        {
          receivedAt: { gte: tx.createdAt },
          AND: [scopeWhere(queueOf(tx))],
          OR: [{ dispatchedAt: null }, ...texts.map((n) => ({ rawText: { contains: n } })), { matchedEntityType: null }],
        },
      ],
    },
    orderBy: { receivedAt: 'asc' },
  });
  const tags = rows.flatMap((r) => r.userDataTag ?? []);
  const others = new Set((await db.cbpTransmission.findMany({ where: { userDataTag: { in: tags }, id: { not: tx.id } }, select: { userDataTag: true } })).map((t) => t.userDataTag));
  const change = isChange(tx);
  // A summary that did not ask for release: what CBP says of the release sent before it says nothing about the summary.
  const releasedBefore = tx.entityType === 'abi_document' && (tx.payloadSnapshot as { releaseRequested?: boolean } | null)?.releaseRequested === false
    && !!(await db.cargoRelease.findUnique({ where: { abiDocumentId: tx.entityId! }, select: { id: true } }));

  const again = await repeats(db, tx);
  const release = tx.entityType === 'cargo_release' && tx.entityId ? await db.cargoRelease.findUnique({ where: { id: tx.entityId }, select: { cbpState: true, acceptedVersion: true } }) : null;
  const held = heldSend(release);

  /** Whether a message shows that CBP has this send; null when it is about something else. */
  function shows(row: (typeof rows)[number]): 'has it' | 'unclear' | null {
    // "Not on file", "deleted" or "not authorized", in answer to a status query.
    const notOnFile = air && tx.application !== 'FSQ' && /^FSC\/0[013]/m.test(row.rawText);
    // About the send of this release that CBP does have.
    if (held && held !== tx.id && row.transmissionId === held) return null;
    if (row.transmissionId && earlierIds.includes(row.transmissionId)) {
      // Refused then, or about the version before this change: that says nothing about this send.
      return change || notOnFile || refused(row.parsed) ? 'unclear' : 'has it';
    }
    if ((row.userDataTag && earlierTags.includes(row.userDataTag)) || again.has(row.id)) return 'unclear';
    if (row.userDataTag && others.has(row.userDataTag)) return null;
    if (row.userDataTag === tx.userDataTag || !row.dispatchedAt) return 'has it';
    const linked = row.transmissionId === tx.id;
    if (releasedBefore && ['SX', 'SO'].includes((row.application ?? '').trim())) return row.matchedEntityType === 'cargo_release' ? null : 'unclear';
    if (linked || named(row.rawText)) {
      if (notOnFile) return 'unclear';
      // CBP writes about a record it already had whether or not the change to it arrived; an ABI answer to the change has our tag.
      const mayBeOlder = change && (!air || !linked || UNSOLICITED.includes((row.application ?? '').trim()));
      return mayBeOlder ? 'unclear' : 'has it';
    }
    return !row.matchedEntityType && about(row.application) ? 'unclear' : null;
  }
  const those = (what: 'has it' | 'unclear') =>
    rows.filter((r) => shows(r) === what).map((r) => ({ id: r.id, application: r.application, receivedAt: r.receivedAt }));
  return { answers: those('has it'), unclear: [...those('unclear'), ...await unreadableSince(db, tx)] };
}

/** Those MQ could not read, that somebody settled since: with what they found, and the start of the original. */
async function unreadableSince(db: Prisma.TransactionClient, tx: CbpTransmission): Promise<HeldMessage[]> {
  const rows = await db.cbpUnreadableMessage.findMany({ where: { environment: tx.environment, reasonCode: { not: null }, reviewedAt: { not: null }, firstSeenAt: { gte: tx.createdAt } }, orderBy: { firstSeenAt: 'asc' } });
  const notes = await db.auditLog.findMany({ where: { entityType: 'cbp_unreadable_message', entityId: { in: rows.map((r) => r.id) } }, select: { entityId: true, newValue: true } });
  return rows.map((r) => ({
    id: r.id, application: 'Could not be read', receivedAt: r.firstSeenAt,
    text: `Reviewed by our staff: ${(notes.find((n) => n.entityId === r.id)?.newValue as { reason?: string } | undefined)?.reason ?? ''}\n\n${r.raw ? Buffer.from(r.raw).toString('latin1').slice(0, 20_000) : ''}`,
  }));
}

/** Whether what we stored of an answer says CBP refused it: one verdict for ABI, one effect for each air message. */
function refused(parsed: Prisma.JsonValue): boolean {
  const { verdict, messages } = (parsed ?? {}) as { verdict?: string; messages?: Array<{ effect?: string }> };
  return verdict === 'REJECTED' || (!!messages?.length && messages.every((m) => m.effect === 'rejected' || m.effect === 'query_rejected'));
}

async function putBack(db: Prisma.TransactionClient, tx: CbpTransmission): Promise<(() => Promise<void>) | null> {
  if (!tx.priorState || !tx.entityId) return null; // a question to CBP: nothing changed
  const prior = tx.priorState as unknown as PriorState;
  const { restored, after } = await restore(db, { id: tx.id, entityId: tx.entityId }, prior);
  if (!restored && (await recordExists(db, prior, tx.entityId, tx.id))) {
    refuse('RECORD_CHANGED', 'The filing has changed since this send, which can mean that CBP has it. A developer has to look at it.');
  }
  return after;
}

async function recordExists(db: Prisma.TransactionClient, prior: PriorState, entityId: string, sendId: string): Promise<boolean> {
  switch (prior.kind) {
    case 'filing': return !!(await db.filing.findUnique({ where: { id: entityId }, select: { id: true } }));
    case 'inbond': return !!(await db.inbondFiling.findUnique({ where: { id: prior.filingId }, select: { id: true } }));
    case 'air_house_waybill': return !!(await db.airHouseWaybill.findUnique({ where: { id: entityId }, select: { id: true } }));
    case 'cargo_release': {
      const release = await db.cargoRelease.findUnique({ where: { id: entityId }, select: { cbpState: true, acceptedVersion: true } });
      // CBP accepted an earlier send while this one waited: there is nothing to put back.
      const held = heldSend(release);
      return !!release && (!held || held === sendId);
    }
    case 'dis_submission': return !!(await db.disSubmission.findUnique({ where: { id: entityId }, select: { id: true } }));
    case 'abi_document': return !!(await db.abiDocument.findUnique({ where: { id: entityId }, select: { id: true } }));
  }
}
