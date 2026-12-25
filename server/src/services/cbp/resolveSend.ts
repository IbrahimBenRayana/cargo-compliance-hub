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
import { scopeWhere } from './dispatcher.js';
import { answersRead, processInbound } from './inboundJob.js';
import { ANSWERED_BY, UNSOLICITED, isAir, whatOf } from './unanswered.js';
import { AIR_UNREADABLE } from './airAmsVerdicts.js';
import { restore, type PriorState } from './unsentRollback.js';

/** CBP usually answers within minutes; before this, waiting is the better answer. */
export const RESOLVE_AFTER_MINUTES = 30;

export interface HeldMessage { id: string; application: string | null; receivedAt: Date }

export type ResolveResult =
  | { ok: true; status: 'SENT' | 'NOT_RECEIVED' }
  | { ok: false; code: 'NOT_FOUND' | 'NOT_UNKNOWN' | 'TOO_SOON' | 'NOT_RESTORABLE' | 'QUEUE_NOT_READ' | 'CBP_ANSWERED' | 'REVIEW_MESSAGES' | 'RECORD_CHANGED'; error: string; messages?: HeldMessage[] };

export interface ResolveRequest {
  id: string;
  outcome: 'RECEIVED' | 'NOT_RECEIVED';
  reason: string;
  checkedWhere: string;
  /** Staff read the messages REVIEW_MESSAGES listed. */
  reviewed: boolean;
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

async function decide(db: Prisma.TransactionClient, request: ResolveRequest, read: { abi: boolean; air: boolean } | null) {
  // Answers, and a second person deciding, wait here until this is done.
  await db.$queryRaw`SELECT id FROM cbp_transmissions WHERE id = ${request.id}::uuid FOR UPDATE`;
  const tx = await db.cbpTransmission.findUnique({ where: { id: request.id } });
  if (!tx) return refuse('NOT_FOUND', 'Transmission not found.');
  if (tx.status !== 'UNKNOWN') return refuse('NOT_UNKNOWN', `This send is ${tx.status}. Only one with an unknown outcome can be settled here.`);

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
async function requireNoAnswer(db: Prisma.TransactionClient, tx: CbpTransmission, started: Date, reviewed: boolean, read: { abi: boolean; air: boolean } | null): Promise<string[]> {
  if (Date.now() - started.getTime() < RESOLVE_AFTER_MINUTES * 60_000) refuse('TOO_SOON', `Wait ${RESOLVE_AFTER_MINUTES} minutes after the send: CBP may still answer.`);
  if (tx.sendProtocol !== 2 && !tx.priorState) refuse('NOT_RESTORABLE', 'An earlier version of the app sent this and did not keep what to put back. A developer has to settle it.');
  if (!(isAir(tx) ? read?.air : read?.abi)) refuse('QUEUE_NOT_READ', 'The CBP queue could not be read to its end just now, so an answer may be waiting there. Try again in a minute.');
  const held = await heldMessages(db, tx);
  if (held.answers.length > 0) refuse('CBP_ANSWERED', 'We hold a CBP message about this send, so CBP may have it.', held.answers);
  if (held.unclear.length > 0 && !reviewed) refuse('REVIEW_MESSAGES', 'These CBP messages could be about this send. Read them before you decide.', held.unclear);
  return held.unclear.map((m) => m.id);
}

/** What CBP sent since: `answers` show, or may show once handled, that it has this send; `unclear` is for a person to read. */
async function heldMessages(db: Prisma.TransactionClient, tx: CbpTransmission): Promise<{ answers: HeldMessage[]; unclear: HeldMessage[] }> {
  const air = isAir(tx);
  const numbers = [tx.entryNumber, tx.isfTransactionNumber, tx.inbondNumber, tx.awbKey].filter((n) => n !== null);
  const kinds = [...(ANSWERED_BY[tx.application] ?? []), ...(air ? ['FER', AIR_UNREADABLE] : [])];
  const rows = await db.cbpInboundMessage.findMany({
    where: {
      environment: tx.environment,
      OR: [
        { transmissionId: tx.id },
        { userDataTag: tx.userDataTag },
        {
          receivedAt: { gte: tx.createdAt },
          AND: [scopeWhere(air ? 'air' : 'abi')],
          OR: [
            { dispatchedAt: null },
            ...numbers.map((n) => ({ rawText: { contains: n } })),
            { matchedEntityType: null, OR: [{ application: { in: kinds } }, ...(air ? [] : [{ application: null }])] },
          ],
        },
      ],
    },
    orderBy: { receivedAt: 'asc' },
    select: { id: true, application: true, receivedAt: true, dispatchedAt: true, userDataTag: true, transmissionId: true, rawText: true },
  });
  const tags = rows.flatMap((r) => r.userDataTag ?? []);
  const others = new Set((await db.cbpTransmission.findMany({ where: { userDataTag: { in: tags }, id: { not: tx.id } }, select: { userDataTag: true } })).map((t) => t.userDataTag));

  const answers: HeldMessage[] = [];
  const unclear: HeldMessage[] = [];
  const { change } = whatOf(tx);
  for (const row of rows) {
    if (row.userDataTag && others.has(row.userDataTag)) continue; // names another send
    const about = row.transmissionId === tx.id || numbers.some((n) => row.rawText.includes(n));
    // CBP writes about a record it already had whether or not the change to it arrived.
    const mayBeOlder = change && (row.transmissionId !== tx.id || UNSOLICITED.includes((row.application ?? '').trim()));
    const proves = row.userDataTag === tx.userDataTag || !row.dispatchedAt || (about && !mayBeOlder);
    (proves ? answers : unclear).push({ id: row.id, application: row.application, receivedAt: row.receivedAt });
  }
  return { answers, unclear };
}

async function putBack(db: Prisma.TransactionClient, tx: CbpTransmission): Promise<(() => Promise<void>) | null> {
  if (!tx.priorState || !tx.entityId) return null; // a question to CBP: nothing changed
  const prior = tx.priorState as unknown as PriorState;
  const { restored, after } = await restore(db, { id: tx.id, entityId: tx.entityId }, prior);
  if (!restored && (await recordExists(db, prior, tx.entityId))) {
    refuse('RECORD_CHANGED', 'The filing has changed since this send, which can mean that CBP has it. A developer has to look at it.');
  }
  return after;
}

async function recordExists(db: Prisma.TransactionClient, prior: PriorState, entityId: string): Promise<boolean> {
  switch (prior.kind) {
    case 'filing': return !!(await db.filing.findUnique({ where: { id: entityId }, select: { id: true } }));
    case 'inbond': return !!(await db.inbondFiling.findUnique({ where: { id: prior.filingId }, select: { id: true } }));
    case 'air_house_waybill': return !!(await db.airHouseWaybill.findUnique({ where: { id: entityId }, select: { id: true } }));
    case 'abi_document': return !!(await db.abiDocument.findUnique({ where: { id: entityId }, select: { id: true } }));
  }
}
