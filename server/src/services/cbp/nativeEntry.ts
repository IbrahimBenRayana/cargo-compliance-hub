/**
 * Native entry transmission (native go-live 4.1): send an entry summary
 * (AE) through our own certified engine, certified for cargo release when
 * the entry type has one, exactly the way scenarios 009 and 061 passed CERT.
 *
 *   1. lifecycle allows the action (entryLifecycle)
 *   2. filer identity: the entry number carries the org's own filer code
 *      with a valid check digit and an approved service-center queue
 *   3. build: v1 payload -> v2 -> duty -> AE input; for release
 *      certification add the SE13 contact and the seller, buyer and
 *      manufacturer entities CBP requires (live SX 11035/11037/11038/11208),
 *      all from real data
 *   4. the engine's CATAIR validator must pass; issues -> 422 with fields
 *   5. transmitNative claims the entry and stores the transmission row in one
 *      transaction, so only a response to this send can settle it, then sends
 *      (FAILED has already put the entry back as it was, UNKNOWN stays
 *      awaiting CBP); CBP's AX/SX settle it (entryVerdicts)
 */
import { earlierSendRefusal, earlierSendUnknown, entryBills, newBills, othersOnBill, sameBillRefusal, typedReason, type SameBill } from './sameBill.js';
import { wireText } from '../../abi-engine/payload/wireText.js';
import { CHANGED_WHILE_SENDING } from '../editRecord.js';
import { Prisma } from '@prisma/client';
import { entryDataIssues } from '../../schemas/abiDocument.js';
import { prisma } from '../../config/database.js';
import { env } from '../../config/env.js';
import { htsNumbersOf, migrateV1ToV2 } from '../../abi-engine/payload/migrateV1.js';
import { iorDeclarationFrom } from '../../abi-engine/payload/iorDeclaration.js';
import { enrichWithDuty } from '../../abi-engine/duty/engine.js';
import { loadHtsUnits } from '../../abi-engine/refdata/htsUnits.js';
import { DbHtsRateSource } from '../../abi-engine/refdata/dbRateSource.js';
import { dataIncomplete, entryIncomplete } from './entryIncomplete.js';
import { entryDeleteInput } from '../../abi-engine/payload/deleteInput.js';
import { toAeEntrySummaryInput } from '../../abi-engine/payload/toAeInput.js';
import { validateEntrySummary } from '../../abi-engine/validate/entrySummary.js';
import { buildEntrySummary, type AeCargoEntity } from '../../abi-engine/ae/builder.js';
import { buildBatch } from '../../abi-engine/envelope/batch.js';
import { RecordCodecError } from '../../abi-engine/records/codec.js';
import type { AbiDocumentBody, AbiParty } from '../abi/types.js';
import { canStartEntryAction, entryStateOnStart, type EntryAction } from './entryLifecycle.js';
import { heldTransmissionId } from './entryVerdicts.js';
import { SIGMA_FILER_CODE, checkEntryFiler, loadOrgCbpConfig } from './filerIdentity.js';
import { afterSend, transmitNative } from './nativeTransmit.js';
import { convertInvoiceValuesToUsd, CurrencyConversionError, type CurrencyConversion } from './currency.js';
import { cbpTransport, cbpTrafficConfig } from './transport.js';
import { requireCbpSender } from './sender.js';
import { canonicalImporterNumber } from '../../abi-engine/records/importerNumber.js';
import { iorDeclarationRequired } from './iorDeclaration.js';
import { usIorUnattested } from '../abi/iorAttestation.js';
import { allSeen, clientWarnings, stopped, warningsRefusal, type Acknowledged, type ClientWarning } from '../clients/readiness.js';
import { ctpatChecks, declarationChange, type CbpSendWarning } from './ctpatRules.js';
import { entryPga, payloadHasPga, pgaEnabledFor, pgaSendWarnings, type PgaSendWarning } from '../pga/index.js';

