/**
 * Native in-bond transmission (docs/specs/native-inbond.md): send the
 * in-bond (QP add), a cancellation (QP delete) or a recorded event (WP)
 * through our own engine and connection.
 *
 *   1. switches: INBOND_NATIVE rollout; never the production environment
 *      until CBP certifies in-bond on our profile (INBOND_PROD_ENABLED);
 *      never pretend from a production server with no CBP connection
 *   2. lifecycle allows the action (inbondLifecycle)
 *   3. filer identity (resolveInbondFiler); a delete or event reuses the
 *      filer the add went out under
 *   4. add only: our filer on every bill as second notify party, or CBP
 *      sends us no status notifications (CATAIR In-Bond, QP32 Note 1, INB-29)
 *   5. build; engine issues come back as a 422 with fields
 *   6. transmitNative claims the in-bond (and its event) and stores the
 *      transmission row in one transaction, so only a response to this send
 *      can settle it (inbondVerdicts)
 *   7. then it sends: FAILED has already put everything back, UNKNOWN and
 *      SENT wait for CBP
 */
import type { InbondEvent, InbondFiling, Prisma } from '@prisma/client';
import { CHANGED_WHILE_SENDING, isStale, STALE_SEND } from '../editRecord.js';
import { prisma } from '../../config/database.js';
import type { SendAs } from '../approvals/gate.js';
import { env } from '../../config/env.js';
import { buildInbond, type InbondAddInput, type InbondBill, type InbondInput } from '../../abi-engine/inbond/builder.js';
import { buildBatch } from '../../abi-engine/envelope/batch.js';
import { RecordCodecError } from '../../abi-engine/records/codec.js';
import { seesRollout } from '../rollout.js';
import {
  canStartInbondAdd,
  canStartInbondDelete,
  canStartInbondEvent,
  inbondStateOnStart,
  type InbondAction,
  type InbondLifecycleState,
} from './inbondLifecycle.js';
import { loadOrgCbpConfig, resolveInbondFiler } from './filerIdentity.js';
import { afterSend, transmitNative } from './nativeTransmit.js';
import { cbpTransport, cbpTrafficConfig } from './transport.js';
import { cbpSenderFromEnv, requireCbpSender } from './sender.js';

export interface InbondTransmitOutcome {
  httpStatus: number;
  body: Record<string, unknown>;
}

interface Caller {
  filingId: string;
  orgId: string;
  userId: string;
  isPlatformAdmin: boolean;
  /** How it is sent, for the broker's approvals (services/approvals/gate.ts). */
  sendAs?: SendAs;
}

const MAX_NOTIFY_PARTIES = 4; // QP32 carries 1-4 SNP codes (INB-29)

/** Whether this server may send in-bonds for this user right now; null when it may. */
function switchRefusal(isPlatformAdmin: boolean): InbondTransmitOutcome | null {
  if (env.INBOND_NATIVE === 'off') {
    return { httpStatus: 403, body: { error: 'Sending in-bonds to CBP is not switched on yet.', code: 'INBOND_NATIVE_OFF' } };
  }
  if (!seesRollout(env.INBOND_NATIVE, isPlatformAdmin)) {
    return { httpStatus: 403, body: { error: 'Sending in-bonds to CBP is limited to MyCargoLens staff for now.', code: 'INBOND_NATIVE_OFF' } };
  }
  if (cbpTrafficConfig.environment === 'PROD' && !env.INBOND_PROD_ENABLED) {
    return { httpStatus: 503, body: { error: 'Sending in-bonds to CBP is not switched on for production yet.', code: 'INBOND_NOT_CERTIFIED' } };
  }
  if (cbpTrafficConfig.transport === 'mock' && env.NODE_ENV === 'production') {
    return { httpStatus: 503, body: { error: 'This server is not connected to CBP yet.', code: 'CBP_NOT_CONNECTED' } };
  }
  return null;
}

function transportEnvironment(): 'CERT' | 'PROD' | 'MOCK' {
  if (cbpTrafficConfig.transport === 'mock') return 'MOCK';
  return cbpTrafficConfig.environment === 'PROD' ? 'PROD' : 'CERT';
}

