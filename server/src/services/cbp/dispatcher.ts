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
  const select = { id: true, environment: true, application: true, userDataTag: true, rawText: true, receivedAt: true, failingSince: true };
  const [fresh, triedBefore] = await Promise.all([
    prisma.cbpInboundMessage.findMany({ where: { ...pending, triedAt: null }, orderBy: { receivedAt: 'asc' }, take: limit, select }),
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
  const rows = [...fresh, ...triedBefore].sort((a, b) => (turn.get(a.id) ?? 0) - (turn.get(b.id) ?? 0) || a.receivedAt.getTime() - b.receivedAt.getTime());
  const result: DispatchResult = { dispatched: 0, matched: 0, unmatched: 0, failed: 0 };

  let retrying = 0;
  for (const r of rows) {
    // Not for air: one left out would let later answers for its shipment pass it.
    if (turn.has(r.id) && opts.scope !== 'air' && retrying > RETRY_BUDGET_MS) continue;
    const row: InboundRow = {
      id: r.id,
      environment: r.environment,
      application: r.application,
      userDataTag: r.userDataTag,
      lines: r.rawText.split('\n'),
      receivedAt: r.receivedAt,
    };
    const began = performance.now();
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
          failingSince: null,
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
        data: { parseError: err instanceof Error ? err.message : String(err), triedAt: now, failingSince: err instanceof NotYetError ? null : r.failingSince ?? now },
      });
      result.failed++;
    }
    if (turn.has(r.id)) retrying += performance.now() - began;
  }
  return result;
}
