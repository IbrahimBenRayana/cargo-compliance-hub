/**
 * An entry's data as a cargo release of its own (SE, the electronic 3461), for
 * a broker who files the summary later. Spec: docs/specs/release-first.md;
 * record notes: ACE Cargo Release guide v41.2.
 *
 * Works on the entry's own data in U.S. dollars. Every problem comes back at
 * once, in words a filer can act on. What only the summary needs (duty,
 * tariff quantities, payment) is not asked for.
 */
import type { CargoReleaseAddReplaceInput, SeBillGrouping, SeContact, SeEntity, SeReference } from '../../abi-engine/cargoRelease/builder.js';
import { isVessel, wireBills } from '../../abi-engine/payload/bills.js';
import { orderCh99 } from '../../abi-engine/payload/ch99.js';
import { iorDeclarationFrom } from '../../abi-engine/payload/iorDeclaration.js';
import { splitV1EntryNumber } from '../../abi-engine/payload/migrateV1.js';
import { wireText } from '../../abi-engine/payload/wireText.js';
import { canonicalImporterNumber } from '../../abi-engine/records/importerNumber.js';
import type { AbiDocumentBody, AbiManifest } from '../abi/types.js';
import { releaseEntities } from './releaseEntities.js';

export interface ReleaseIssue { field: string; message: string }
export type ReleaseInput = { ok: true; input: CargoReleaseAddReplaceInput } | { ok: false; issues: ReleaseIssue[] };

/** Those whose summary can follow later. */
export const RELEASE_FIRST_ENTRY_TYPES = new Set(['01', '03', '11']);
const AIR = new Set(['40', '41']);
/** SE15 Note 8: rail and truck bills are always reported as simple bills. */
const SIMPLE_BILLS_ONLY = new Set(['20', '21', '30', '31']);
/** The rest never has a carrier's electronic manifest, so CBP asks for conveyance details the entry does not hold. */
const SUPPORTED_MODES = new Set(['10', '11', ...AIR, ...SIMPLE_BILLS_ONLY]);
const INFORMAL_LIMIT = 2500;

/** SE13 is letters, digits and spaces only. */
const contactName = (name: string) => wireText(name).replace(/[^A-Z0-9 ]/g, ' ').replace(/ +/g, ' ').trim().slice(0, 40);

/** Also what releaseDifferences.ts compares. */
export function billGrouping(m: AbiManifest, mode: string, field: string, issues: ReleaseIssue[]): SeBillGrouping {
  const { bills, problems } = wireBills(m, mode);
  for (const message of problems) issues.push({ field: `${field}.bill`, message });
  const quantity = Number(m.quantity);
  if (!Number.isInteger(quantity) || quantity <= 0) issues.push({ field: `${field}.quantity`, message: 'The number of packages must be a whole number above zero.' });
  if (SIMPLE_BILLS_ONLY.has(mode) && bills.length > 1) {
    issues.push({ field: `${field}.bill`, message: 'Rail and truck shipments have one bill number. Remove the house bill.' });
  }
  return {
    bills: bills.map((bill, i) => {
      // The number alone, with the airline's prefix for air (SE15).
      let billNumber = bill.identifier.replace(/[^A-Z0-9]/g, '');
      let issuerCode = bill.issuerCode;
      if (AIR.has(mode)) {
        issuerCode = undefined;
      } else if (!isVessel(mode)) {
        // wireBills leaves a typed issuer out here: a summary does not carry it for rail and truck.
        issuerCode = (m.bill.issuerCode?.trim() || issuerCode || m.carrier?.code?.trim() || '').toUpperCase();
        if (!/^[A-Z]{2,4}$/.test(issuerCode)) issues.push({ field: `${field}.carrier.code`, message: "Fill in the carrier's SCAC code on the Manifest step." });
        else if (billNumber.startsWith(issuerCode) && billNumber.length > issuerCode.length) billNumber = billNumber.slice(issuerCode.length);
      }
      return {
        type: bills.length === 1 ? 'R' as const : bill.type,
        ...(issuerCode && { issuerCode }),
        billNumber,
        // Counted at the lowest bill only (SE15 Notes 1 and 2).
        ...(i === bills.length - 1 && { quantity }),
      };
    }),
  };
}

