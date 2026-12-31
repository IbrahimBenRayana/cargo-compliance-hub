/**
 * Native ISF transmission (native go-live 3.3): add, replace or delete an
 * ISF through our own certified engine.
 *
 *   1. lifecycle allows the action (isfLifecycle)
 *   2. filer identity: ADD resolves SIGMA (S7P) or the client's code;
 *      REPLACE / DELETE reuse the code CBP accepted the ISF under
 *   3. map + build with the honest mapper; missing data -> 422 with fields
 *   4. transmitNative claims the ISF (pendingAction) and stores the
 *      transmission row in one transaction, so concurrent submits cannot both
 *      send and only a response to this send can settle it; a REPLACE's edits
 *      are sent but wait in pendingChanges until CBP accepts
 *   5. then it sends; FAILED has already put the ISF back as it was, UNKNOWN
 *      stays awaiting CBP, SENT waits for CBP's response (isfVerdicts)
 */
import { Prisma, type Filing } from '@prisma/client';
import { earlierSendRefusal, earlierSendUnknown, isfBills, newBills, othersOnBill, sameBillRefusal, typedReason, type Bill, type SameBill } from './sameBill.js';
import { CHANGED_WHILE_SENDING } from '../editRecord.js';
import { prisma } from '../../config/database.js';
import { changesBetween } from '../history/changes.js';
import { approvedReason, REASON_NEEDED, type SendAs } from '../approvals/gate.js';
import { env } from '../../config/env.js';
import { mapFilingToIsfInput, type PlatformIsfFiling } from '../../abi-engine/isf/fromFiling.js';
import { buildIsf } from '../../abi-engine/isf/builder.js';
import { buildBatch } from '../../abi-engine/envelope/batch.js';
import { RecordCodecError } from '../../abi-engine/records/codec.js';
import { notifyFilingSubmitted } from '../notifications.js';
import { canStartIsfAction, isfEditsToRow, isfStateOnStart, type IsfAction, type IsfEdits } from './isfLifecycle.js';
import { loadOrgCbpConfig, resolveIsfFiler } from './filerIdentity.js';
import { allSeen, clientWarnings, stopped, warningsRefusal, type Acknowledged, type ClientWarning } from '../clients/readiness.js';
import { afterSend, transmitNative } from './nativeTransmit.js';
import { cbpTransport, cbpTrafficConfig } from './transport.js';
import { requireCbpSender } from './sender.js';

/** Today in New York as MMDDYY, for the A and Z records. CBP asked for it on ISFs (Dec 28 2026). */
function transmissionDate(): string {
  return new Date()
    .toLocaleDateString('en-US', { timeZone: 'America/New_York', year: '2-digit', month: '2-digit', day: '2-digit' })
    .replaceAll('/', '');
}

const ACTION_CODE: Record<IsfAction, 'A' | 'R' | 'D'> = { ADD: 'A', REPLACE: 'R', DELETE: 'D' };
const APPROVAL_ACTION = { ADD: 'SEND', REPLACE: 'CORRECT', DELETE: 'CANCEL' } as const;

/** For the history: what CBP is asked to change. The deadline follows from the dates. */
function isfChanges(filing: Filing, edits: IsfEdits) {
  const { filingDeadline: _follows, ...to } = isfEditsToRow(edits, filing);
  // As JSON, so that a day is compared as a day.
  const plain = (v: object) => JSON.parse(JSON.stringify(v, (_, x) => x ?? null)) as Record<string, unknown>;
  const { list, more } = changesBetween(plain(Object.fromEntries(Object.keys(to).map((k) => [k, filing[k as keyof Filing]]))), plain(to));
  return { changes: list.map((c) => (c.field === 'clientId' ? { ...c, field: 'client_id' } : c)), ...(more > 0 && { more }) };
}

export interface IsfTransmitOutcome {
  httpStatus: number;
  body: Record<string, unknown>;
}

