/**
 * A cargo release (SE, the electronic 3461) of its own, sent before the entry
 * summary (docs/specs/release-first.md). It goes out the way an entry does
 * (nativeEntry.ts, nativeTransmit.ts) with a record of its own, so the entry
 * stays a draft that can be completed.
 *
 * A release and a summary of one entry never go at the same moment: both claim
 * while holding the entry's row, and look at the other one there.
 */
import { randomUUID } from 'node:crypto';
import { Prisma, type AbiDocument, type CargoRelease } from '@prisma/client';
import { prisma } from '../../config/database.js';
import { approvedReason, REASON_NEEDED, type SendAs } from '../approvals/gate.js';
import { env } from '../../config/env.js';
import { buildCargoRelease } from '../../abi-engine/cargoRelease/builder.js';
import { buildBatch } from '../../abi-engine/envelope/batch.js';
import { iorDeclarationFrom } from '../../abi-engine/payload/iorDeclaration.js';
import { RecordCodecError } from '../../abi-engine/records/codec.js';
import { entryDataIssues } from '../../schemas/abiDocument.js';
import type { AbiDocumentBody } from '../abi/types.js';
import { usIorUnattested } from '../abi/iorAttestation.js';
import { allSeen, stopped, warningsRefusal, type Acknowledged, type ClientWarning } from '../clients/readiness.js';
import { lookupPgaFlags } from '../compliance/pgaFlags.js';
import { CHANGED_WHILE_SENDING } from '../editRecord.js';
import { convertInvoiceValuesToUsd, CurrencyConversionError, type CurrencyConversion } from './currency.js';
import { ctpatChecks, type CbpSendWarning } from './ctpatRules.js';
import { dataIncomplete, entryIncomplete } from './entryIncomplete.js';
import { SIGMA_FILER_CODE, checkEntryFiler, loadOrgCbpConfig } from './filerIdentity.js';
import { iorDeclarationRequired } from './iorDeclaration.js';
import { aboutTheClient, type EntryTransmitOutcome } from './nativeEntry.js';
import { afterSend, transmitNative } from './nativeTransmit.js';
import { toCargoReleaseInput } from './releaseInput.js';
import { cbpTookRelease, cbpTookSummary, SUMMARY_TAKEN, TAKEN_AFTER_ALL } from './releaseHold.js';
import { canGiveUp, canSendRelease, type ReleaseState } from './releaseLifecycle.js';
import { earlierSendRefusal, earlierSendUnknown, entryBills, othersOnBill, sameBillRefusal, typedReason, type SameBill } from './sameBill.js';
import { requireCbpSender } from './sender.js';
import { cbpTransport, cbpTrafficConfig } from './transport.js';

export const releaseState = (r: CargoRelease | null) => r as ReleaseState | null;

/** What an entry must have for its summary only, so a release can go without it. */
const SUMMARY_ONLY = [
  /^(payment|dates|firms)\b/,
  /^location\.destinationStateUS$/,
  /^manifest\.\d+\.(ports|quantityUOM)\b/,
  /^manifest\.\d+\.invoices\.\d+\.(purchaseOrder|invoiceNumber|exportDate|relatedParties|countryOfExport)$/,
  /^manifest\.\d+\.invoices\.\d+\.items\.\d+\.(sku|quantity1|quantity2|weight|chargesUsd|adCvdCases)\b/,
];

type Refusal = { ok: false } & EntryTransmitOutcome;
const refuse = (httpStatus: number, error: string, code: string): Refusal => ({ ok: false, httpStatus, body: { error, code } });

interface ReleaseWarning { code: 'RELEASE_AGENCY_DATA_MAYBE'; message: string }
type BuiltRelease = {
  ok: true;
  doc: AbiDocument;
  release: CargoRelease | null;
  lines: string[];
  districtPort: string;
  filerCode: string;
  conversions: CurrencyConversion[];
  warnings: Array<CbpSendWarning | ClientWarning | ReleaseWarning>;
};

/** Agencies whose data the lines may need. Hints by tariff chapter, so a person decides. */
function agencyDataMaybe(items: Array<{ htsNumber: string }>): ReleaseWarning[] {
  const lines = items.flatMap((item, i) => {
    const agencies = lookupPgaFlags(item.htsNumber).map((f) => f.agency);
    return agencies.length > 0 ? [`line ${i + 1} (${agencies.join(', ')})`] : [];
  });
  if (lines.length === 0) return [];
  const which = lines.length > 10 ? `${lines.slice(0, 10).join(', ')} and ${lines.length - 10} more` : lines.join(', ');
  return [{
    code: 'RELEASE_AGENCY_DATA_MAYBE',
    message: `Some goods may need data for another agency: ${which}. This release carries none, so CBP refuses it when an agency requires it.`,
  }];
}