export function toCargoReleaseInput(
  body: AbiDocumentBody,
  opts: { action: 'add' | 'replace'; contact: SeContact; requireIorDeclaration: boolean },
): ReleaseInput {
  const issues: ReleaseIssue[] = [];
  const mode = body.modeOfTransport;
  if (!RELEASE_FIRST_ENTRY_TYPES.has(body.entryType)) {
    issues.push({ field: 'entryType', message: 'Only entry types 01, 03 and 11 can be released before the summary.' });
  }
  if (!SUPPORTED_MODES.has(mode)) {
    issues.push({ field: 'modeOfTransport', message: 'A separate release is available for vessel, air, rail and truck shipments. File this entry together with its summary.' });
  }

  const { filerCode, entryNumber } = splitV1EntryNumber(body.entryNumber);
  const importer = canonicalImporterNumber(body.ior?.number ?? '');
  if (!importer) issues.push({ field: 'ior.number', message: 'The importer of record number is not in a format CBP takes.' });
  const consignee = canonicalImporterNumber(body.entryConsignee?.taxId ?? '');
  if (!consignee) issues.push({ field: 'entryConsignee.taxId', message: "CBP needs the consignee's importer number for a release." });
  const plannedPortOfEntry = body.location?.portOfEntry;
  if (!/^\d{4}$/.test(plannedPortOfEntry ?? '')) issues.push({ field: 'location.portOfEntry', message: 'The port of entry must be a 4-digit CBP port code.' });

  const firms = (body.firms ?? '').trim().toUpperCase();
  if (firms && !/^[A-Z0-9]{4}$/.test(firms)) issues.push({ field: 'firms', message: 'A FIRMS code has 4 letters or digits.' });

  const name = contactName(opts.contact.name);
  const phone = opts.contact.phone.replace(/\D/g, '').slice(-10);
  if (!name || phone.length < 10) {
    issues.push({ field: 'contact', message: 'CBP needs a contact name and a 10-digit phone number. Add your organization phone number in Settings.' });
  }

  const references: SeReference[] = [];
  const bondType = body.bond?.type;
  if (bondType === '9') {
    if (/^[A-Z0-9]{3}$/i.test(body.bond.suretyCode ?? '') && Number.isInteger(body.bond.stbAmount) && body.bond.stbAmount! > 0) {
      references.push({ qualifier: 'V1', value: body.bond.suretyCode.toUpperCase() }, { qualifier: 'AMT', value: String(body.bond.stbAmount) });
    } else {
      issues.push({ field: 'bond', message: 'A single transaction bond needs its surety code and amount before the release.' });
    }
  } else if (bondType !== '8') {
    issues.push({ field: 'bond.type', message: 'CBP needs a continuous bond (8) or a single transaction bond (9) for a release.' });
  }

  if (opts.requireIorDeclaration) {
    const declared = iorDeclarationFrom(body.ior);
    if (!declared) {
      issues.push({ field: 'ior.usImporterOfRecord', message: 'Say whether the importer of record is a U.S. importer of record or a foreign importer of record. CBP requires this on every entry.' });
    } else {
      references.push({ qualifier: 'UIR', value: declared.usImporterOfRecord ? 'Y' : 'N' });
      references.push({ qualifier: 'BIC', value: declared.brokerActingAsIor ? 'Y' : 'N' });
      if (declared.brokerActingAsIor && declared.principalOnPoa) {
        const principal = canonicalImporterNumber(declared.principalOnPoa);
        if (principal) references.push({ qualifier: 'PPA', value: principal.number }, { qualifier: 'PPT', value: principal.type });
        else issues.push({ field: 'ior.principalOnPoa', message: 'The principal on the power of attorney must be an SSN, IRS number or CBP-assigned number.' });
      }
    }
  }

  const billGroupings = (body.manifest ?? []).map((m, i) => billGrouping(m, mode, `manifest[${i}]`, issues));
  if (billGroupings.length === 0) issues.push({ field: 'manifest', message: 'A release needs at least one bill of lading.' });
  const vesselName = isVessel(mode) ? wireText(body.manifest?.[0]?.carrier?.vesselName) : '';
  if (isVessel(mode) && !vesselName) issues.push({ field: 'manifest.carrier.vesselName', message: 'CBP needs the vessel name for a vessel entry. Fill it in on the Manifest step.' });

  const items = (body.manifest ?? []).flatMap((m) => m.invoices.flatMap((inv) => inv.items));
  if (items.length === 0) issues.push({ field: 'manifest.invoices.items', message: 'A release needs at least one product line.' });
  items.forEach((item, i) => {
    if (!/^\d{10}$/.test(item.htsNumber.replace(/\D/g, ''))) issues.push({ field: `lines[${i}].htsNumber`, message: `Line ${i + 1} needs a 10-digit tariff number.` });
    if (!/^[A-Z]{2}$/i.test(item.origin?.country ?? '')) issues.push({ field: `lines[${i}].origin`, message: `Line ${i + 1} needs a country of origin.` });
    if (!(item.values?.totalValueOfGoods > 0)) issues.push({ field: `lines[${i}].value`, message: `Line ${i + 1} needs a value.` });
  });
  // Each line's value as the summary rounds it, so the two agree.
  const valueOf = (i: number) => Math.round(items[i].values.totalValueOfGoods);
  const estimatedValueDollars = items.reduce((sum, _item, i) => sum + valueOf(i), 0);
  // Chapter 98 has its own limits, as for a summary (nativeEntry.ts).
  const chapter98 = items.some((item) => [item.htsNumber, ...(item.additionalHtsNumbers ?? [])].some((n) => n.startsWith('98')));
  if (body.entryType === '11' && estimatedValueDollars > INFORMAL_LIMIT && !chapter98) {
    issues.push({ field: 'entryType', message: `Informal entries are limited to $2,500 and this one totals $${estimatedValueDollars.toLocaleString('en-US')}. File it as a formal entry (01).` });
  }

  const entities = releaseEntities(body);
  if ('missing' in entities) issues.push({ field: 'parties', message: entities.missing });
  if (issues.length > 0 || 'missing' in entities || !importer || !consignee) return { ok: false, issues };

  return {
    ok: true,
    input: {
      action: opts.action,
      filerCode,
      entryNumber,
      entryType: body.entryType as '01' | '03' | '11',
      importerOfRecord: { type: importer.type, number: importer.number },
      motCode: mode,
      bondType: bondType as '8' | '9',
      estimatedValueDollars,
      plannedPortOfEntry,
      contact: { ...opts.contact, name, phone },
      references,
      additionalHeader: {
        ...(firms && { locationOfGoodsFirms: firms }),
        ...(vesselName && { conveyanceNameOrFtzId: vesselName.slice(0, 20).trim() }),
      },
      billGroupings,
      headerEntities: [
        ...(entities.header.filter((e) => e.code !== 'BY') as SeEntity[]),
        { code: 'BY', identifier: { qualifier: importer.type, value: importer.number } },
        // A certified summary gives CBP the consignee on its own record; a release has to name it.
        { code: 'CN', identifier: { qualifier: consignee.type, value: consignee.number } },
      ],
      lines: items.map((item, i) => ({
        countryOfOrigin: item.origin.country.toUpperCase(),
        description: wireText(item.description).slice(0, 70).trim() || undefined,
        entities: [entities.lines[i] as SeEntity],
        tariffs: [
          // Chapter 99 first and without a value (SE60 Note 2).
          ...orderCh99(item.additionalHtsNumbers ?? []).map((htsNumber) => ({ htsNumber })),
          { htsNumber: item.htsNumber.replace(/\D/g, ''), valueDollars: valueOf(i) },
        ],
      })),
    },
  };
}
