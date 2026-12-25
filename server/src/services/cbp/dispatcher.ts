/**
 * Inbound dispatcher (native go-live spec D1/D3).
 *
 * Works only from stored rows (cbp_inbound_messages), never from the queue.
 * Each undispatched row is offered to the handlers in order; the first that
 * claims it records what it matched. Rows no handler claims are marked
 * dispatched with no entity: the "unmatched" list an admin reviews, so no
 * CBP message is silently dropped. A handler error leaves the row pending
 * (with the error recorded) so a transient failure retries next run. One that
 * keeps failing is retried less often, after the messages that never failed,
 * so it cannot hold them back; failingMessages.ts tells staff.
 */
import { prisma } from '../../config/database.js';
import { STANDARD_MESSAGE_IDENTIFIERS } from '../../abi-engine/airAms/codec.js';

/**
 * Which stored rows a run reads. ABI and ACE Air Manifest rows share the
 * table but never each other's handlers: air rows are those whose
 * application is a CAMIR-Air message identifier (FSN, FER, ...).
 */
export type DispatchScope = 'abi' | 'air';
/** 'AIR': an air message we could not read (airAmsVerdicts.ts). */
const AIR_APPLICATIONS = [...STANDARD_MESSAGE_IDENTIFIERS, 'AIR'];
export function scopeWhere(scope: DispatchScope | undefined) {
  if (scope === 'air') return { application: { in: AIR_APPLICATIONS } };
  if (scope === 'abi') return { OR: [{ application: null }, { application: { notIn: AIR_APPLICATIONS } }] };
  return {};
}

export interface InboundRow {
  id: string;
  environment: string;
  application: string | null;
  userDataTag: string | null;
  lines: string[];
  receivedAt?: Date;
}

export interface InboundMatch {
  entityType: string;
  entityId: string;
  transmissionId?: string;
  parsed?: unknown;
}

export type InboundHandler = (row: InboundRow) => Promise<InboundMatch | null>;

/** Tried every minute at first, then after 1, 2, 4, ... minutes, up to an hour. */
const QUICK_TRIES = 5;
function retryAfter(failures: number, now: Date): Date | null {
  if (failures < QUICK_TRIES) return null;
  return new Date(now.getTime() + Math.min(60, 2 ** (failures - QUICK_TRIES)) * 60_000);
}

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
  const rows = await prisma.cbpInboundMessage.findMany({
    where: { environment: opts.environment, dispatchedAt: null, AND: [scopeWhere(opts.scope), { OR: [{ retryAt: null }, { retryAt: { lte: now } }] }] },
    orderBy: [{ failedAttempts: 'asc' }, { receivedAt: 'asc' }],
    take: opts.limit ?? 100,
    select: { id: true, environment: true, application: true, userDataTag: true, rawText: true, receivedAt: true, failedAttempts: true },
  });
  // Those that failed are chosen last, but handled in the order CBP sent them.
  rows.sort((a, b) => a.receivedAt.getTime() - b.receivedAt.getTime());
  const result: DispatchResult = { dispatched: 0, matched: 0, unmatched: 0, failed: 0 };

  for (const r of rows) {
    const row: InboundRow = {
      id: r.id,
      environment: r.environment,
      application: r.application,
      userDataTag: r.userDataTag,
      lines: r.rawText.split('\n'),
      receivedAt: r.receivedAt,
    };
    try {
      let match: InboundMatch | null = null;
      for (const handler of opts.handlers) {
        match = await handler(row);
        if (match) break;
      }
      await prisma.cbpInboundMessage.update({
        where: { id: r.id },
        data: {
          dispatchedAt: new Date(),
          parseError: null,
          retryAt: null,
          matchedEntityType: match?.entityType ?? null,
          matchedEntityId: match?.entityId ?? null,
          transmissionId: match?.transmissionId ?? null,
          parsed: match?.parsed === undefined ? undefined : JSON.parse(JSON.stringify(match.parsed)),
        },
      });
      result.dispatched++;
      if (match) result.matched++;
      else result.unmatched++;
    } catch (err) {
      await prisma.cbpInboundMessage.update({
        where: { id: r.id },
        data: { parseError: err instanceof Error ? err.message : String(err), failedAttempts: { increment: 1 }, retryAt: retryAfter(r.failedAttempts + 1, now) },
      });
      result.failed++;
    }
  }
  return result;
}
