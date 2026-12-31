/**
 * Inbound dispatcher (native go-live spec D1/D3).
 *
 * Works only from stored rows (cbp_inbound_messages), never from the queue.
 * Each undispatched row is offered to the handlers in order; the first that
 * claims it records what it matched. Rows no handler claims are marked
 * dispatched with no entity: the "unmatched" list an admin reviews, so no
 * CBP message is silently dropped. A handler error leaves the row pending
 * (with the error recorded) so a transient failure retries next run. Those
 * tried before have places of their own in a run, so they never hold back new
 * ones; failingMessages.ts tells staff about one that keeps failing.
 *
 * A message with several answers is first cut into one row per answer.
 */
import { Prisma, type CbpInboundMessage } from '@prisma/client';
import { prisma } from '../../config/database.js';
import { recordAnswer } from '../history/answers.js';
import type { ResponseSummary } from './responses.js';
import logger from '../../config/logger.js';
import { STANDARD_MESSAGE_IDENTIFIERS } from '../../abi-engine/airAms/codec.js';
import { SPLIT, splitAnswers } from './splitAnswers.js';

/**
 * Which stored rows a run reads. ABI, ACE Air Manifest and DIS rows share the
 * table but never each other's handlers: air rows are those whose application
 * is a CAMIR-Air message identifier (FSN, FER, ...), DIS rows those with DIS.
 */
export type DispatchScope = 'abi' | 'air' | 'dis';
/** The application of everything to and from the Document Image System (services/dis/). */
export const DIS_APPLICATION = 'DIS';
/** 'AIR': an air message we could not read (airAmsVerdicts.ts). */
const AIR_APPLICATIONS = [...STANDARD_MESSAGE_IDENTIFIERS, 'AIR'];
export function scopeWhere(scope: DispatchScope | undefined) {
  if (scope === 'air') return { application: { in: AIR_APPLICATIONS } };
  if (scope === 'dis') return { application: DIS_APPLICATION };
  if (scope === 'abi') return { OR: [{ application: null }, { application: { notIn: [...AIR_APPLICATIONS, DIS_APPLICATION] } }] };
  return {};
}

export interface InboundRow {
  id: string;
  environment: string;
  application: string | null;
  userDataTag: string | null;
  lines: string[];
  receivedAt?: Date;
  /** The other answers of the same message that carry the same tag. */
  sharesTag?: boolean;
}

export interface InboundMatch {
  entityType: string;
  entityId: string;
  transmissionId?: string;
  parsed?: unknown;
}

export type InboundHandler = (row: InboundRow) => Promise<InboundMatch | null>;

/** Thrown by a handler for a message that has to wait for something else: it stays pending, and is not a failure. */
export class NotYetError extends Error {}

/** How long a run spends on messages tried before, so that slow failures leave time for the new ones. */
const RETRY_BUDGET_MS = 20_000;

export interface DispatchResult {
  dispatched: number;
  matched: number;
  unmatched: number;
  failed: number;
}

