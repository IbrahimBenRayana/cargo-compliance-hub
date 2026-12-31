/**
 * ABI Entry write services — extracted from routes/abiDocuments.ts so both the
 * JWT app routes and the public API share one code path. Behavior is identical
 * to the original handlers; req/res-free (callers map the {httpStatus, body}
 * outcome to their response).
 *
 * Covers CREATE (createAbiDocumentForOrg) and SEND (sendAbiDocumentToCBP).
 * The send path's polling subsystem lives in ./abiPolling.ts.
 */
import { sameImporter } from './clients/clients.js';
import type { Acknowledged } from './clients/readiness.js';
import { stampIorAttestation } from './abi/iorAttestation.js';
import { dataIncomplete } from './cbp/entryIncomplete.js';
import { transmitEntryNative } from './cbp/nativeEntry.js';
import { checkEntryFiler, loadOrgCbpConfig } from './cbp/filerIdentity.js';
import { Prisma } from '@prisma/client';
import type { z } from 'zod';
import { prisma } from '../config/database.js';
import { legacyRefusal, NOTHING_TO_ASK, type SendAs } from './approvals/gate.js';
import { abiGateway } from './abi/gateway.js';
import {
  prefillFromFiling,
  prefillFromManifestQuery,
  extractDenormFromPayload,
  extractCCErrorMessage,
  mapABIDocumentToCC,
  hasNativeOnlyData,
  buildSendPayload,
  canonicaliseEntryNumber,
} from './abiDocumentMapper.js';
import { sanitizeErrorMessage } from './errorTranslator.js';
import { createABIDocumentSchema, abiDocumentBodySchema, entryDataIssues } from '../schemas/abiDocument.js';
import { writeAuditLog } from './auditLog.js';
import { changesBetween } from './history/changes.js';
import { record, type HistoryActor, type Person } from './history/record.js';
import { notify } from './notifications.js';
import { CHANGED_WHILE_SENDING, isStale, STALE_SEND } from './editRecord.js';
import { answered, keepReason, leftUnknown, onItsWay, tellResultUnknown, UNKNOWN_RESULT } from './customsCityClaim.js';
import { earlierSendRefusal, earlierSendUnknown, entryBills, othersOnBill, sameBillRefusal, typedReason } from './cbp/sameBill.js';
import { heldByRelease, releaseFirst } from './cbp/releaseHold.js';
import { entryAccountRefusal } from './entryAccount.js';
import { captureNativeShadow } from './abiShadow.js';
import { pollABIDocumentStatus } from './abiPolling.js';
import { emitWebhook } from './webhooks.js';
import logger from '../config/logger.js';

export interface AbiWriteOutcome {
  httpStatus: number;
  body: unknown;
}

type CreateAbiInput = z.infer<typeof createABIDocumentSchema>;