const ACTION_CODE: Record<EntryAction, 'A' | 'R' | 'D'> = { ADD: 'A', REPLACE: 'R', DELETE: 'D' };
/** Entry types whose AE is certified for cargo release (combined 3461+7501);
 *  CATAIR note ee bars only 3x and 51, so 03 certifies like 01. */
const RELEASE_ENTRY_TYPES = new Set(['01', '03', '11']);

export interface EntryTransmitOutcome {
  httpStatus: number;
  body: Record<string, unknown>;
}

const upper = (v: string | undefined | null) => (v ?? '').trim().toUpperCase();

/** A party by name and address (SE30/35/36, SE50/55/56), or undefined when part of it is missing. */
function namedEntity(code: 'SE' | 'MF', party: AbiParty | undefined): AeCargoEntity | undefined {
  const name = wireText(party?.name).slice(0, 35);
  const street = wireText(party?.address).slice(0, 35);
  const city = wireText(party?.city).slice(0, 35);
  if (!party?.country || !name || !street || !city) return undefined;
  // An ISO subdivision code or nothing: a province's name cut to three letters is neither.
  const subdivision = wireText(party.state);
  return {
    code,
    name,
    addressComponents: [{ qualifier: '15', information: street }],
    geography: {
      city,
      countrySubEntityCode: /^[A-Z0-9]{1,3}$/.test(subdivision) ? subdivision : undefined,
      postalCode: wireText(party.postalCode).replace(/\s/g, '').slice(0, 15) || undefined,
      countryCode: upper(party.country).slice(0, 2),
    },
  };
}

/**
 * Cargo-release entities from the entry's own parties. On the header, the
 * seller by name and address (SE30 Note 2: the identifier route is BY/ST only)
 * and the buyer as the importer's identifier. On each line, its manufacturer:
 * the 47-record MID alone gets SE90 11038 MISSING MANUFACTURER when CBP does
 * not have that MID on file. Never invented: a missing party is missing data.
 */
function releaseEntities(body: AbiDocumentBody): { header: AeCargoEntity[]; lines: AeCargoEntity[] } | { missing: string } {
  // One entry line per item, in this order (migrateV1ToV2).
  const items = body.manifest?.flatMap((m) => m.invoices?.flatMap((inv) => inv.items ?? []) ?? []) ?? [];
  const seller = namedEntity('SE', items.flatMap((it) => it.parties ?? []).find((p) => p.type === 'seller' && p.name));
  if (!seller) {
    return { missing: 'A seller with name, street, city and country is required to certify the entry for cargo release (SE30-SE36).' };
  }
  const lines: AeCargoEntity[] = [];
  const noMaker: number[] = [];
  const noPostalCode: number[] = [];
  for (const [index, item] of items.entries()) {
    const maker = namedEntity('MF', item.parties?.find((p) => p.type === 'manufacturer' && p.name));
    if (!maker) noMaker.push(index + 1);
    // SE56 Note 1 (UFLPA region alert).
    else if (maker.geography?.countryCode === 'CN' && !/^\d{6}$/.test(maker.geography.postalCode ?? '')) noPostalCode.push(index + 1);
    else lines.push(maker);
  }
  const which = (n: number[]) => (n.length === 1 ? `Line ${n[0]} needs` : `Lines ${n.join(', ')} need`);
  const missing = [
    noMaker.length > 0 && `${which(noMaker)} a manufacturer with name, street, city and country. CBP does not release the goods without it.`,
    noPostalCode.length > 0 && `${which(noPostalCode)} the manufacturer's 6-digit Chinese postal code. CBP requires it for goods made in China.`,
  ].filter(Boolean).join(' ');
  if (missing) return { missing };
  const ior = upper(body.ior?.number);
  if (!ior) return { missing: 'The importer of record number is required.' };
  return { header: [seller, { code: 'BY', identifier: { qualifier: canonicalImporterNumber(ior)?.type ?? 'EI', value: ior } }], lines };
}