export async function dispatchPending(opts: {
  environment: string;
  handlers: InboundHandler[];
  limit?: number;
  scope?: DispatchScope;
  now?: Date;
}): Promise<DispatchResult> {
  const now = opts.now ?? new Date();
  const limit = opts.limit ?? 100;
  const pending = { environment: opts.environment, dispatchedAt: null, ...scopeWhere(opts.scope) };
  const select = { id: true, part: true, mqMessageId: true, environment: true, application: true, userDataTag: true, rawText: true, receivedAt: true, failingSince: true };
  const [fresh, triedBefore] = await Promise.all([
    prisma.cbpInboundMessage.findMany({ where: { ...pending, triedAt: null }, orderBy: [{ receivedAt: 'asc' }, { part: 'asc' }], take: limit, select }),
    prisma.cbpInboundMessage.findMany({
      where: { ...pending, triedAt: { not: null } },
      orderBy: { triedAt: 'asc' }, // in turn, when there are more than fit
      // All of them for air: an answer holds back the later ones for its shipment, so it has to be here (airAmsVerdicts.ts).
      take: opts.scope === 'air' ? undefined : limit,
      select: { ...select, triedAt: true },
    }),
  ]);
  // In the order CBP sent them. When an earlier run had no time for all, those it did try come last.
  const turn = new Map(triedBefore.map((r) => [r.id, opts.scope === 'air' || r.triedAt!.getTime() === triedBefore[0].triedAt!.getTime() ? 0 : r.triedAt!.getTime()]));
  const rows = [...fresh, ...triedBefore].sort((a, b) => (turn.get(a.id) ?? 0) - (turn.get(b.id) ?? 0) || a.receivedAt.getTime() - b.receivedAt.getTime() || a.part - b.part);
  const result: DispatchResult = { dispatched: 0, matched: 0, unmatched: 0, failed: 0 };

  let retrying = 0;
  for (const r of rows) {
    // Not for air: one left out would let later answers for its shipment pass it.
    if (turn.has(r.id) && opts.scope !== 'air' && retrying > RETRY_BUDGET_MS) continue;
    try {
      const parts = await split(r);
      if (parts) {
        rows.splice(rows.indexOf(r) + 1, 0, ...parts);
        continue;
      }
    } catch (err) {
      logger.error({ err, inboundId: r.id }, '[CBP] Could not cut a message into its answers; will retry');
      await prisma.cbpInboundMessage.updateMany({ where: { id: r.id, dispatchedAt: null }, data: { parseError: 'Could not be cut into its answers', triedAt: now, failingSince: r.failingSince ?? now } });
      result.failed++;
      continue;
    }
    const row: InboundRow = {
      id: r.id,
      environment: r.environment,
      application: r.application,
      userDataTag: r.userDataTag,
      lines: r.rawText.split('\n'),
      receivedAt: r.receivedAt,
      sharesTag: r.part > 0 && r.userDataTag !== null && (await prisma.cbpInboundMessage.count({ where: { environment: r.environment, mqMessageId: r.mqMessageId, part: { gt: 0 }, userDataTag: r.userDataTag } })) > 1,
    };
    const began = performance.now();
    try {
      let match: InboundMatch | null = null;
      for (const handler of opts.handlers) {
        match = await handler(row);
        if (match) break;
      }
      await prisma.$transaction(async (tx) => {
        // Air answers are marked, and in the history, already (airAmsVerdicts.ts).
        const { count } = await tx.cbpInboundMessage.updateMany({ where: { id: r.id, dispatchedAt: null }, data: { dispatchedAt: new Date() } });
        await tx.cbpInboundMessage.update({
          where: { id: r.id },
          data: {
            dispatchedAt: new Date(),
            parseError: null,
            failingSince: null,
            staffAlertedAt: null, // that was about the failure
            matchedEntityType: match?.entityType ?? null,
            matchedEntityId: match?.entityId ?? null,
            transmissionId: match?.transmissionId ?? null,
            parsed: match?.parsed === undefined ? undefined : JSON.parse(JSON.stringify(match.parsed)),
          },
        });
        if (match && count > 0) {
          const { verdict, notices, reason, texts } = (match.parsed ?? {}) as Partial<ResponseSummary> & { /** Of a document (dis/answers.ts). */ texts?: string[] };
          await recordAnswer(tx, { messageId: r.id, application: r.application, entityType: match.entityType, entityId: match.entityId, transmissionId: match.transmissionId ?? null, verdict, says: [...(notices ?? []).map((n) => n.title ?? n.narrative), ...(reason ? [reason] : []), ...(texts ?? [])].filter(Boolean) });
        }
      });
      result.dispatched++;
      if (match) result.matched++;
      else result.unmatched++;
    } catch (err) {
      await prisma.cbpInboundMessage.update({
        where: { id: r.id },
        data: { parseError: err instanceof Error ? err.message : String(err), triedAt: now, failingSince: err instanceof NotYetError ? null : r.failingSince ?? now },
      });
      result.failed++;
    }
    if (turn.has(r.id)) retrying += performance.now() - began;
  }
  return result;
}

type Pending = Pick<CbpInboundMessage, 'id' | 'part' | 'mqMessageId' | 'environment' | 'application' | 'userDataTag' | 'rawText' | 'receivedAt' | 'failingSince'>;

/** Give each answer of a message a row of its own and set the message itself aside. Null when it holds one answer. */
async function split(whole: Pending): Promise<Pending[] | null> {
  if (whole.part > 0) return null;
  const answers = splitAnswers(whole.application, whole.rawText.split('\n'));
  if (!answers) return null;
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.cbpInboundMessage.updateMany({
      where: { id: whole.id, dispatchedAt: null },
      // Not linked to a send, also when it was once handled in part: its answers are.
      data: { dispatchedAt: new Date(), parseError: null, failingSince: null, matchedEntityType: SPLIT, matchedEntityId: whole.id, transmissionId: null, parsed: Prisma.DbNull },
    });
    if (count === 0) return []; // another run was first
    const { environment, mqMessageId, application, receivedAt } = whole;
    return tx.cbpInboundMessage.createManyAndReturn({
      data: answers.map((a, i) => ({ environment, mqMessageId, application, part: i + 1, rawText: a.lines.join('\n'), userDataTag: a.userDataTag, receivedAt })),
    });
  });
}
