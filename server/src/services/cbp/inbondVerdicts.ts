/**
 * Apply CBP's verdict to an in-bond (docs/specs/native-inbond.md).
 *
 * The one place a CBP in-bond outcome changes the filing: status (via
 * inbondLifecycle), CBP's rejection detail in its own words, history and a
 * notification. Exactly once: the update claims the filing only while that
 * transmission is still pending, so a duplicate, late or stale response
 * changes nothing and fires nothing.
 *
 * QT settles an add or delete (entity inbond_filing); WT settles an event
 * (entity inbond_event) and the filing with it. NS status notifications are
 * recorded on the in-bond they name; in Phase 1 only a granted diversion
 * (disposition 3W, per CBP's in-bond FAQ) changes anything, by moving the
 * destination to the port the diversion request named.
 */
import { prisma } from '../../config/database.js';
import { notifyIn } from '../notifications.js';
import { inbondStateOnVerdict } from './inbondLifecycle.js';
import type { ResponseSummary } from './responses.js';

const ARRIVALS = new Set(['1', '2', '3']);
const EXPORTS = new Set(['5', '6', '7']);
const DIVERSION_GRANTED = '3W';

const inbondLink = (filingId: string) => `/inbond/${filingId}`;

function rejectionJson(summary: ResponseSummary): string {
  return JSON.stringify({
    summary: summary.narrative ?? 'Rejected by CBP',
    errors: summary.conditions.map((c) => ({ code: c.code, narrative: c.narrative, explanation: c.explanation, blocking: c.blocking })),
  });
}

function describeAction(pendingAction: string, eventAction?: string): string {
  if (pendingAction === 'ADD') return 'In-bond';
  if (pendingAction === 'DELETE') return 'In-bond cancellation';
  if (eventAction && ARRIVALS.has(eventAction)) return 'In-bond arrival';
  if (eventAction && EXPORTS.has(eventAction)) return 'In-bond export';
  if (eventAction === 'A') return 'In-bond transfer of liability';
  if (eventAction === 'Z') return 'In-bond diversion request';
  return 'In-bond event';
}

interface FilingRow {
  id: string;
  orgId: string;
  status: string;
  cbpState: string;
  pendingAction: string | null;
  lastTransmissionId: string | null;
  inbondNumber: string | null;
}

export async function applyInbondVerdict(opts: {
  entityType: string;
  entityId: string;
  transmissionId: string;
  summary: ResponseSummary;
}): Promise<void> {
  const { summary } = opts;
  if (summary.verdict !== 'ACCEPTED' && summary.verdict !== 'REJECTED') return;
  const accepted = summary.verdict === 'ACCEPTED';

  let filing: FilingRow | null;
  let event: { id: string; action: string } | null = null;
  if (opts.entityType === 'inbond_event') {
    const row = await prisma.inbondEvent.findUnique({ where: { id: opts.entityId }, include: { filing: true } });
    if (!row) return;
    event = { id: row.id, action: row.action };
    filing = row.filing;
  } else {
    filing = await prisma.inbondFiling.findUnique({ where: { id: opts.entityId } });
  }
  if (!filing || !filing.pendingAction || filing.lastTransmissionId !== opts.transmissionId) return;
  if ((filing.pendingAction === 'EVENT') !== (event !== null)) return; // a response for the other kind of action

  const action = filing.pendingAction;
  const next = inbondStateOnVerdict(filing, summary.verdict, event?.action);
  const now = new Date();
  const reason = accepted ? null : rejectionJson(summary);
  const what = describeAction(action, event?.action);

  // The notice is stored with the answer: a crash loses both or neither, and both come back.
  const publish = await prisma.$transaction(async (tx) => {
    const claimed = await tx.inbondFiling.updateMany({
      where: { id: filing.id, pendingAction: action, lastTransmissionId: opts.transmissionId },
      data: {
        status: next.status,
        cbpState: next.cbpState,
        pendingAction: null,
        ...(action === 'ADD' && accepted && { acceptedAt: now, rejectedAt: null, rejectionReason: null }),
        ...(action === 'ADD' && !accepted && { rejectedAt: now, rejectionReason: reason }),
        ...(action === 'DELETE' && accepted && { cancelledAt: now }),
        ...(event && accepted && ARRIVALS.has(event.action) && { arrivedAt: now }),
        ...(event && accepted && EXPORTS.has(event.action) && { exportedAt: now }),
      },
    });
    if (claimed.count === 0) return null;
    if (event) {
      await tx.inbondEvent.update({
        where: { id: event.id },
        data: { status: accepted ? 'ACCEPTED' : 'REJECTED', rejectionReason: reason, respondedAt: now },
      });
    }
    await tx.inbondStatusHistory.create({
      data: {
        filingId: filing.id,
        status: next.status,
        message: `${what} ${accepted ? 'accepted' : 'rejected'} by CBP` +
          (!accepted && summary.conditions.length ? `: ${summary.conditions.map((c) => c.narrative).join('; ')}` : ''),
        cbpResponse: { transmissionId: opts.transmissionId, summary } as never,
      },
    });
    const ref = filing.inbondNumber ?? filing.id.slice(0, 8);
    return notifyIn(tx, {
      kind: accepted ? 'inbond_accepted' : 'inbond_rejected',
      audience: { orgId: filing.orgId, roles: ['OPERATOR', 'ADMIN', 'OWNER'] },
      title: `${what} ${accepted ? 'accepted' : 'rejected'} by CBP`,
      message: accepted
        ? `${what} ${ref} was accepted by CBP.`
        : `${what} ${ref} was rejected by CBP: ${summary.conditions.map((c) => c.narrative).join('; ') || summary.narrative || 'see the in-bond for details'}.`,
      linkUrl: inbondLink(filing.id),
      metadata: { inbondNumber: ref, transmissionId: opts.transmissionId },
    });
  });
  publish?.();
}

/** Record an NS status notification on the in-bond it names. */
export async function applyInbondStatusNotification(opts: { filingId: string; summary: ResponseSummary }): Promise<void> {
  const filing = await prisma.inbondFiling.findUnique({ where: { id: opts.filingId } });
  if (!filing) return;
  const latest = opts.summary.conditions[opts.summary.conditions.length - 1];
  if (!latest) return;
  const code = latest.code;
  const now = new Date();

  let diversionPort: string | undefined;
  if (code === DIVERSION_GRANTED) {
    const request = await prisma.inbondEvent.findFirst({
      where: { filingId: filing.id, action: 'Z', status: { in: ['SENT', 'ACCEPTED'] } },
      orderBy: { createdAt: 'desc' },
    });
    const port = (request?.payload as { port?: unknown } | null)?.port;
    if (typeof port === 'string' && port.trim()) diversionPort = port.trim();
  }

  await prisma.inbondFiling.update({
    where: { id: filing.id },
    data: {
      lastDispositionCode: code.slice(0, 4),
      lastDispositionAt: now,
      ...(diversionPort && {
        portOfDestination: diversionPort,
        payload: { ...(filing as { payload?: Record<string, unknown> }).payload, usPortOfDestination: diversionPort },
      }),
    },
  });
  await prisma.inbondStatusHistory.create({
    data: {
      filingId: filing.id,
      status: filing.status,
      message: diversionPort
        ? `CBP granted the diversion to port ${diversionPort} (disposition ${code})`
        : `CBP status notification: disposition ${code}${latest.explanation ? ` (${latest.explanation})` : ''}`,
      cbpResponse: { summary: opts.summary } as never,
    },
  });
}
