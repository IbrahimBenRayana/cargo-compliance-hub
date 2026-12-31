/**
 * Filing write services — the create + submit logic for ISF filings, extracted
 * from routes/filings.ts so BOTH the JWT app routes and the public API
 * (routes/publicApi.ts) drive the exact same code path. Behavior is identical
 * to the original route handlers; these functions are just req/res-free
 * (callers pass userId + audit meta, and submit returns a {httpStatus, body}
 * outcome the caller maps to its response).
 */
import type { Acknowledged } from './clients/readiness.js';
import { answered, certain, claimIsf, leftUnknown, onItsWay, releaseIsf, tellResultUnknown, UNKNOWN_RESULT } from './customsCityClaim.js';
import { isStale, STALE_SEND } from './editRecord.js';
import { isfBills } from './cbp/sameBill.js';
import { loadOrgCbpConfig } from './cbp/filerIdentity.js';
import { transmitIsfNative } from './cbp/nativeIsf.js';
import { isfFilingDeadline } from './isfDeadline.js';
import type { Filing } from '@prisma/client';
import { prisma } from '../config/database.js';
import { NOTHING_TO_ASK, type SendAs } from './approvals/gate.js';
import { abiGateway } from './abi/gateway.js';
import { mapFilingToCCPayload } from './customscity.js';
import { validateFiling, isValidTransition, getAllowedTransitions } from './validation.js';
import { recordScoreSnapshot, triggerForStatus } from './compliance/scoreSnapshot.js';
import { translateValidationErrors } from './errorTranslator.js';
import { writeAuditLog } from './auditLog.js';
import { record, type Person } from './history/record.js';
import { notifyFilingSubmitted, notifyFilingRejected } from './notifications.js';
import { getOrgEntitlements } from './entitlements.js';
import { CAPABILITIES } from '../config/plans.js';
import type { CreateFilingInput } from '../schemas/filing.js';

type AuditMeta = Record<string, unknown>;

/** Outcome of a submit attempt — the caller does `res.status(httpStatus).json(body)`. */
export interface SubmitOutcome {
  httpStatus: number;
  body: unknown;
}

// ─── Create a draft filing ─────────────────────────────────
export async function createFilingForOrg(params: {
  data: CreateFilingInput & { clientId?: string | null };
  by: Person;
}): Promise<Filing> {
  const { data, by: { orgId, userId } } = params;

  // ISF deadline: 24h before lading, estimated from departure (services/isfDeadline).
  const filingDeadline = isfFilingDeadline(data.estimatedDeparture, data.estimatedLading);

  const filing = await prisma.$transaction(async (tx) => {
    const made = await tx.filing.create({
      data: {
        orgId,
        createdById: userId,
        filingType: data.filingType,
        status: 'draft',
        clientId: data.clientId,
        importerName: data.importerName,
        importerNumber: data.importerNumber,
        consigneeName: data.consigneeName,
        consigneeNumber: data.consigneeNumber,
        consigneeAddress: data.consigneeAddress ?? undefined,
        manufacturer: data.manufacturer ?? undefined,
        seller: data.seller ?? undefined,
        buyer: data.buyer ?? undefined,
        shipToParty: data.shipToParty ?? undefined,
        containerStuffingLocation: data.containerStuffingLocation ?? undefined,
        consolidator: data.consolidator ?? undefined,
        masterBol: data.masterBol,
        houseBol: data.houseBol,
        scacCode: data.scacCode,
        vesselName: data.vesselName,
        voyageNumber: data.voyageNumber,
        foreignPortOfUnlading: data.foreignPortOfUnlading,
        placeOfDelivery: data.placeOfDelivery,
        estimatedDeparture: data.estimatedDeparture ? new Date(data.estimatedDeparture) : undefined,
        estimatedArrival: data.estimatedArrival ? new Date(data.estimatedArrival) : undefined,
        estimatedLading: data.estimatedLading ? new Date(data.estimatedLading) : undefined,
        filingDeadline: filingDeadline ?? undefined,
        bondType: data.bondType,
        bondSuretyCode: data.bondSuretyCode,
        bondReferenceNumber: data.bondReferenceNumber,
        houseBillScac: data.houseBillScac || undefined,
        isfFilerMode: data.isfFilerMode ?? undefined,
        isf5Data: data.isf5Data ?? undefined,
        commodities: data.commodities,
        containers: data.containers,
        statusHistory: {
          create: { status: 'draft', message: 'Filing created', changedById: userId },
        },
      },
    });
    await record(tx, params.by, { action: 'filing.created', entityType: 'filing', entityId: made.id, details: { filingType: data.filingType, ...(data.masterBol && { masterBol: data.masterBol }) } });
    return made;
  });

  await recordScoreSnapshot(filing.id, 'created');
  return filing;
}