type BuildOutcome =
  | {
      ok: true;
      doc: NonNullable<Awaited<ReturnType<typeof prisma.abiDocument.findFirst>>>;
      body: AbiDocumentBody;
      lines: string[];
      districtPort: string;
      filerCode: string;
      releaseRequested: boolean;
      conversions: CurrencyConversion[];
      /** Predictions of CBP's answer (services/cbp/ctpatRules.ts), what the client's file says, and agency (PGA) warnings: sending needs an explicit "send anyway". */
      warnings: Array<CbpSendWarning | ClientWarning | PgaSendWarning>;
    }
  | { ok: false; httpStatus: number; body: Record<string, unknown> };

/**
 * Everything short of sending: lifecycle and filer checks, currency
 * conversion, the full CATAIR build and the engine's validator. Used by the
 * transmit and by the preflight that shows the filer every issue up front.
 */
/** Line-party rules (ESF-134 matrix) in words a filer can act on. */
const LINE_PARTY_WORDS: Record<string, string> = {
  S: 'a Buyer party with its tax ID (CBP "sold to" party, required for this entry type)',
  M: 'a Manufacturer party with its name, street, city and country (CBP builds the MID from it)',
};
function wordLinePartyIssue<T extends { field: string; message: string }>(issue: T): T {
  const m = /^lines\[(\d+)\]\.parties\[([A-Z])\]$/.exec(issue.field);
  const words = m && LINE_PARTY_WORDS[m[2]];
  return words ? { ...issue, message: `Line ${Number(m[1]) + 1} needs ${words}.` } : issue;
}

/**
 * The declaration CBP holds for an accepted entry. An entry sent before the
 * cutover may carry an answer in its payload that CBP never received.
 */
async function declarationAtCbp(acceptedVersion: unknown) {
  const held = acceptedVersion as { payload?: AbiDocumentBody; transmissionId?: string } | null;
  if (!held?.payload || !held.transmissionId) return undefined;
  const sent = await prisma.cbpTransmission.findUnique({ where: { id: held.transmissionId }, select: { createdAt: true } });
  if (!sent || !iorDeclarationRequired(cbpTrafficConfig.environment, sent.createdAt)) return undefined;
  return iorDeclarationFrom(held.payload.ior);
}

/** 15-Record issues, keyed to the entry's own `ior` fields and worded for people. */
const IOR_DECLARATION_ISSUES: Record<string, { field: string; message: string }> = {
  iorDeclaration: {
    field: 'ior.usImporterOfRecord',
    message: 'Say whether the importer of record is a U.S. importer of record or a foreign importer of record. CBP requires this on every entry.',
  },
  'iorDeclaration.principalOnPoa': {
    field: 'ior.principalOnPoa',
    message: 'The principal on the power of attorney must be an SSN (NNN-NN-NNNN), IRS number (NN-NNNNNNN) or CBP-assigned number (YYDDPP-NNNNN), and is only used when you file as importer of record for them.',
  },
};

function wordIorIssue<T extends { field: string; message: string }>(issue: T): T {
  const worded = IOR_DECLARATION_ISSUES[issue.field];
  return worded ? { ...issue, ...worded } : issue;
}