/** Our filer as a second notify party on every bill (NNNNXXXNN: port + filer code, INB-29). */
export function withOwnNotifyParty(
  bills: InbondBill[],
  ownCode: string,
): { ok: true; bills: InbondBill[] } | { ok: false; message: string } {
  const out: InbondBill[] = [];
  for (const bill of bills) {
    const snps = bill.secondaryNotifyParties ?? [];
    if (snps.includes(ownCode)) {
      out.push(bill);
      continue;
    }
    if (snps.length >= MAX_NOTIFY_PARTIES) {
      return {
        ok: false,
        message: `Bill ${bill.issuerCode}${bill.billNumber} already names ${MAX_NOTIFY_PARTIES} second notify parties; remove one so CBP can send us its status notifications.`,
      };
    }
    out.push({ ...bill, secondaryNotifyParties: [...snps, ownCode] });
  }
  return { ok: true, bills: out };
}

/**
 * The add's bills as a send would put them on the wire (step 4), so the wire
 * preview shows what CBP will receive. While no filer or sender identity is
 * set up the bills stay as saved: the send itself refuses with the reason.
 */
export async function addBillsAsSent(
  orgId: string,
  bills: InbondBill[],
): Promise<{ ok: true; bills: InbondBill[] } | { ok: false; message: string }> {
  const decision = resolveInbondFiler(await loadOrgCbpConfig(orgId));
  const sender = cbpSenderFromEnv();
  if (!decision.ok || !sender) return { ok: true, bills };
  return withOwnNotifyParty(bills, `${sender.siteCode}${decision.filerCode}`);
}

function buildOrIssues(input: InbondInput): { lines: string[] } | InbondTransmitOutcome {
  try {
    return { lines: buildInbond(input) };
  } catch (err) {
    if (err instanceof RecordCodecError) {
      return {
        httpStatus: 422,
        body: {
          error: 'This in-bond is missing required information.',
          code: 'INBOND_DATA_INCOMPLETE',
          issues: err.issues.map((i) => ({ field: `${i.record}.${i.field}`, message: i.message })),
        },
      };
    }
    throw err;
  }
}

interface Send {
  filing: InbondFiling;
  action: InbondAction;
  started: InbondLifecycleState;
  application: 'QP' | 'WP';
  actionCode: string;
  filerCode: string;
  transactionLines: string[];
  userId: string;
  /** Claim fields only an add changes. */
  claimData?: Prisma.InbondFilingUpdateManyMutationInput;
  sendAs?: SendAs;
  /** The event being sent, claimed together with its in-bond. */
  event?: InbondEvent;
}