// ─── Submit a filing to CBP ────────────────────────────────
export async function submitFilingToCBP(params: {
  filingId: string;
  orgId: string;
  userId: string;
  requestMeta?: AuditMeta;
  /** The API key that asked for it, when it was not a person in the app. */
  apiKeyId?: string;
  /** Why a second ISF for a bill is right (services/cbp/sameBill.ts). */
  duplicateReason?: unknown;
  /** Send despite what the client's file says (native only; services/clients/readiness.ts). */
  acknowledgeWarnings?: Acknowledged;
  /** The request: which version the screen showed (editRecord.ts). */
  opened?: unknown;
  /** How it is sent, for the broker's approvals (services/approvals/gate.ts). */
  sendAs?: SendAs;
}): Promise<SubmitOutcome> {
  const { filingId, orgId, userId, requestMeta = {} } = params;

  const filing = await prisma.filing.findFirst({ where: { id: filingId, orgId } });
  if (!filing) {
    return { httpStatus: 404, body: { error: 'Filing not found' } };
  }
  if (isStale(params.opened, filing)) return { httpStatus: 409, body: STALE_SEND };

  // State machine check
  if (!isValidTransition(filing.status, 'submitted')) {
    return {
      httpStatus: 400,
      body: {
        error: `Filing cannot be submitted from "${filing.status}" status`,
        allowedTransitions: getAllowedTransitions(filing.status),
      },
    };
  }

  // Run validation before submitting
  const validation = validateFiling(filing);
  if (!validation.valid) {
    return {
      httpStatus: 400,
      body: { error: 'Filing has validation errors', validationErrors: validation.errors, score: validation.score },
    };
  }

  // A late ISF still goes: the answer to the caller says so beside the result.
  const late = validation.errors.filter((e) => e.code === 'DEADLINE_PASSED');
  const lateWarning = late.length > 0 ? { warnings: late } : {};

  // Billing gate — ISF filing is in every tier. A card must be on file before
  // we transmit, since the shipment is charged the moment CBP accepts it.
  const ent = await getOrgEntitlements(orgId);
  if (!ent.canFile || !ent.capabilities.includes(CAPABILITIES.ISF_FILING)) {
    return {
      httpStatus: 402,
      body: ent.billingHold
        ? { error: 'Your account is on hold for an overdue invoice. Contact us to keep filing.', code: 'billing_hold' }
        : ent.delinquent
        ? { error: 'A previous charge failed — update your card to keep filing.', code: 'payment_required', upgradeUrl: '/settings?tab=billing' }
        : !ent.hasActiveTier
          ? { error: 'Choose a plan to submit filings.', code: 'subscription_required', upgradeUrl: '/settings?tab=billing' }
          : { error: 'Add a payment method to submit filings.', code: 'card_required', upgradeUrl: '/settings?tab=billing' },
    };
  }

  // Native gateway (the default): our own certified engine. CustomsCity
  // remains only as a per-org fallback (OrgCbpConfig.gateway = 'CC').
  const cbpConfig = await loadOrgCbpConfig(orgId);
  if ((cbpConfig?.gateway ?? 'NATIVE') === 'NATIVE') {
    const native = await transmitIsfNative({ filingId: filing.id, orgId, userId, action: 'ADD', sentDespite: late, apiKeyId: params.apiKeyId, duplicateReason: params.duplicateReason, acknowledgeWarnings: params.acknowledgeWarnings, checkedVersion: filing.version, sendAs: params.sendAs });
    if (native.httpStatus >= 300) return native;
    // CBP has it: failing to read our copy back must not look like a failed send.
    const updated = await prisma.filing.findUnique({ where: { id: filing.id } }).catch(() => ({ ...filing, status: 'submitted' }));
    writeAuditLog({
      orgId, userId, action: 'filing.submitted', entityType: 'filing', entityId: filing.id,
      newValue: { gateway: 'NATIVE', ...native.body, ...(late.length > 0 && { late: true }) },
      ...requestMeta,
    });
    return { httpStatus: 200, body: { filing: updated, native: native.body, ...lateWarning } };
  }

  if (params.sendAs?.ask) return NOTHING_TO_ASK;

  // Taken and logged before anything leaves (customsCityClaim.ts).
  if (filing.status === 'amended') return { httpStatus: 409, body: { error: 'CBP already has this ISF. Amend it instead of sending it again.', code: 'ISF_ACTION_NOT_ALLOWED' } };
  const ccPayload = mapFilingToCCPayload(filing);
  const bills = isfBills(filing);
  let log = { id: '' };
  const refused = await claimIsf(filing, { userId, bills, duplicateReason: params.duplicateReason, asNew: true }, async (tx) => {
    log = await tx.submissionLog.create({ data: { orgId, filingId: filing.id, userId, method: 'POST', url: '/api/documents', ...onItsWay(bills, ccPayload) } });
  });
  if (refused) return refused;
  try {
    const createResult = certain(await abiGateway.createDocument(ccPayload));

    // CC validation failures (201 + array of validation messages)
    if (!createResult.persisted) {
      await answered(prisma, log.id, ccPayload, createResult);
      const rawErrorObjects = createResult.validationErrors?.filter((e: any) => e.field) || [];
      const rawErrors = rawErrorObjects.map((e: any) => `${e.field}: ${e.message}`);
      const errorSummary = rawErrors.join('; ') || 'Filing validation failed';
      const translatedErrors = translateValidationErrors(rawErrorObjects);
      const rejectionData = JSON.stringify({ summary: errorSummary, errors: translatedErrors });

      await prisma.filing.update({
        where: { id: filing.id },
        data: { status: 'rejected', rejectedAt: new Date(), rejectionReason: rejectionData },
      });
      await prisma.filingStatusHistory.create({
        data: {
          filingId: filing.id, status: 'rejected',
          message: `CBP filing validation failed (${createResult.validationErrors?.length ?? 0} issues)`,
          ccResponse: (createResult.validationErrors ?? createResult.data) as any,
          changedById: userId,
        },
      });
      await recordScoreSnapshot(filing.id, 'rejected');
      // Rejected before transmission to CBP — not billable (no charge created).

      return {
        httpStatus: 422,
        body: {
          error: 'Filing was rejected due to validation errors. Please review and correct the issues below.',
          validationErrors: translatedErrors,
          rawErrors: createResult.validationErrors,
          filing: await prisma.filing.findUnique({ where: { id: filing.id } }),
        },
      };
    }

    if (createResult.status >= 400) {
      await answered(prisma, log.id, ccPayload, createResult);
      await prisma.filing.update({
        where: { id: filing.id },
        data: { status: 'rejected', rejectedAt: new Date(), rejectionReason: JSON.stringify(createResult.data) },
      });
      await prisma.filingStatusHistory.create({
        data: {
          filingId: filing.id, status: 'rejected',
          message: `CBP filing system error: ${createResult.status}`,
          ccResponse: createResult.data as any,
          changedById: userId,
        },
      });
      await recordScoreSnapshot(filing.id, 'rejected');
      // CC returned a hard error before our filing made it to CBP — not billable.

      return {
        httpStatus: 400,
        body: {
          error: 'The filing was rejected by the CBP filing system. Please review your data and try again.',
          apiResponse: createResult.data,
        },
      };
    }

    const ccFilingId = createResult.processId ?? createResult.data?._id ?? createResult.data?.id;

    // ISF-5 creates with send=true (one-step). ISF-10 needs a separate send.
    const wasSentDuringCreate = createResult.data?.send === 'add' || filing.filingType === 'ISF-5';
    let last: { data: any; status: number; latencyMs: number } = createResult;
    let lastPayload: unknown = ccPayload;
    if (!wasSentDuringCreate) {
      const sendPayload = { type: 'isf', sendAs: 'add', BOLNumber: [filing.houseBol ?? filing.masterBol] };
      log = await prisma.$transaction(async (tx) => {
        await answered(tx, log.id, ccPayload, createResult);
        // Kept before the send: if that breaks off, a cancellation must still reach CustomsCity.
        if (ccFilingId) await tx.filing.update({ where: { id: filing.id }, data: { ccFilingId } });
        return tx.submissionLog.create({ data: { orgId, filingId: filing.id, userId, method: 'POST', url: '/api/send', ...onItsWay(bills, sendPayload) } });
      });
      lastPayload = sendPayload;
      last = certain(await abiGateway.sendDocument(sendPayload));
    }

    const sendOk = wasSentDuringCreate || last.status < 400;
    const newStatus = sendOk ? 'submitted' : 'rejected';
    const updatedFiling = await prisma.$transaction(async (tx) => {
      await answered(tx, log.id, lastPayload, last);
      return tx.filing.update({
        where: { id: filing.id },
        data: {
          status: newStatus,
          ccFilingId: ccFilingId ?? null,
          submittedAt: newStatus === 'submitted' ? new Date() : undefined,
          rejectedAt: newStatus === 'rejected' ? new Date() : null,
          rejectionReason: newStatus === 'rejected' ? JSON.stringify(last.data) : null,
        },
      });
    });

    await prisma.filingStatusHistory.create({
      data: {
        filingId: filing.id, status: newStatus,
        message: newStatus === 'submitted'
          ? 'Filing submitted to CBP'
          : `Submission failed: ${last.status}`,
        ccResponse: last.data as any,
        changedById: userId,
      },
    });
    await recordScoreSnapshot(filing.id, triggerForStatus(newStatus));

    // NOTE: billing is NOT done here. The shipment is charged only when CBP
    // ACCEPTS it (see the acceptance handler in services/backgroundJobs.ts),
    // so a rejected filing is never charged.

    // Audit + notifications (fire-and-forget).
    writeAuditLog({
      orgId, userId,
      action: `filing.${newStatus}`, entityType: 'filing', entityId: filing.id,
      oldValue: { status: filing.status },
      newValue: { status: newStatus, ccFilingId, ...(late.length > 0 && { late: true }) },
      ...requestMeta,
    });
    if (newStatus === 'submitted') {
      notifyFilingSubmitted(orgId, userId, filing.id, filing.masterBol || '');
    } else {
      notifyFilingRejected(orgId, filing.id, filing.masterBol || '', JSON.stringify(last.data));
    }

    return {
      httpStatus: sendOk ? 200 : 422,
      body: { ...(!sendOk && { error: 'The filing system refused this ISF, so it was not sent to CBP.' }), filing: updatedFiling, ccFilingId, sendResponse: last.data, ...lateWarning },
    };
  } catch (err: any) {
    await leftUnknown(log.id, err.message);
    void tellResultUnknown('ISF', filing, `bill ${filing.houseBol || filing.masterBol}`);
    return {
      httpStatus: 502,
      body: { error: UNKNOWN_RESULT, message: err.message },
    };
  } finally {
    await releaseIsf(filing.id).catch(() => undefined); // the reaper does it later
  }
}
