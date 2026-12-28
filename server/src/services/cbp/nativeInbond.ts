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
 *   6. atomic claim carrying the new transmission id, so only a response to
 *      this send can settle it (inbondVerdicts)
 *   7. transmitNative: FAILED rolls back, UNKNOWN and SENT wait for CBP
 */
import { randomUUID } from 'node:crypto';
import { prisma } from '../../config/database.js';
import { env } from '../../config/env.js';
import { buildInbond, type InbondAddInput, type InbondBill, type InbondInput } from '../../abi-engine/inbond/builder.js';
import { buildBatch } from '../../abi-engine/envelope/batch.js';
import { RecordCodecError } from '../../abi-engine/records/codec.js';
import { seesRollout } from '../rollout.js';
import {
  canStartInbondAdd,
  canStartInbondDelete,
  canStartInbondEvent,
  inbondStateOnSendFailed,
  inbondStateOnStart,
  type InbondAction,
  type InbondLifecycleState,
} from './inbondLifecycle.js';
import { loadOrgCbpConfig, resolveInbondFiler } from './filerIdentity.js';
import { transmitNative } from './nativeTransmit.js';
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
    return { httpStatus: 503, body: { error: 'In-bond filing is not yet certified by CBP for production.', code: 'INBOND_NOT_CERTIFIED' } };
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

interface Claimed {
  filing: InbondLifecycleState & { id: string; orgId: string; lastTransmissionId: string | null; inbondNumber: string | null };
  action: InbondAction;
  started: InbondLifecycleState;
  transmissionId: string;
  application: 'QP' | 'WP';
  actionCode: string;
  filerCode: string;
  transactionLines: string[];
  entityType: 'inbond_filing' | 'inbond_event';
  entityId: string;
  userId: string;
  /** Undo anything beyond the filing claim (the event's SENT mark) when the send never left. */
  rollbackExtra?: () => Promise<void>;
}

/** Send a claimed action; roll the claim back when it provably never left. */
async function sendClaimed(c: Claimed): Promise<InbondTransmitOutcome> {
  const sender = requireCbpSender();
  const result = await transmitNative({
    id: c.transmissionId,
    transport: cbpTransport,
    orgId: c.filing.orgId,
    environment: transportEnvironment(),
    application: c.application,
    action: c.actionCode,
    entityType: c.entityType,
    entityId: c.entityId,
    filerCode: c.filerCode,
    inbondNumber: c.filing.inbondNumber ?? undefined,
    buildWire: (userDataTag) =>
      buildBatch({
        sender,
        appId: c.application,
        blocks: [{ port: sender.siteCode, filerCode: c.filerCode, userData: userDataTag, transactionLines: c.transactionLines }],
      }),
  });

  if (result.status === 'FAILED') {
    const back = inbondStateOnSendFailed(c.started);
    await prisma.inbondFiling.update({
      where: { id: c.filing.id },
      data: {
        status: back.status,
        pendingAction: back.pendingAction,
        // CBP never saw this one; its responses still belong to the previous.
        lastTransmissionId: c.filing.lastTransmissionId,
      },
    });
    await c.rollbackExtra?.();
    return { httpStatus: 502, body: { error: 'Nothing was sent to CBP; you can try again.', detail: result.lastError } };
  }

  const what = c.action === 'ADD' ? 'In-bond' : c.action === 'DELETE' ? 'In-bond cancellation' : `In-bond event ${c.actionCode}`;
  await prisma.inbondStatusHistory.create({
    data: {
      filingId: c.filing.id,
      status: c.started.status,
      message: `${what} transmitted to CBP under filer ${c.filerCode}` + (result.status === 'UNKNOWN' ? ' (outcome unknown; awaiting CBP)' : ''),
      changedById: c.userId,
    },
  });
  return {
    httpStatus: 202,
    body: { transmissionId: result.id, outcome: result.status, filerCode: c.filerCode, status: c.started.status, pendingAction: c.started.pendingAction },
  };
}

const ALREADY_PENDING: InbondTransmitOutcome = {
  httpStatus: 409,
  body: { error: 'This in-bond is already being transmitted.', code: 'INBOND_ALREADY_PENDING' },
};

export async function transmitInbondAdd(caller: Caller): Promise<InbondTransmitOutcome> {
  const refused = switchRefusal(caller.isPlatformAdmin);
  if (refused) return refused;

  const filing = await prisma.inbondFiling.findFirst({ where: { id: caller.filingId, orgId: caller.orgId } });
  if (!filing) return { httpStatus: 404, body: { error: 'In-bond filing not found' } };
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
  const transmissionId = randomUUID();
  const claimed = await prisma.inbondFiling.updateMany({
    where: { id: filing.id, pendingAction: null, status: filing.status },
    data: {
      status: started.status,
      pendingAction: started.pendingAction,
      lastTransmissionId: transmissionId,
      filerCode,
      submittedAt: new Date(),
      rejectionReason: null,
      rejectedAt: null,
    },
  });
  if (claimed.count === 0) return ALREADY_PENDING;

  return sendClaimed({
    filing, action: 'ADD', started, transmissionId, application: 'QP', actionCode: 'A', filerCode,
    transactionLines: built.lines, entityType: 'inbond_filing', entityId: filing.id, userId: caller.userId,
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
  const transmissionId = randomUUID();
  const claimed = await prisma.inbondFiling.updateMany({
    where: { id: filing.id, pendingAction: null, status: filing.status },
    data: { pendingAction: started.pendingAction, lastTransmissionId: transmissionId },
  });
  if (claimed.count === 0) return ALREADY_PENDING;

  return sendClaimed({
    filing, action: 'DELETE', started, transmissionId, application: 'QP', actionCode: 'D', filerCode: filing.filerCode,
    transactionLines: built.lines, entityType: 'inbond_filing', entityId: filing.id, userId: caller.userId,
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
  const transmissionId = randomUUID();
  const claimed = await prisma.inbondFiling.updateMany({
    where: { id: filing.id, pendingAction: null, status: filing.status },
    data: { pendingAction: started.pendingAction, lastTransmissionId: transmissionId },
  });
  if (claimed.count === 0) return ALREADY_PENDING;
  await prisma.inbondEvent.updateMany({
    where: { id: event.id },
    data: { status: 'SENT', transmissionId, rejectionReason: null, respondedAt: null },
  });

  return sendClaimed({
    filing, action: 'EVENT', started, transmissionId, application: 'WP', actionCode: event.action, filerCode: filing.filerCode,
    // The event's wire was built and validated by the engine when it was recorded.
    transactionLines: event.wireText.split('\n'),
    entityType: 'inbond_event', entityId: event.id, userId: caller.userId,
    rollbackExtra: async () => {
      await prisma.inbondEvent.update({
        where: { id: event.id },
        data: { status: event.status, transmissionId: event.transmissionId, rejectionReason: event.rejectionReason },
      });
    },
  });
}