/** Everything short of sending, also for the check before it. */
export async function buildNativeRelease(opts: { docId: string; orgId: string; userId: string; requireUsAttestation?: boolean }): Promise<BuiltRelease | Refusal> {
  const doc = await prisma.abiDocument.findFirst({ where: { id: opts.docId, orgId: opts.orgId }, include: { cargoRelease: true } });
  if (!doc) return { ok: false, httpStatus: 404, body: { error: 'Entry not found' } };
  const release = doc.cargoRelease;
  const allowed = canSendRelease(doc, releaseState(release));
  if (!allowed.ok) return refuse(409, allowed.reason, 'RELEASE_NOT_ALLOWED');
  if (release && await cbpTookRelease(release.id)) return refuse(409, TAKEN_AFTER_ALL, 'RELEASE_NOT_ALLOWED');
  if (await cbpTookSummary(doc.id)) return refuse(409, SUMMARY_TAKEN, 'RELEASE_NOT_ALLOWED');

  const body = doc.payload as unknown as AbiDocumentBody;
  const config = await loadOrgCbpConfig(opts.orgId);
  if (config?.gateway === 'CC') return refuse(409, 'A separate release is not available on the legacy filing route.', 'RELEASE_NOT_ALLOWED');
  const filer = checkEntryFiler(config, String(body?.entryNumber ?? ''));
  if (!filer.ok) return refuse(422, filer.message, filer.code);

  // Also what makes it safe to read below: a draft can be saved half-typed.
  const missing = entryDataIssues(body).filter((i) => !SUMMARY_ONLY.some((path) => path.test(i.path.join('.'))));
  if (missing.length > 0) return { ok: false, ...dataIncomplete(missing) };

  const items = body.manifest.flatMap((m) => m.invoices.flatMap((inv) => inv.items));
  const withAgencyData = items.flatMap((item, i) => ((item as { pga?: unknown[] }).pga?.length ? [i + 1] : []));
  if (withAgencyData.length > 0) {
    return refuse(422, `${withAgencyData.length === 1 ? 'Line' : 'Lines'} ${withAgencyData.join(', ')} ${withAgencyData.length === 1 ? 'has' : 'have'} data for another agency, which a separate release cannot carry yet. File this entry together with its summary.`, 'RELEASE_AGENCY_DATA');
  }

  let usdBody: AbiDocumentBody;
  let conversions: CurrencyConversion[];
  try {
    ({ body: usdBody, conversions } = await convertInvoiceValuesToUsd(body));
  } catch (err) {
    if (err instanceof CurrencyConversionError) return refuse(422, err.message, err.code);
    throw err;
  }

  const [user, org] = await Promise.all([
    prisma.user.findUnique({ where: { id: opts.userId }, select: { firstName: true, lastName: true } }),
    prisma.organization.findUnique({ where: { id: opts.orgId }, select: { phone: true, ctpatStatus: true } }),
  ]);
  const requireIorDeclaration = iorDeclarationRequired(cbpTrafficConfig.environment);
  const made = toCargoReleaseInput(usdBody, {
    action: 'add', requireIorDeclaration,
    contact: { name: `${user?.firstName ?? ''} ${user?.lastName ?? ''}`, phone: org?.phone ?? '' },
  });
  const issues = made.ok ? [] : [...made.issues];
  let predicted: CbpSendWarning[] = [];
  if (requireIorDeclaration) {
    if (opts.requireUsAttestation && usIorUnattested(body.ior)) {
      issues.push({ field: 'ior.usIorAttested', message: 'Confirm on the Importer step that this importer meets 19 CFR 110.2.' });
    }
    const ctpat = ctpatChecks({ declaration: iorDeclarationFrom(body.ior), filerCtpat: org?.ctpatStatus ?? 'UNKNOWN', iorCtpat: body.ior.ctpatStatus, now: new Date() });
    issues.push(...ctpat.blocks);
    predicted = ctpat.warnings;
  }
  if (!made.ok || issues.length > 0) return { ok: false, ...entryIncomplete(issues.map((i) => ({ record: 'Release', ...i }))) };

  const districtPort = made.input.plannedPortOfEntry!;
  // Another port than the one our code is set up for can count as remote filing, which needs a certified summary.
  if (filer.filerCode === SIGMA_FILER_CODE && districtPort !== requireCbpSender().siteCode) {
    return refuse(422, `A separate release under filer code ${filer.filerCode} is only possible at port ${requireCbpSender().siteCode}. File this entry together with its summary.`, 'RELEASE_PORT');
  }

  let lines: string[];
  try {
    lines = buildCargoRelease(made.input);
  } catch (err) {
    if (err instanceof RecordCodecError) return { ok: false, ...entryIncomplete(err.issues) };
    throw err;
  }

  const aboutClient = await aboutTheClient(opts, doc, body);
  const stop = stopped(aboutClient);
  if (stop) return { ok: false, ...stop };
  return { ok: true, doc, release, lines, districtPort, filerCode: filer.filerCode, conversions, warnings: [...agencyDataMaybe(items), ...predicted, ...aboutClient] };
}