// ─── Create a DRAFT ABI Entry document ─────────────────────
export async function createAbiDocumentForOrg(params: {
  data: CreateAbiInput & { clientId?: string | null };
  by: Person;
  /** The signed-in user, when a person may confirm a U.S. IOR. Absent for the public API. */
  attestedBy?: { id: string; email: string };
}): Promise<AbiWriteOutcome> {
  const { data, by: { orgId, userId } } = params;
  const { payload: providedPayload, manifestQueryId, filingId } = data;

  // "File entry" opened again: go on with the draft it made. Only from the app, and only
  // when nothing was typed yet; an API client may file several entries for one ISF.
  const source = filingId ? { filingId } : manifestQueryId ? { manifestQueryId } : null;
  if (source && params.attestedBy && Object.keys(providedPayload ?? {}).every((k) => k === 'entryType')) {
    const open = await prisma.abiDocument.findFirst({ where: { orgId, status: 'DRAFT', ...source }, orderBy: { createdAt: 'desc' } });
    if (open) return { httpStatus: 200, body: { data: open } };
  }

  let initialPayload: any = providedPayload ?? {};
  let { clientId } = data;

  // Optional pre-fill from a linked ISF filing (same org). Runs first so a
  // manifest query's CBP-derived shipment fields can override it below.
  if (filingId) {
    const linkedFiling = await prisma.filing.findFirst({ where: { id: filingId, orgId } });
    if (!linkedFiling) {
      return { httpStatus: 404, body: { error: 'Linked ISF filing not found' } };
    }
    // Not for another importer than the ISF's, and not when the caller said that there is none.
    const importer = providedPayload?.ior?.number;
    if (clientId === undefined && (!importer || sameImporter(importer, linkedFiling.importerNumber))) clientId = linkedFiling.clientId;
    const filingPrefill = prefillFromFiling(linkedFiling);
    initialPayload = { ...filingPrefill, ...initialPayload };
    if (filingPrefill.manifest && !providedPayload?.manifest) {
      initialPayload.manifest = filingPrefill.manifest;
    }
  }

  // Optional pre-fill from a completed manifest query (same org).
  if (manifestQueryId) {
    const mq = await prisma.manifestQuery.findFirst({ where: { id: manifestQueryId, orgId } });
    if (!mq) {
      return { httpStatus: 404, body: { error: 'Manifest query not found' } };
    }
    if (mq.response) {
      const prefill = prefillFromManifestQuery({ response: mq.response });
      initialPayload = { ...prefill, ...initialPayload };
      if (prefill.manifest && !providedPayload?.manifest) {
        initialPayload.manifest = prefill.manifest;
      }
    }
  }

  // An API key is not a person: its attestation box is dropped, not stamped.
  if (params.attestedBy) initialPayload = stampIorAttestation(null, initialPayload, params.attestedBy);
  else if (initialPayload.ior) initialPayload = { ...initialPayload, ior: { ...initialPayload.ior, usIorAttested: undefined } };

  const denorm = extractDenormFromPayload(initialPayload);

  try {
    const doc = await prisma.$transaction(async (tx) => {
      const made = await tx.abiDocument.create({
        data: {
          orgId,
          userId,
          status: 'DRAFT',
          payload: initialPayload,
          filingId: filingId ?? null,
          manifestQueryId: manifestQueryId ?? null,
          clientId,
          ...denorm,
        },
      });
      await record(tx, params.by, { action: 'abi_document.created', entityType: 'abi_document', entityId: made.id, details: { ...(filingId && { filingId }), ...(manifestQueryId && { manifestQueryId }) } });
      return made;
    });
    return { httpStatus: 201, body: { data: doc } };
  } catch (err: any) {
    logger.error({ err }, 'Failed to create ABI document');
    return { httpStatus: 500, body: { error: sanitizeErrorMessage(err.message || 'Failed to create ABI document') } };
  }
}

type AuditMeta = Record<string, unknown>;

type EntryEditState = { status: string; lastTransmissionId: string | null; pendingAction: string | null; cbpState: string };

/** A native entry CBP rejected, with nothing pending: correct it and resend. */
export function isNativeResendable(doc: EntryEditState): boolean {
  return doc.status === 'REJECTED' && doc.lastTransmissionId !== null && doc.pendingAction === null && doc.cbpState !== 'ON_FILE';
}

/**
 * Whether the entry's data may be edited: any draft; a native entry CBP
 * rejected (to resend it); or a native entry CBP holds, to send a
 * replacement. Never while CBP's answer is pending or once it is cancelled.
 */
export function isEntryEditable(doc: EntryEditState): boolean {
  // CBP can cancel an entry while its summary still reads as on file.
  if (doc.pendingAction || doc.status === 'CANCELLED') return false;
  if (doc.status === 'DRAFT') return true;
  if (doc.lastTransmissionId === null) return false;
  return isNativeResendable(doc) || doc.cbpState === 'ON_FILE';
}

/** Why an entry cannot be edited, for the person who tried. */
export function notEditableReason(doc: EntryEditState): string {
  if (doc.pendingAction) return 'This entry is waiting for CBP; edit it once CBP has answered.';
  if (doc.status === 'CANCELLED') {
    return doc.cbpState === 'DELETED'
      ? 'This entry was deleted at CBP, so it cannot be changed.'
      : 'CBP cancelled this entry, so it cannot be changed. File a new entry if the goods still need one.';
  }
  return `Cannot edit document in status ${doc.status}`;
}

/**
 * Put the edits from a rejected replace back on the entry as unsent changes,
 * to fix and send again. They replace any edits made since the rejection.
 */