async function claimAndSend(c: Send): Promise<InbondTransmitOutcome> {
  const sender = requireCbpSender();
  const { filing, event } = c;
  const result = await transmitNative({
    transport: cbpTransport,
    orgId: c.filing.orgId,
    environment: transportEnvironment(),
    application: c.application,
    action: c.actionCode,
    entityType: event ? 'inbond_event' : 'inbond_filing',
    entityId: event?.id ?? filing.id,
    filerCode: c.filerCode,
    inbondNumber: c.filing.inbondNumber ?? undefined,
    buildWire: (userDataTag) =>
      buildBatch({
        sender,
        appId: c.application,
        blocks: [{ port: sender.siteCode, filerCode: c.filerCode, userData: userDataTag, transactionLines: c.transactionLines }],
      }),
    claim: {
      take: async (tx, transmissionId) => {
        const claimed = await tx.inbondFiling.updateMany({
          where: {
            id: filing.id, pendingAction: null, status: filing.status, lastTransmissionId: filing.lastTransmissionId,
            // An edit landing after the build must not go out unsent.
            ...(c.action === 'ADD' && { payload: { equals: filing.payload as Prisma.InputJsonValue } }),
          },
          data: { ...c.claimData, status: c.started.status, pendingAction: c.started.pendingAction, lastTransmissionId: transmissionId },
        });
        if (claimed.count === 0) return false;
        if (!event) return true;
        const claimedEvent = await tx.inbondEvent.updateMany({
          where: { id: event.id, status: event.status },
          data: { status: 'SENT', transmissionId, rejectionReason: null, respondedAt: null },
        });
        return claimedEvent.count === 1;
      },
      prior: {
        kind: 'inbond',
        filingId: filing.id,
        status: filing.status,
        lastTransmissionId: filing.lastTransmissionId,
        filerCode: filing.filerCode,
        submittedAt: filing.submittedAt?.toISOString() ?? null,
        rejectedAt: filing.rejectedAt?.toISOString() ?? null,
        rejectionReason: filing.rejectionReason,
        event: event
          ? {
              id: event.id, status: event.status, transmissionId: event.transmissionId,
              rejectionReason: event.rejectionReason, respondedAt: event.respondedAt?.toISOString() ?? null,
            }
          : null,
      },
      audit: { userId: c.userId, action: `inbond.native_${c.action.toLowerCase()}`, details: { inbondNumber: filing.inbondNumber, ...(event && { filingId: filing.id, eventAction: c.actionCode }) } },
      approval: () => ({
        kind: event ? 'inbond_event' : 'inbond_filing', recordId: event?.id ?? filing.id, action: c.action === 'ADD' ? 'SEND' : c.action === 'DELETE' ? 'CANCEL' : 'EVENT',
        lines: c.transactionLines, port: sender.siteCode, clientId: filing.clientId,
        content: { payload: filing.payload, ...(event && { event: { action: event.action, payload: event.payload, occurredAt: event.occurredAt } }) },
        warnings: [], sameBill: [], earlierSendUnknown: false, duplicateReason: null, userId: c.userId, sendAs: c.sendAs,
      }),
    },
  });

  if (result.refusal) return result.refusal;
  if (result.status === 'NOT_CLAIMED') {
    const now = await prisma.inbondFiling.findUnique({ where: { id: filing.id }, select: { version: true } });
    return now && now.version !== filing.version ? { httpStatus: 409, body: CHANGED_WHILE_SENDING } : ALREADY_PENDING;
  }

  if (result.status === 'FAILED') {
    return { httpStatus: 502, body: { error: result.message ?? 'Nothing was sent to CBP; you can try again.', detail: result.lastError } };
  }

  const what = c.action === 'ADD' ? 'In-bond' : c.action === 'DELETE' ? 'In-bond cancellation' : `In-bond event ${c.actionCode}`;
  await afterSend(result.id, () => prisma.inbondStatusHistory.create({
    data: {
      filingId: c.filing.id,
      status: c.started.status,
      message: `${what} transmitted to CBP under filer ${c.filerCode}` + (result.status === 'UNKNOWN' ? ' (outcome unknown; awaiting CBP)' : ''),
      changedById: c.userId,
    },
  }));
  return {
    httpStatus: 202,
    body: { transmissionId: result.id, outcome: result.status, filerCode: c.filerCode, status: c.started.status, pendingAction: c.started.pendingAction },
  };
}

const ALREADY_PENDING: InbondTransmitOutcome = {
  httpStatus: 409,
  body: { error: 'This in-bond is already being transmitted.', code: 'INBOND_ALREADY_PENDING' },
};

export async function transmitInbondAdd(caller: Caller & { /** What the screen shows (editRecord.ts). */ opened?: unknown }): Promise<InbondTransmitOutcome> {
  const refused = switchRefusal(caller.isPlatformAdmin);
  if (refused) return refused;

  const filing = await prisma.inbondFiling.findFirst({ where: { id: caller.filingId, orgId: caller.orgId } });
  if (!filing) return { httpStatus: 404, body: { error: 'In-bond filing not found' } };
  if (isStale(caller.opened, filing)) return { httpStatus: 409, body: STALE_SEND };
  const allowed = canStartInbondAdd(filing);
  if (!allowed.ok) return { httpStatus: 409, body: { error: allowed.reason, code: 'INBOND_ACTION_NOT_ALLOWED' } };

  const decision = resolveInbondFiler(await loadOrgCbpConfig(caller.orgId));
  if (!decision.ok) return { httpStatus: 409, body: { error: decision.message, code: decision.code } };
  const filerCode = decision.filerCode;

  const payload = filing.payload as unknown as Omit<InbondAddInput, 'kind'>;
  const sender = requireCbpSender();
  const notify = withOwnNotifyParty(payload.bills ?? [], `${sender.siteCode}${filerCode}`);
  if (!notify.ok) return { httpStatus: 422, body: { error: notify.message, code: 'INBOND_NOTIFY_PARTIES_FULL' } };
  const built = buildOrIssues({ ...payload, kind: 'add', bills: notify.bills });
  if (!('lines' in built)) return built;

  const started = inbondStateOnStart(filing, 'ADD');
  return claimAndSend({
    filing, action: 'ADD', started, application: 'QP', actionCode: 'A', filerCode,
    transactionLines: built.lines, userId: caller.userId, sendAs: caller.sendAs,
    claimData: { filerCode, submittedAt: new Date(), rejectionReason: null, rejectedAt: null },
  });
}