export async function transmitReleaseNative(opts: {
  docId: string;
  orgId: string;
  userId: string;
  /** The user saw the warnings and chose to send anyway (kept in the audit log). */
  acknowledgeWarnings?: Acknowledged;
  requireUsAttestation?: boolean;
  /** Why a second entry for a bill is right (sameBill.ts). */
  duplicateReason?: unknown;
  /** The version the caller checked: only that one goes. */
  checkedVersion?: number;
  /** How it is sent, for the broker's approvals (services/approvals/gate.ts). */
  sendAs?: SendAs;
}): Promise<EntryTransmitOutcome> {
  if (cbpTrafficConfig.transport === 'mock' && env.NODE_ENV === 'production') {
    return { httpStatus: 503, body: { error: 'This server is not connected to CBP yet.', code: 'CBP_NOT_CONNECTED' } };
  }
  const built = await buildNativeRelease(opts);
  if (!built.ok) return { httpStatus: built.httpStatus, body: built.body };
  if (!allSeen(built.warnings, opts.acknowledgeWarnings)) return { httpStatus: 409, body: warningsRefusal(built.warnings) };
  const { doc, release: seen, lines, districtPort, filerCode, conversions } = built;
  if (opts.checkedVersion !== undefined && opts.checkedVersion !== doc.version) return { httpStatus: 409, body: CHANGED_WHILE_SENDING };

  const sender = requireCbpSender();
  // As for an entry: CBP takes a block only for a port and filer it has set up together.
  const processingPort = filerCode === SIGMA_FILER_CODE ? sender.siteCode : districtPort;
  const entryNumber = String((doc.payload as { entryNumber?: unknown }).entryNumber).replace(/-/g, '').toUpperCase();
  const id = seen?.id ?? randomUUID();
  const typed = typedReason(opts.duplicateReason);
  let reason = typed;
  let others: SameBill[] = [];
  let again = false;
  const details: Record<string, unknown> = {
    abiDocumentId: doc.id, currencyConversions: conversions,
    ...(built.warnings.length > 0 && { sentDespite: built.warnings.map((w) => w.code) }),
  };
  const result = await transmitNative({
    transport: cbpTransport,
    orgId: opts.orgId,
    environment: cbpTrafficConfig.transport === 'mock' ? 'MOCK' : cbpTrafficConfig.environment === 'PROD' ? 'PROD' : 'CERT',
    application: 'SE',
    action: 'A',
    entityType: 'cargo_release',
    entityId: id,
    filerCode,
    entryNumber,
    buildWire: (userDataTag) => buildBatch({ sender, appId: 'SE', blocks: [{ port: processingPort, filerCode, userData: userDataTag, transactionLines: lines }] }),
    claim: {
      take: async (tx, transmissionId) => {
        others = await othersOnBill(tx, 'abi_document', doc, entryBills(doc.payload));
        again = await earlierSendUnknown(tx, 'abi_document', doc.id);
        // Asking again, it is typed again.
        if (!opts.sendAs?.ask) reason ??= await approvedReason(tx, { orgId: opts.orgId, kind: 'abi_document', recordId: doc.id, action: 'RELEASE' }, others, again);
        if ((others.length > 0 || again) && !reason) return false;
        if (others.length > 0 || again) details.sameBill = { reason, others: others.map((o) => o.id), ...(again && { earlierSendUnknown: true }) };
        await tx.$queryRaw`SELECT id FROM abi_documents WHERE id = ${doc.id}::uuid FOR UPDATE`;
        const now = await tx.abiDocument.findUnique({ where: { id: doc.id }, include: { cargoRelease: true } });
        // The entry as it was checked, and the release `prior` was read from.
        if (!now || now.version !== doc.version || now.cargoRelease?.updatedAt.getTime() !== seen?.updatedAt.getTime()) return false;
        if (!canSendRelease(now, releaseState(now.cargoRelease)).ok || (seen && await cbpTookRelease(id, tx)) || await cbpTookSummary(doc.id, tx)) return false;
        const sending = { entryNumber, status: 'SENT', pendingAction: 'ADD', lastTransmissionId: transmissionId, lastError: null, givenUpAt: null };
        await tx.cargoRelease.upsert({ where: { id }, create: { id, orgId: doc.orgId, abiDocumentId: doc.id, ...sending }, update: sending });
        return true;
      },
      sent: { payload: doc.payload, clientId: doc.clientId },
      prior: {
        kind: 'cargo_release',
        entryNumber: seen?.entryNumber ?? entryNumber,
        status: seen?.status ?? 'NOT_SENT',
        lastTransmissionId: seen?.lastTransmissionId ?? null,
        lastError: seen?.lastError ?? null,
        givenUpAt: seen?.givenUpAt?.toISOString() ?? null,
      },
      audit: { userId: opts.userId, action: 'release.native_add', details },
      approval: () => ({
        kind: 'abi_document', recordId: doc.id, action: 'RELEASE', lines, port: processingPort, clientId: doc.clientId,
        content: { payload: doc.payload, currencyConversions: conversions }, warnings: built.warnings, sameBill: others, earlierSendUnknown: again, duplicateReason: reason || null, reasonFromApproval: !!reason && !typed,
        userId: opts.userId, sendAs: opts.sendAs,
      }),
    },
  });

  if (result.refusal?.body.code === REASON_NEEDED) return again ? earlierSendRefusal('entry', others) : sameBillRefusal('entry', others);
  if (result.refusal) return result.refusal;
  if (result.status === 'NOT_CLAIMED') {
    if (again && !reason) return earlierSendRefusal('entry', others);
    if (others.length > 0 && !reason) return sameBillRefusal('entry', others);
    const now = await prisma.abiDocument.findUnique({ where: { id: doc.id }, include: { cargoRelease: true } });
    if (now && now.version !== doc.version) return { httpStatus: 409, body: CHANGED_WHILE_SENDING };
    const allowed = now && canSendRelease(now, releaseState(now.cargoRelease));
    return { httpStatus: 409, body: { error: allowed && !allowed.ok ? allowed.reason : 'This release was just sent or changed. Reload the page.', code: 'RELEASE_NOT_ALLOWED' } };
  }
  if (result.status === 'FAILED') {
    return { httpStatus: 502, body: { error: result.message ?? 'The release could not be sent to CBP. Nothing was transmitted; you can try again.', detail: result.lastError } };
  }
  if (result.status === 'UNKNOWN') {
    // CBP may already have answered; its reason outranks our send error.
    await afterSend(result.id, () => prisma.cargoRelease.updateMany({
      where: { id, lastTransmissionId: result.id, pendingAction: 'ADD', lastError: null },
      data: { lastError: result.lastError },
    }));
  }
  return { httpStatus: 202, body: { transmissionId: result.id, outcome: result.status, filerCode, status: 'SENT', pendingAction: 'ADD' } };
}