export async function reopenRejectedReplace(opts: { docId: string; by: HistoryActor }): Promise<{ httpStatus: number; body: Record<string, unknown> }> {
  const doc = await prisma.abiDocument.findFirst({ where: { id: opts.docId, orgId: opts.by.orgId } });
  if (!doc) return { httpStatus: 404, body: { error: 'ABI document not found' } };

  const nothingToReopen = { httpStatus: 409, body: { error: 'There are no rejected changes to reopen on this entry.', code: 'NO_REJECTED_CHANGES' } };
  if (!doc.rejectedPayload || doc.status === 'CANCELLED' || doc.pendingAction || doc.cbpState !== 'ON_FILE') return nothingToReopen;

  const reopened = await prisma.$transaction(async (tx) => {
    const { count } = await tx.abiDocument.updateMany({
      where: { id: doc.id, orgId: opts.by.orgId, pendingAction: null, cbpState: 'ON_FILE' },
      data: { payload: doc.rejectedPayload as Prisma.InputJsonValue, ...extractDenormFromPayload(doc.rejectedPayload), rejectedPayload: Prisma.DbNull },
    });
    if (count > 0) await record(tx, opts.by, { action: 'abi_document.changes_reopened', entityType: 'abi_document', entityId: doc.id, changes: changesBetween(doc.payload, doc.rejectedPayload) });
    return count > 0;
  });
  return reopened ? { httpStatus: 200, body: { message: 'Rejected changes reopened' } } : nothingToReopen;
}