export async function transmitInbondDelete(caller: Caller): Promise<InbondTransmitOutcome> {
  const refused = switchRefusal(caller.isPlatformAdmin);
  if (refused) return refused;

  const filing = await prisma.inbondFiling.findFirst({ where: { id: caller.filingId, orgId: caller.orgId } });
  if (!filing) return { httpStatus: 404, body: { error: 'In-bond filing not found' } };
  const allowed = canStartInbondDelete(filing);
  if (!allowed.ok) return { httpStatus: 409, body: { error: allowed.reason, code: 'INBOND_ACTION_NOT_ALLOWED' } };
  if (!filing.filerCode || !filing.inbondNumber) {
    return { httpStatus: 409, body: { error: 'This in-bond has no CBP filing on record to cancel.', code: 'INBOND_NOT_ON_FILE' } };
  }

  const built = buildOrIssues({ kind: 'delete', inBondNumber: filing.inbondNumber });
  if (!('lines' in built)) return built;

  const started = inbondStateOnStart(filing, 'DELETE');
  return claimAndSend({
    filing, action: 'DELETE', started, application: 'QP', actionCode: 'D', filerCode: filing.filerCode,
    transactionLines: built.lines, userId: caller.userId, sendAs: caller.sendAs,
  });
}

/** Events that may be (re)sent: recorded, or rejected by CBP and sent again. */
const SENDABLE_EVENT_STATUSES = new Set(['RECORDED', 'REJECTED']);

export async function transmitInbondEvent(caller: Caller & { eventId: string }): Promise<InbondTransmitOutcome> {
  const refused = switchRefusal(caller.isPlatformAdmin);
  if (refused) return refused;

  const filing = await prisma.inbondFiling.findFirst({ where: { id: caller.filingId, orgId: caller.orgId } });
  if (!filing) return { httpStatus: 404, body: { error: 'In-bond filing not found' } };
  const event = await prisma.inbondEvent.findFirst({ where: { id: caller.eventId, filingId: filing.id } });
  if (!event) return { httpStatus: 404, body: { error: 'In-bond event not found' } };
  if (!SENDABLE_EVENT_STATUSES.has(event.status) || !event.wireText) {
    return { httpStatus: 409, body: { error: `This event is ${event.status.toLowerCase()} and cannot be sent.`, code: 'INBOND_EVENT_NOT_SENDABLE' } };
  }
  const allowed = canStartInbondEvent(filing, event.action, filing.entryType);
  if (!allowed.ok) return { httpStatus: 409, body: { error: allowed.reason, code: 'INBOND_ACTION_NOT_ALLOWED' } };
  if (!filing.filerCode) {
    return { httpStatus: 409, body: { error: 'This in-bond has no CBP filing on record.', code: 'INBOND_NOT_ON_FILE' } };
  }

  const started = inbondStateOnStart(filing, 'EVENT');
  return claimAndSend({
    filing, action: 'EVENT', started, application: 'WP', actionCode: event.action, filerCode: filing.filerCode,
    // The event's wire was built and validated by the engine when it was recorded.
    transactionLines: event.wireText.split('\n'),
    userId: caller.userId, sendAs: caller.sendAs, event,
  });
}