/** The entry goes back to being filed together with its release. Only while CBP never took one under its number. */
export async function giveUpRelease(by: { docId: string; orgId: string; userId: string; ipAddress?: string; userAgent?: string }): Promise<EntryTransmitOutcome> {
  return prisma.$transaction(async (tx) => {
    const [entry] = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM abi_documents WHERE id = ${by.docId}::uuid AND org_id = ${by.orgId}::uuid FOR UPDATE`;
    const release = entry && await tx.cargoRelease.findUnique({ where: { abiDocumentId: entry.id } });
    if (!release) return { httpStatus: 404, body: { error: 'This entry has no separate release.' } };
    if (!canGiveUp(releaseState(release))) {
      return { httpStatus: 409, body: { error: 'Only a release that CBP rejected can be given up.', code: 'RELEASE_NOT_ALLOWED' } };
    }
    if (await cbpTookRelease(release.id, tx)) return { httpStatus: 409, body: { error: TAKEN_AFTER_ALL, code: 'RELEASE_NOT_ALLOWED' } };
    const updated = await tx.cargoRelease.update({ where: { id: release.id }, data: { givenUpAt: new Date() } });
    await tx.auditLog.create({
      data: {
        orgId: by.orgId, userId: by.userId, via: 'APP', action: 'release.given_up', entityType: 'cargo_release', entityId: release.id,
        newValue: { abiDocumentId: entry.id, lastTransmissionId: release.lastTransmissionId } satisfies Prisma.InputJsonValue,
        ipAddress: by.ipAddress ?? null, userAgent: by.userAgent ?? null,
      },
    });
    return { httpStatus: 200, body: { release: updated } };
  });
}