// ─── Send (transmit) an ABI Entry to CBP ───────────────────
// Two-step CC flow (create document → send), with atomic DRAFT→SENDING claim,
// duplicate cleanup-and-retry, billing on success, fire-and-forget polling, and
// rollback-to-DRAFT on failure. Extracted verbatim from routes/abiDocuments.ts.
export async function sendAbiDocumentToCBP(params: {
  docId: string;
  orgId: string;
  userId: string;
  requestMeta?: AuditMeta;
  /** The API key that asked for it, when it was not a person in the app. */
  apiKeyId?: string;
  /** Send despite CTPAT warnings (native only; spec §4 R4/R5). */
  acknowledgeWarnings?: Acknowledged;
  /** Sent from the app: a U.S. IOR needs a named user's confirmation (R6). */
  requireUsAttestation?: boolean;
  /** Why a second entry for a bill is right (services/cbp/sameBill.ts). */
  duplicateReason?: unknown;
  /** The request: which version the screen showed (editRecord.ts). */
  opened?: unknown;
  /** How it is sent, for the broker's approvals (services/approvals/gate.ts). */
  sendAs?: SendAs;
}): Promise<AbiWriteOutcome> {
  const { docId, orgId, userId, requestMeta = {} } = params;

  const doc = await prisma.abiDocument.findFirst({ where: { id: docId, orgId } });
  if (!doc) {
    return { httpStatus: 404, body: { error: 'ABI document not found' } };
  }
  if (isStale(params.opened, doc)) return { httpStatus: 409, body: STALE_SEND };

  // A native entry CBP rejected is corrected and sent again under the same
  // entry number (audit FNA-12).
  const nativeResend = isNativeResendable(doc);
  // Idempotency — already transmitted / in-flight → return current state.
  if (!nativeResend && (doc.status === 'SENDING' || doc.status === 'SENT' || doc.status === 'ACCEPTED' || doc.status === 'REJECTED')) {
    if (params.sendAs?.ask) return NOTHING_TO_ASK;
    return { httpStatus: 200, body: { data: doc, note: `Already in status ${doc.status}` } };
  }
  if (doc.status !== 'DRAFT' && !nativeResend) {
    return { httpStatus: 400, body: { error: `Cannot send document in status ${doc.status}` } };
  }

  // CBP suspended de minimis (Section 321 / Type 86) on 2025-08-29 under
  // EO 14324 and made it indefinite by interim final rule on 2026-06-24;
  // ACE rejects every Type 86. Low-value shipments need a formal (01) or
  // informal (11) entry.
  if (doc.entryType === '86') {
    return {
      httpStatus: 422,
      body: {
        error: 'CBP no longer accepts Type 86 (de minimis) entries. File this shipment as a formal (01) or informal (11) entry.',
        code: 'entry_type_suspended',
      },
    };
  }

  // Filer identity (audit BNA-01): the entry number must carry this org's
  // own filer code (from its CBP setup, never S7P or another org's code),
  // a valid check digit, and an approved service-center queue.
  const filerCheck = checkEntryFiler(await loadOrgCbpConfig(orgId), String((doc.payload as { entryNumber?: unknown } | null)?.entryNumber ?? ''));
  if (!filerCheck.ok) {
    return { httpStatus: 422, body: { error: filerCheck.message, code: filerCheck.code } };
  }

  // Full payload validation (deep) before we touch CC.
  const bodyResult = abiDocumentBodySchema.safeParse(doc.payload);
  if (!bodyResult.success) {
    return dataIncomplete(entryDataIssues(doc.payload));
  }

  // Billing gate — a card must be on file before we transmit, since the entry
  // is charged the moment CBP accepts it.
  const unpaid = await entryAccountRefusal(orgId);
  if (unpaid) return unpaid;

  const denorm = extractDenormFromPayload(doc.payload);
  if (!denorm.mbolNumber) {
    return { httpStatus: 400, body: { error: 'ABI document payload is missing manifest MBOL number' } };
  }
  if (!denorm.entryNumber) {
    return { httpStatus: 400, body: { error: 'ABI document payload is missing filer-assigned entry number' } };
  }

  // Native gateway (the default): our own certified engine. CustomsCity
  // remains only as a per-org fallback (OrgCbpConfig.gateway = 'CC').
  if (((await loadOrgCbpConfig(orgId))?.gateway ?? 'NATIVE') === 'NATIVE') {
    // Keep the list columns (entry number, MBOL, ports) in step with the payload.
    // What was checked above is this version; after an edit it is checked again.
    const { count } = await prisma.abiDocument.updateMany({ where: { id: doc.id, version: doc.version }, data: denorm });
    if (count === 0) return { httpStatus: 409, body: CHANGED_WHILE_SENDING };
    const native = await transmitEntryNative({ docId: doc.id, orgId, userId, action: 'ADD', acknowledgeWarnings: params.acknowledgeWarnings, requireUsAttestation: params.requireUsAttestation, apiKeyId: params.apiKeyId, duplicateReason: params.duplicateReason, checkedVersion: doc.version, sendAs: params.sendAs });
    if (native.httpStatus >= 300) return { httpStatus: native.httpStatus, body: native.body };
    emitWebhook(orgId, 'entry.sent', { abiDocumentId: doc.id, entryNumber: doc.entryNumber, entryType: doc.entryType, mbolNumber: doc.mbolNumber });
    // CBP has it: failing to read our copy back must not look like a failed send.
    const updated = await prisma.abiDocument.findUnique({ where: { id: doc.id } }).catch(() => ({ ...doc, status: 'SENT' }));
    return { httpStatus: 200, body: { data: updated, native: native.body } };
  }

  if (params.sendAs?.ask) return NOTHING_TO_ASK;

  // CustomsCity has no fields for ch.99 numbers, trade program claims or
  // AD/CVD cases, so they would silently not reach CBP (audit MHT-06).
  if (hasNativeOnlyData(bodyResult.data)) {
    return {
      httpStatus: 422,
      body: { error: 'The legacy filing route cannot carry Chapter 99, trade program or AD/CVD claims, a second quantity, freight charges, a foreign currency, a two-letter unit code or agency (PGA) data. Transmit this entry through the native engine.', code: 'NATIVE_ONLY_DATA' },
    };
  }

  // Atomic DRAFT→SENDING (single UPDATE with a status predicate — exactly one
  // concurrent caller wins; the loser short-circuits with the current status).
  const reason = typedReason(params.duplicateReason);
  const bills = entryBills(doc.payload);
  let log = { id: '' };
  let held: string | null = null;
  const { others, again, count, unapproved } = await prisma.$transaction(async (tx) => {
    const unapproved = await legacyRefusal(tx, orgId, 'abi_document');
    if (unapproved) return { others: [], again: false, count: 0, unapproved };
    const others = await othersOnBill(tx, 'abi_document', doc, bills);
    const again = await earlierSendUnknown(tx, 'abi_document', doc.id);
    if ((others.length > 0 || again) && !reason) return { others, again, count: 0 };
    // A release claims while it holds this row, so none can be on its way unseen.
    await tx.$queryRaw`SELECT id FROM abi_documents WHERE id = ${doc.id}::uuid FOR UPDATE`;
    held = await heldByRelease(doc.id, tx);
    if (held) return { others, again, count: 0 };
    const { count } = await tx.abiDocument.updateMany({
      where: { id: doc.id, status: 'DRAFT', version: doc.version },
      data: { status: 'SENDING', sentAt: new Date(), lastError: null, ...denorm },
    });
    if (count > 0) log = await tx.submissionLog.create({ data: { orgId, userId, correlationId: doc.id, method: 'POST', url: '/api/abi/documents', ...onItsWay(bills, null) } });
    if (count > 0 && (others.length > 0 || again)) await keepReason(tx, 'abi_document', doc, userId, reason!, others, again);
    return { others, again, count };
  });
  if (unapproved) return unapproved;
  if (again && !reason) return earlierSendRefusal('entry', others);
  if (others.length > 0 && !reason) return sameBillRefusal('entry', others);
  if (held) return releaseFirst(held);
  if (count === 0) {
    const current = await prisma.abiDocument.findUnique({ where: { id: doc.id } });
    if (current && current.version !== doc.version) return { httpStatus: 409, body: CHANGED_WHILE_SENDING };
    return {
      httpStatus: 200,
      body: { data: current, note: `Another request already transitioned the document (now ${current?.status}).` },
    };
  }
  const sendingDoc = await prisma.abiDocument.findUniqueOrThrow({ where: { id: doc.id } });

  let outgoing: unknown = null;
  let refusal: { status: number; data: unknown; latencyMs: number } | null = null;
  /** From here on CBP may have it. */
  let passedOn = false;
  try {
    // Step 1 — POST /api/abi/documents
    const createPayload = mapABIDocumentToCC(sendingDoc);
    outgoing = createPayload;
    let createResult = await abiGateway.createABIDocument(createPayload);

    // Auto-recover from CC "already exists" (500): delete the stale entry by
    // entry number, then retry create. Idempotent transmit semantics.
    const isDuplicate =
      createResult.status === 500 && /already exist/i.test(String(createResult.data?.message ?? ''));

    if (isDuplicate && sendingDoc.entryNumber) {
      logger.info(
        { docId: sendingDoc.id, entryNumber: sendingDoc.entryNumber },
        'CC reports duplicate on create — attempting cleanup-then-retry',
      );
      const canonicalEntry = canonicaliseEntryNumber(sendingDoc.entryNumber);
      const deleteResult = await abiGateway
        .deleteABIDocument({ entryNumber: canonicalEntry })
        .catch((err: any) => ({ status: 0, data: { error: err?.message ?? 'delete failed' }, latencyMs: 0 }));

      await prisma.submissionLog.create({
        data: {
          orgId, userId, correlationId: sendingDoc.id,
          method: 'DELETE', url: '/api/abi/documents',
          requestPayload: { 'entry-number': canonicalEntry } as any,
          responseStatus: deleteResult.status,
          responseBody: deleteResult.data as any,
          latencyMs: deleteResult.latencyMs ?? 0,
        },
      });

      if (deleteResult.status >= 200 && deleteResult.status < 300) {
        createResult = await abiGateway.createABIDocument(createPayload);
        await prisma.submissionLog.create({
          data: {
            orgId, userId, correlationId: sendingDoc.id,
            method: 'POST', url: '/api/abi/documents (retry after duplicate cleanup)',
            requestPayload: createPayload as any,
            responseStatus: createResult.status,
            responseBody: createResult.data as any,
            latencyMs: createResult.latencyMs,
          },
        });
      }
    }

    // CC returns 2xx only when the document was actually accepted.
    if (createResult.status < 200 || createResult.status >= 300) {
      refusal = createResult;
      throw new Error(extractCCErrorMessage(createResult.data, createResult.status, 'create'));
    }

    const ccDocumentId: string | null = createResult.data?._id ?? createResult.data?.documentId ?? null;

    // Step 2 — POST /api/abi/send
    const sendPayload = buildSendPayload({ ...sendingDoc, ...(ccDocumentId && { ccDocumentId }) }, 'add');
    log = await prisma.$transaction(async (tx) => {
      await answered(tx, log.id, createPayload, createResult);
      if (ccDocumentId) await tx.abiDocument.update({ where: { id: sendingDoc.id }, data: { ccDocumentId } });
      return tx.submissionLog.create({ data: { orgId, userId, correlationId: sendingDoc.id, method: 'POST', url: '/api/abi/send', ...onItsWay(bills, sendPayload) } });
    });
    outgoing = sendPayload;
    passedOn = true;
    const sendResult = await abiGateway.sendABIDocument(sendPayload);

    if (sendResult.status < 200 || sendResult.status >= 300) {
      refusal = sendResult;
      throw new Error(extractCCErrorMessage(sendResult.data, sendResult.status, 'send'));
    }

    const sentDoc = await prisma.$transaction(async (tx) => {
      await answered(tx, log.id, sendPayload, sendResult);
      return tx.abiDocument.update({ where: { id: sendingDoc.id }, data: { status: 'SENT' } });
    });

    // Phase-5 parallel-run evidence: generate the native CATAIR equivalent
    // of what was just filed through CC. Fire-and-forget — a shadow failure
    // is recorded on the document, never surfaced to this flow.
    captureNativeShadow(sentDoc.id).catch(() => { /* recorded internally */ });

    writeAuditLog({
      orgId, userId,
      action: 'abi_document.sent', entityType: 'abi_document', entityId: sentDoc.id,
      newValue: { entryNumber: sentDoc.entryNumber, mbolNumber: sentDoc.mbolNumber, ccDocumentId: sentDoc.ccDocumentId },
      ...requestMeta,
    });

    notify({
      kind: 'entry_submitted',
      audience: { orgId, userIds: [userId] },
      title: 'Entry Transmitted',
      message: `Entry ${sentDoc.entryNumber || sentDoc.mbolNumber || sentDoc.id.slice(0, 8)} sent to CBP. Awaiting acceptance.`,
      linkUrl: `/abi-documents/${sentDoc.id}`,
      metadata: { entryNumber: sentDoc.entryNumber, entryType: sentDoc.entryType, mbolNumber: sentDoc.mbolNumber },
      abiDocumentId: sentDoc.id,
    }).catch(() => {});

    emitWebhook(orgId, 'entry.sent', {
      abiDocumentId: sentDoc.id,
      entryNumber: sentDoc.entryNumber,
      entryType: sentDoc.entryType,
      mbolNumber: sentDoc.mbolNumber,
    });

    // NOTE: billing is NOT done on send. The shipment is charged only when CBP
    // ACCEPTS the entry (see the acceptance handler in services/abiPolling.ts),
    // so a rejected entry is never charged. A linked ISF+Entry bills once
    // because both anchor on the same filingId.

    // Fire-and-forget polling.
    pollABIDocumentStatus(
      sentDoc.id,
      sentDoc.orgId,
      sentDoc.entryType as '01' | '11' | '86',
      sentDoc.entryNumber,
      sentDoc.mbolNumber,
    ).catch((err) => {
      logger.error({ err, docId: sentDoc.id }, 'Background ABI poll failed');
    });

    return { httpStatus: 200, body: { data: sentDoc } };
  } catch (err: any) {
    logger.error({ err, docId: sendingDoc.id }, 'Failed to transmit ABI document');
    const translated = sanitizeErrorMessage(err?.message || 'Failed to transmit ABI document');
    // A clear no is a no. Anything else stays on record with its bills: the draft can be changed to another one.
    const no = refusal && refusal.status >= 400 && refusal.status < 500 && refusal.status !== 408 ? refusal : null;
    if (no) await answered(prisma, log.id, outgoing, no).catch(() => undefined);
    else await leftUnknown(log.id, translated);
    const unknown = passedOn && !no;
    // Rollback to DRAFT so the user can retry.
    await prisma.abiDocument.update({
      where: { id: sendingDoc.id },
      data: { status: 'DRAFT', lastError: unknown ? UNKNOWN_RESULT : translated },
    });
    if (unknown) void tellResultUnknown('entry', sendingDoc, sendingDoc.entryNumber ?? sendingDoc.id);
    return { httpStatus: 502, body: unknown ? { error: UNKNOWN_RESULT, message: translated } : { error: translated } };
  }
}