export async function transmitIsfNative(opts: {
  filingId: string;
  orgId: string;
  userId: string;
  action: IsfAction;
  /** REPLACE only: the fields to change. */
  edits?: IsfEdits;
  /** Codes of the warnings it is sent with (kept in the audit log). */
  sentDespite?: Array<{ code: string; message: string }>;
  /** The API key that asked for it, when it was not a person in the app. */
  apiKeyId?: string;
  /** Why a second ISF for a bill is right (services/cbp/sameBill.ts). */
  duplicateReason?: unknown;
  /** Somebody saw what the client's file says against it (services/clients/readiness.ts). */
  acknowledgeWarnings?: Acknowledged;
  /** The version the caller checked: only that one goes. */
  checkedVersion?: number;
  /** How it is sent, for the broker's approvals (services/approvals/gate.ts). */
  sendAs?: SendAs;
}): Promise<IsfTransmitOutcome> {
  // A production server not connected to CBP must say so, never pretend.
  if (cbpTrafficConfig.transport === 'mock' && env.NODE_ENV === 'production') {
    return { httpStatus: 503, body: { error: 'This server is not connected to CBP yet.', code: 'CBP_NOT_CONNECTED' } };
  }

  const filing = await prisma.filing.findFirst({ where: { id: opts.filingId, orgId: opts.orgId } });
  if (!filing) return { httpStatus: 404, body: { error: 'Filing not found' } };

  if (opts.checkedVersion !== undefined && opts.checkedVersion !== filing.version) return { httpStatus: 409, body: CHANGED_WHILE_SENDING };
  const allowed = canStartIsfAction(filing, opts.action);
  if (!allowed.ok) return { httpStatus: 409, body: { error: allowed.reason, code: 'ISF_ACTION_NOT_ALLOWED' } };

  let filerCode: string;
  if (opts.action === 'ADD') {
    const decision = resolveIsfFiler(await loadOrgCbpConfig(opts.orgId), filing.isfFilerMode);
    if (!decision.ok) return { httpStatus: 409, body: { error: decision.message, code: decision.code } };
    filerCode = decision.filerCode;
  } else {
    if (!filing.isfFilerCode || !filing.cbpTransactionId) {
      return { httpStatus: 409, body: { error: 'This ISF has no CBP transaction on file to amend or delete.', code: 'ISF_NOT_ON_FILE' } };
    }
    filerCode = filing.isfFilerCode;
  }

  let transactionLines: string[];
  let toSend: typeof filing;
  let bills: Bill[] = [];
  let warnings: ClientWarning[] = [];
  try {
    toSend = opts.edits ? { ...filing, ...isfEditsToRow(opts.edits, filing) } : filing;
    if (opts.action === 'ADD') bills = isfBills(filing);
    if (opts.action === 'REPLACE') bills = newBills(isfBills(toSend as typeof filing), isfBills(filing));
    const input = mapFilingToIsfInput(toSend as unknown as PlatformIsfFiling, {
      action: ACTION_CODE[opts.action],
      isfTransactionNumber: filing.cbpTransactionId ?? undefined,
    });
    transactionLines = buildIsf(input);
    if (opts.action !== 'DELETE') {
      // The number as it goes out: an ISF-5 can name its filer elsewhere.
      warnings = await clientWarnings(opts, { clientId: toSend.clientId, importerNumber: input.importer.number, ...(input.bond?.type === '8' && { continuousBond: {} }) });
    }
  } catch (err) {
    if (err instanceof RecordCodecError) {
      return {
        httpStatus: 422,
        body: { error: 'This ISF is missing required information.', code: 'ISF_DATA_INCOMPLETE', issues: err.issues },
      };
    }
    throw err;
  }

  const stop = stopped(warnings);
  if (stop) return stop;
  if (!allSeen(warnings, opts.acknowledgeWarnings)) return { httpStatus: 409, body: warningsRefusal(warnings) };

  const sender = requireCbpSender();
  const started = isfStateOnStart(filing, opts.action);
  const typed = typedReason(opts.duplicateReason);
  let reason = typed;
  const sentDespite = [...(opts.sentDespite ?? []), ...warnings].map((w) => w.code);
  const details: Record<string, unknown> = {
    ...(opts.edits && isfChanges(filing, opts.edits)),
    ...(sentDespite.length > 0 && { sentDespite }),
    ...(opts.apiKeyId && { apiKeyId: opts.apiKeyId }),
  };
  let others: SameBill[] = [];
  /** From before the organization left CustomsCity. */
  let again = false;
  const result = await transmitNative({
    transport: cbpTransport,
    orgId: opts.orgId,
    environment: cbpTrafficConfig.transport === 'mock' ? 'MOCK' : cbpTrafficConfig.environment === 'PROD' ? 'PROD' : 'CERT',
    application: 'SF',
    action: ACTION_CODE[opts.action],
    entityType: 'filing',
    entityId: filing.id,
    filerCode,
    isfTransactionNumber: filing.cbpTransactionId ?? undefined,
    buildWire: (userDataTag) =>
      buildBatch({
        sender,
        appId: 'SF',
        transmissionDate: transmissionDate(),
        blocks: [{ port: sender.siteCode, filerCode, userData: userDataTag, transactionLines }],
      }),
    claim: {
      take: async (tx, transmissionId) => {
        others = await othersOnBill(tx, 'filing', filing, bills);
        again = opts.action === 'ADD' && await earlierSendUnknown(tx, 'filing', filing.id);
        // Asking again, it is typed again.
        if (!opts.sendAs?.ask) reason ??= await approvedReason(tx, { orgId: opts.orgId, kind: 'filing', recordId: filing.id, action: APPROVAL_ACTION[opts.action] }, others, again);
        if ((others.length > 0 || again) && !reason) return false;
        if (others.length > 0 || again) details.sameBill = { reason, others: others.map((o) => o.id), ...(again && { earlierSendUnknown: true }) };
        const claimed = await tx.filing.updateMany({
          where: { id: filing.id, version: filing.version, pendingAction: null, status: filing.status, lastTransmissionId: filing.lastTransmissionId },
          data: {
            status: started.status,
            pendingAction: started.pendingAction,
            lastTransmissionId: transmissionId,
            // A new add supersedes the previous attempt's rejection.
            ...(opts.action === 'ADD' && { submittedAt: new Date(), rejectionReason: null, rejectedAt: null }),
            ...(opts.edits && { pendingChanges: opts.edits as Prisma.InputJsonValue }),
          },
        });
        return claimed.count === 1;
      },
      prior: {
        kind: 'filing',
        status: filing.status,
        lastTransmissionId: filing.lastTransmissionId,
        submittedAt: filing.submittedAt?.toISOString() ?? null,
        rejectedAt: filing.rejectedAt?.toISOString() ?? null,
        rejectionReason: filing.rejectionReason,
        dropPendingChanges: Boolean(opts.edits),
      },
      audit: { userId: opts.userId, action: `filing.native_${opts.action.toLowerCase()}`, details },
      approval: () => ({
        kind: 'filing', recordId: filing.id, action: APPROVAL_ACTION[opts.action], lines: transactionLines, port: sender.siteCode, clientId: toSend.clientId,
        // CBP's version and the changes to it, side by side.
        content: { filing, ...(opts.edits && { edits: opts.edits }) }, warnings: [...(opts.sentDespite ?? []), ...warnings], sameBill: others, earlierSendUnknown: again, duplicateReason: reason || null, reasonFromApproval: !!reason && !typed,
        userId: opts.userId, sendAs: opts.sendAs,
      }),
    },
  });

  if (result.refusal?.body.code === REASON_NEEDED) return again ? earlierSendRefusal('ISF', others) : sameBillRefusal('ISF', others);
  if (result.refusal) return result.refusal;
  if (result.status === 'NOT_CLAIMED') {
    if (again && !reason) return earlierSendRefusal('ISF', others);
    if (others.length > 0 && !reason) return sameBillRefusal('ISF', others);
    const now = await prisma.filing.findUnique({ where: { id: filing.id }, select: { version: true } });
    if (now && now.version !== filing.version) return { httpStatus: 409, body: CHANGED_WHILE_SENDING };
    return { httpStatus: 409, body: { error: 'This ISF is already being transmitted.', code: 'ISF_ALREADY_PENDING' } };
  }

  if (result.status === 'FAILED') {
    return { httpStatus: 502, body: { error: result.message ?? 'The ISF could not be sent to CBP. Nothing was transmitted; you can try again.', detail: result.lastError } };
  }

  await afterSend(result.id, () => prisma.filingStatusHistory.create({
    data: {
      filingId: filing.id,
      status: started.status,
      message: `ISF ${opts.action.toLowerCase()} transmitted to CBP under filer ${filerCode}` +
        (result.status === 'UNKNOWN' ? ' (outcome unknown; awaiting CBP)' : ''),
      changedById: opts.userId,
    },
  }));
  if (opts.action === 'ADD') {
    await afterSend(result.id, () => notifyFilingSubmitted(opts.orgId, opts.userId, filing.id, filing.houseBol || filing.masterBol || ''));
  }
  return {
    httpStatus: 202,
    body: { transmissionId: result.id, outcome: result.status, filerCode, status: started.status, pendingAction: started.pendingAction },
  };
}