export async function buildNativeEntry(opts: {
  docId: string;
  orgId: string;
  userId: string;
  action: EntryAction;
  /** Sent from the app: a U.S. IOR needs a named user's confirmation (R6). API callers declare by sending. */
  requireUsAttestation?: boolean;
  /** Leave out what the client's file says. */
  withoutClientFile?: boolean;
}): Promise<BuildOutcome> {
  const doc = await prisma.abiDocument.findFirst({ where: { id: opts.docId, orgId: opts.orgId } });
  if (!doc) return { ok: false, httpStatus: 404, body: { error: 'Entry not found' } };
  if (doc.entryType === '86') {
    return {
      ok: false,
      httpStatus: 422,
      body: { error: 'CBP no longer accepts Type 86 (de minimis) entries. File this shipment as a formal (01) or informal (11) entry.', code: 'entry_type_suspended' },
    };
  }

  const allowed = canStartEntryAction(doc, opts.action);
  if (!allowed.ok) return { ok: false, httpStatus: 409, body: { error: allowed.reason, code: 'ENTRY_ACTION_NOT_ALLOWED' } };

  // A delete names what CBP holds, not what was typed into the entry since.
  const accepted = opts.action === 'DELETE' ? (doc.acceptedVersion as { payload?: unknown } | null)?.payload : undefined;
  const body = (accepted ?? doc.payload) as unknown as AbiDocumentBody;
  const filer = checkEntryFiler(await loadOrgCbpConfig(opts.orgId), String(body?.entryNumber ?? ''));
  if (!filer.ok) return { ok: false, httpStatus: 422, body: { error: filer.message, code: filer.code } };

  if (opts.action === 'DELETE') {
    try {
      const input = entryDeleteInput(body);
      return { ok: true, doc, body, lines: buildEntrySummary(input), districtPort: input.districtPortOfEntry, filerCode: filer.filerCode, releaseRequested: false, conversions: [], warnings: [] };
    } catch (err) {
      if (err instanceof RecordCodecError) return { ok: false, ...entryIncomplete(err.issues) };
      throw err;
    }
  }

  // Drafts save half-typed: every field, and the rules between them (lading
  // port, bond amount, statement payment, AD/CVD vs type 03), is checked here.
  const ruleIssues = entryDataIssues(body);
  if (ruleIssues.length > 0) {
    return { ok: false, ...dataIncomplete(ruleIssues) };
  }

  const releaseRequested = RELEASE_ENTRY_TYPES.has(doc.entryType);
  // Foreign invoice values become USD at CBP's certified rate (audit ENG-02).
  let conversions: CurrencyConversion[] = [];
  let usdBody: AbiDocumentBody;
  try {
    ({ body: usdBody, conversions } = await convertInvoiceValuesToUsd(body));
  } catch (err) {
    if (err instanceof CurrencyConversionError) {
      return { ok: false, httpStatus: 422, body: { error: err.message, code: err.code } };
    }
    throw err;
  }
  let lines: string[];
  let districtPort: string;
  let warnings: CbpSendWarning[] = [];
  let pgaWarnings: PgaSendWarning[] = [];
  try {
    const now = new Date();
    const applicabilityDate = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}${String(now.getUTCDate()).padStart(2, '0')}`;
    // Quantities go out in the units the tariff asks for, or not at all.
    const priced = await enrichWithDuty(
      migrateV1ToV2(usdBody, { units: await loadHtsUnits(prisma.htsRateLine, htsNumbersOf(usdBody)), strict: true }),
      new DbHtsRateSource(prisma.htsRateLine),
      { applicabilityDate },
    );
    const input = toAeEntrySummaryInput(priced, ACTION_CODE[opts.action]);
    districtPort = input.districtPortOfEntry;

    // Informal entries are limited to $2,500 (19 CFR 143.21(a)); chapter 98
    // provisions carry their own limits (AE Table 9) and are left to ACE.
    if (doc.entryType === '11') {
      const lines = priced.entrySummary.lines;
      const totalUsd = lines.reduce((sum, l) => sum + l.tariffs.reduce((t, x) => t + x.valueDollars, 0), 0);
      const chapter98 = lines.some((l) => l.tariffs.some((t) => t.htsNumber.startsWith('98')));
      if (totalUsd > 2500 && !chapter98) {
        return {
          ok: false,
          httpStatus: 422,
          body: {
            error: `Informal entries are limited to $2,500 and this one totals $${totalUsd.toLocaleString('en-US')}. File it as a formal entry (01).`,
            code: 'INFORMAL_VALUE_LIMIT',
          },
        };
      }
    }

    if (releaseRequested) {
      const [user, org] = await Promise.all([
        prisma.user.findUnique({ where: { id: opts.userId }, select: { firstName: true, lastName: true } }),
        prisma.organization.findUnique({ where: { id: opts.orgId }, select: { phone: true } }),
      ]);
      const name = upper(`${user?.firstName ?? ''} ${user?.lastName ?? ''}`).slice(0, 35);
      const phone = (org?.phone ?? '').replace(/\D/g, '').slice(-10);
      if (!name || phone.length < 10) {
        return {
          ok: false,
          httpStatus: 422,
          body: {
            error: 'CBP needs a contact name and a 10-digit phone number to certify an entry for cargo release. Add your organization phone number in Settings.',
            code: 'CERTIFY_CONTACT_MISSING',
          },
        };
      }
      const entities = releaseEntities(body);
      if ('missing' in entities) return { ok: false, httpStatus: 422, body: { error: entities.missing, code: 'ENTRY_DATA_INCOMPLETE' } };
      input.cargoReleaseCertification = true;
      input.certifyContact = { name, phone };
      input.cargoEntities = entities.header;
      input.lines?.forEach((line, i) => { line.cargoEntities = [entities.lines[i]]; });
    }

    // Agency (PGA) data rides each line after its 50-record (spec R-1), only
    // on an AE certified for cargo release, only while FDA_PGA is on.
    if (payloadHasPga(body)) {
      const user = await prisma.user.findUnique({ where: { id: opts.userId }, select: { isPlatformAdmin: true } });
      if (!pgaEnabledFor(!!user?.isPlatformAdmin)) {
        return { ok: false, httpStatus: 403, body: { error: 'Agency (PGA) data on entries is not switched on for your account yet.', code: 'PGA_NOT_ENABLED' } };
      }
      if (cbpTrafficConfig.environment === 'PROD' && !env.FDA_PGA_PROD_ENABLED) {
        return { ok: false, httpStatus: 422, body: { error: "Agency (PGA) data cannot be sent to CBP's production environment yet.", code: 'PGA_PROD_NOT_ENABLED' } };
      }
      if (!releaseRequested) {
        return { ok: false, httpStatus: 422, body: { error: 'Agency (PGA) data goes only on an entry certified for cargo release.', code: 'PGA_NEEDS_RELEASE' } };
      }
      const pga = entryPga(body);
      const pgaErrors = pga.issues.filter((i) => i.severity === 'error');
      if (pgaErrors.length > 0) {
        return {
          ok: false,
          httpStatus: 422,
          body: {
            error: 'The agency (PGA) data on this entry is not complete yet.',
            code: 'ENTRY_DATA_INCOMPLETE',
            issues: pgaErrors.map((i) => ({ record: 'PGA', field: i.path, message: i.message, severity: i.severity, code: i.code, cbpCode: i.cbpCode })),
          },
        };
      }
      for (const [i, pgaLine] of pga.lines) {
        if (!input.lines?.[i]) throw new Error(`PGA line ${i} has no AE line`);
        input.lines[i].pga = pgaLine;
      }
      pgaWarnings = pgaSendWarnings(pga.issues);
    }

    // 15-Record: sent and required only from CBP's cutover for this environment.
    const requireIorDeclaration = iorDeclarationRequired(cbpTrafficConfig.environment);
    if (!requireIorDeclaration) input.iorDeclaration = undefined;
    const issues = validateEntrySummary(input, { requireIorDeclaration }).map(wordLinePartyIssue).map(wordIorIssue);
    if (requireIorDeclaration && opts.requireUsAttestation && usIorUnattested(body.ior)) {
      issues.push({ severity: 'F', field: 'ior.usIorAttested', message: 'Confirm on the Importer step that this importer meets 19 CFR 110.2.' });
    }
    if (requireIorDeclaration && input.iorDeclaration) {
      const org = await prisma.organization.findUnique({ where: { id: opts.orgId }, select: { ctpatStatus: true } });
      const ctpat = ctpatChecks({ declaration: input.iorDeclaration, filerCtpat: org?.ctpatStatus ?? 'UNKNOWN', iorCtpat: body.ior?.ctpatStatus, now });
      issues.push(...ctpat.blocks.map((b) => ({ severity: 'F' as const, ...b })));
      warnings = ctpat.warnings;
      if (opts.action === 'REPLACE') {
        const changed = declarationChange(await declarationAtCbp(doc.acceptedVersion), input.iorDeclaration);
        if (changed) warnings.push(changed);
      }
    }
    if (issues.length > 0) {
      return { ok: false, httpStatus: 422, body: { error: 'This entry does not meet CBP rules yet.', code: 'ENTRY_DATA_INCOMPLETE', issues } };
    }
    lines = buildEntrySummary(input);
  } catch (err) {
    if (err instanceof RecordCodecError) {
      return { ok: false, ...entryIncomplete(err.issues) };
    }
    throw err;
  }

  const { ior, bond } = body;
  const aboutClient = opts.withoutClientFile ? [] : await clientWarnings(opts, {
    clientId: doc.clientId,
    importerNumber: ior.number,
    ...(ior.brokerActingAsIor && { forPrincipal: { number: ior.principalOnPoa } }),
    ...(bond.type === '8' && { continuousBond: { suretyCode: bond.suretyCode } }),
    declaredUs: ior.usImporterOfRecord === true && iorDeclarationRequired(cbpTrafficConfig.environment),
  });
  const stop = stopped(aboutClient);
  if (stop) return { ok: false, ...stop };
  return { ok: true, doc, body, lines, districtPort, filerCode: filer.filerCode, releaseRequested, conversions, warnings: [...warnings, ...pgaWarnings, ...aboutClient] };
}

export async function transmitEntryNative(opts: {
  docId: string;
  orgId: string;
  userId: string;
  action: EntryAction;
  /** The user saw the warnings and chose to send anyway (kept in the audit log). */
  acknowledgeWarnings?: Acknowledged;
  /** The API key that asked for it, when it was not a person in the app. */
  apiKeyId?: string;
  requireUsAttestation?: boolean;
  /** Why a second entry for a bill is right (services/cbp/sameBill.ts). */
  duplicateReason?: unknown;
  /** The version the caller checked: only that one goes. */
  checkedVersion?: number;
}): Promise<EntryTransmitOutcome> {
  if (cbpTrafficConfig.transport === 'mock' && env.NODE_ENV === 'production') {
    return { httpStatus: 503, body: { error: 'This server is not connected to CBP yet.', code: 'CBP_NOT_CONNECTED' } };
  }
  const built = await buildNativeEntry(opts);
  if (!built.ok) return { httpStatus: built.httpStatus, body: built.body };
  if (!allSeen(built.warnings, opts.acknowledgeWarnings)) {
    return {
      httpStatus: 409,
      body: warningsRefusal(built.warnings),
    };
  }
  const { doc, body, lines, districtPort, releaseRequested, conversions } = built;
  if (opts.checkedVersion !== undefined && opts.checkedVersion !== doc.version) return { httpStatus: 409, body: CHANGED_WHILE_SENDING };
  const filer = { filerCode: built.filerCode };

  const sender = requireCbpSender();
  // CBP processes a block only for a port and filer it has set up together
  // (Batch & Block Control, B-record Note 1) and drops others without a word.
  // S7P is set up at our own site port; a client's code at the ports it files in.
  const processingPort = filer.filerCode === SIGMA_FILER_CODE ? sender.siteCode : districtPort;
  const started = entryStateOnStart(doc, opts.action);
  const held = (doc.acceptedVersion as { payload?: unknown } | null)?.payload;
  const bills = opts.action === 'ADD' ? entryBills(doc.payload) : opts.action === 'REPLACE' && held ? newBills(entryBills(doc.payload), entryBills(held)) : [];
  const reason = typedReason(opts.duplicateReason);
  let others: SameBill[] = [];
  /** From before the organization left CustomsCity. */
  let again = false;
  const details: Record<string, unknown> = {
    releaseRequested, currencyConversions: conversions,
    ...(built.warnings.length > 0 && { sentDespite: built.warnings.map((w) => w.code) }),
    ...(opts.apiKeyId && { apiKeyId: opts.apiKeyId }),
  };
  const result = await transmitNative({
    transport: cbpTransport,
    orgId: opts.orgId,
    environment: cbpTrafficConfig.transport === 'mock' ? 'MOCK' : cbpTrafficConfig.environment === 'PROD' ? 'PROD' : 'CERT',
    application: 'AE',
    action: ACTION_CODE[opts.action],
    entityType: 'abi_document',
    entityId: doc.id,
    filerCode: filer.filerCode,
    entryNumber: String(body.entryNumber).replace(/-/g, '').toUpperCase(),
    buildWire: (userDataTag) =>
      buildBatch({ sender, appId: 'AE', blocks: [{ port: processingPort, filerCode: filer.filerCode, userData: userDataTag, transactionLines: lines }] }),
    claim: {
      take: async (tx, transmissionId) => {
        others = await othersOnBill(tx, 'abi_document', doc, bills);
        again = opts.action === 'ADD' && await earlierSendUnknown(tx, 'abi_document', doc.id);
        if ((others.length > 0 || again) && !reason) return false;
        if (others.length > 0 || again) details.sameBill = { reason, others: others.map((o) => o.id), ...(again && { earlierSendUnknown: true }) };
        const claimed = await tx.abiDocument.updateMany({
          // payload: an edit landing after the build must not go out unsent, or the
          // row would record as CBP's version something CBP never received.
          where: {
            id: doc.id, pendingAction: null, status: doc.status,
            // The client's file is what the warnings were about.
            clientId: doc.clientId,
            // What `prior` restores must still be what the entry says.
            lastTransmissionId: doc.lastTransmissionId, entrySummaryStatus: doc.entrySummaryStatus, cargoReleaseStatus: doc.cargoReleaseStatus, releaseAnswerId: doc.releaseAnswerId, lastError: doc.lastError,
            payload: { equals: doc.payload as Prisma.InputJsonValue },
          },
          data: {
            status: started.status,
            pendingAction: started.pendingAction,
            entrySummaryStatus: started.entrySummaryStatus,
            cargoReleaseStatus: started.cargoReleaseStatus,
            ...(opts.action !== 'DELETE' && { releaseRequested }),
            lastTransmissionId: transmissionId,
            lastError: null,
          },
        });
        return claimed.count === 1;
      },
      ...(opts.action !== 'DELETE' && { sent: { payload: doc.payload, releaseRequested, clientId: doc.clientId } }),
      prior: {
        kind: 'abi_document',
        status: doc.status,
        lastTransmissionId: doc.lastTransmissionId,
        heldTransmissionId: await heldTransmissionId(doc),
        entrySummaryStatus: doc.entrySummaryStatus,
        cargoReleaseStatus: doc.cargoReleaseStatus,
        releaseAnswerId: doc.releaseAnswerId,
        releaseRequested: doc.releaseRequested,
        lastError: doc.lastError,
      },
      audit: {
        userId: opts.userId,
        action: `entry.native_${opts.action.toLowerCase()}`,
        details,
      },
    },
  });

  if (result.status === 'NOT_CLAIMED') {
    if (again && !reason) return earlierSendRefusal('entry', others);
    if (others.length > 0 && !reason) return sameBillRefusal('entry', others);
    const now = await prisma.abiDocument.findUnique({ where: { id: doc.id }, select: { version: true } });
    if (now && now.version !== doc.version) return { httpStatus: 409, body: CHANGED_WHILE_SENDING };
    return { httpStatus: 409, body: { error: 'This entry is already being transmitted.', code: 'ENTRY_ALREADY_PENDING' } };
  }

  if (result.status === 'FAILED') {
    return { httpStatus: 502, body: { error: result.message ?? 'The entry could not be sent to CBP. Nothing was transmitted; you can try again.', detail: result.lastError } };
  }

  await afterSend(result.id, () => prisma.abiDocument.update({ where: { id: doc.id }, data: { sentAt: new Date() } }));
  if (result.status === 'UNKNOWN') {
    // CBP may already have answered; its reason outranks our send error.
    await afterSend(result.id, () => prisma.abiDocument.updateMany({
      where: { id: doc.id, lastTransmissionId: result.id, pendingAction: started.pendingAction, lastError: null },
      data: { lastError: result.lastError },
    }));
  }
  return {
    httpStatus: 202,
    body: { transmissionId: result.id, outcome: result.status, filerCode: filer.filerCode, status: started.status, pendingAction: started.pendingAction, releaseRequested },
  };
}
