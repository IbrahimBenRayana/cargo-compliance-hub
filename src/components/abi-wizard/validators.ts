/**
 * Per-step validators for the ABI wizard. Each takes the current draft
 * and returns a flat dot-keyed map of `{ fieldPath: errorMessage }`. The
 * wizard parent calls the active step's validator on every draft change,
 * passes the result to the step component, and uses an empty map to
 * decide whether the user can advance to the next step.
 *
 * Field path conventions:
 *   • Top-level scalar:        `entryType`, `firms`
 *   • Nested object scalar:    `dates.entryDate`, `bond.suretyCode`
 *   • Array element scalar:    `invoices.0.exportDate`
 *   • Doubly-nested array:     `invoices.0.items.3.htsNumber`
 *
 * These keys are stable so individual Step components can pull errors
 * by name without each step needing its own bespoke shape.
 *
 * Logic mirrors the server-side Zod schema at
 * server/src/schemas/abiDocument.ts. If you add or change a constraint
 * there, update the matching validator here so the user sees the gap
 * before they hit Transmit.
 */
import { QUANTITY_UOM } from '@/data/abiEnums';
import type { ABIDocumentDraft, HtsUnitsByNumber } from '@/api/client';
import { readBills, vesselNameError } from './bills';
import { quantityErrors } from './quantities';

export type FieldErrors = Record<string, string>;

// Party number formats CBP accepts (ES usage note f), for the consignee and
// the principal on power of attorney: SSN, EIN with optional suffix,
// CBP-assigned.
const IMPORTER_NUMBER_RE = /^(?:\d{3}-\d{2}-\d{4}|\d{2}-\d{7}(?:[A-Z0-9]{2})?|\d{6}-\d{5})$/;
/** An importer number in CBP's hyphenated form, or null (mirrors the server's canonicalImporterNumber). */
export function canonicalIorNumber(raw: string): string | null {
  const cleaned = raw.trim().toUpperCase().replace(/\s+/g, '-');
  if (/^\d{3}-\d{2}-\d{4}$/.test(cleaned)) return cleaned;
  const ani = /^(\d{6})-?(\d{5})$/.exec(cleaned);
  if (ani) return `${ani[1]}-${ani[2]}`;
  const ein = /^(\d{2})-?(\d{7})([A-Z0-9]{2})?$/.exec(cleaned);
  return ein ? `${ein[1]}-${ein[2]}${ein[3] ?? ''}` : null;
}

/**
 * What a new IOR number does to the importer's answers. The attestation is
 * for one importer, so any edit clears it; once a complete number changes it
 * is another importer, whose status must be chosen again.
 */
export function iorNumberChange(ior: NonNullable<ABIDocumentDraft['ior']>, number: string): Partial<NonNullable<ABIDocumentDraft['ior']>> {
  if (number === ior.number) return { number };
  const previous = canonicalIorNumber(ior.number ?? '');
  const another = previous !== null && previous !== canonicalIorNumber(number);
  return {
    number,
    usIorAttested: undefined,
    ...(another && { usImporterOfRecord: undefined, ctpatStatus: undefined }),
  };
}

/**
 * The patch for the broker becoming (or ceasing to be) the importer of record,
 * or for another principal: the U.S. answer is about the principal then, so an
 * answer given for someone else never carries over.
 */
export function principalChange(ior: NonNullable<ABIDocumentDraft['ior']>, principal: string | undefined): Partial<NonNullable<ABIDocumentDraft['ior']>> {
  const previous = canonicalIorNumber(ior.principalOnPoa ?? '');
  const another = previous !== null && previous !== canonicalIorNumber(principal ?? '');
  return {
    principalOnPoa: principal,
    usIorAttested: undefined,
    ...(another && { usImporterOfRecord: undefined, ctpatStatus: undefined }),
  };
}

export function brokerAsIorChange(on: boolean): Partial<NonNullable<ABIDocumentDraft['ior']>> {
  return { brokerActingAsIor: on, principalOnPoa: undefined, usImporterOfRecord: undefined, usIorAttested: undefined, ctpatStatus: undefined };
}

const ENTRY_NUMBER_RE = /^[A-Z0-9-]{9,13}$/;
const HTS_RE = /^\d{10}$/;
export const TAXID_HINT =
  'Use an EIN (12-3456789, or 12-3456789AB with a suffix), an SSN (123-45-6789) or a CBP-assigned number (261303-12345), with the hyphens';
export const isPartyNumber = (value: string) => IMPORTER_NUMBER_RE.test(value);

/** What CBP needs about a line's maker to release the goods (SE50 to SE56); null when it is all there. */
export function manufacturerProblem(parties: Array<{ type?: string; name?: string; address?: string; city?: string; country?: string; postalCode?: string } | undefined> = []): string | null {
  const maker = parties.find((p) => p?.type === 'manufacturer' && p.name?.trim());
  if (!maker?.address?.trim() || !maker.city?.trim() || !maker.country?.trim()) return 'Add a manufacturer with its name, street, city and country';
  if (maker.country.trim().toUpperCase() === 'CN' && !/^\d{6}$/.test((maker.postalCode ?? '').replace(/\s/g, ''))) return "Add the manufacturer's 6-digit postal code. CBP requires it for China";
  return null;
}

/** The seller CBP needs to release the goods (SE30 to SE36): the first one named, as the server reads it. */
export function sellerComplete(items: Array<{ parties?: Parameters<typeof manufacturerProblem>[0] } | undefined>): boolean {
  const seller = items.flatMap((it) => it?.parties ?? []).find((p) => p?.type === 'seller' && p.name);
  return !!(seller?.name?.trim() && seller.address?.trim() && seller.city?.trim() && seller.country?.trim());
}

// ─── Step 1 — Entry & Shipment Info ───────────────────────────
export function validateStep1(d: ABIDocumentDraft): FieldErrors {
  const e: FieldErrors = {};
  if (!d.entryType) e.entryType = 'Required';
  if (!d.modeOfTransport) e.modeOfTransport = 'Required';
  if (!d.entryNumber) {
    e.entryNumber = 'Required';
  } else if (!ENTRY_NUMBER_RE.test(d.entryNumber)) {
    e.entryNumber = '9–13 chars (letters, digits, hyphens)';
  }
  if (!d.dates?.entryDate) e['dates.entryDate'] = 'Required';
  if (!d.dates?.importDate) e['dates.importDate'] = 'Required';
  if (!d.dates?.arrivalDate) e['dates.arrivalDate'] = 'Required';
  if (!d.location?.portOfEntry) {
    e['location.portOfEntry'] = 'Required';
  } else if (d.location.portOfEntry.length > 4) {
    e['location.portOfEntry'] = 'Max 4 characters';
  }
  if (!d.location?.destinationStateUS) e['location.destinationStateUS'] = 'Required';
  if (!d.firms) e.firms = 'Required';
  return e;
}

// ─── Step 2 — Importer of Record + Bond + Payment ────────────
export function validateStep2(d: ABIDocumentDraft): FieldErrors {
  const e: FieldErrors = {};
  if (!d.ior?.number) e['ior.number'] = 'Required';
  else if (!isPartyNumber(d.ior.number)) e['ior.number'] = TAXID_HINT;
  if (!d.ior?.name) e['ior.name'] = 'Required';
  // CBP foreign IOR rule: a person must choose, and a U.S. answer is attested.
  if (d.ior?.usImporterOfRecord === undefined) {
    e['ior.usImporterOfRecord'] = 'Choose U.S. or foreign importer of record';
  } else if (d.ior.usImporterOfRecord && !d.ior.usIorAttested) {
    e['ior.usIorAttested'] = 'Confirm you have checked the importer meets 19 CFR 110.2';
  }
  if (d.ior?.brokerActingAsIor && d.ior.principalOnPoa && !IMPORTER_NUMBER_RE.test(d.ior.principalOnPoa)) {
    e['ior.principalOnPoa'] = 'EIN (12-3456789), SSN (123-45-6789) or CBP-assigned (261303-12345)';
  }

  if (!d.bond?.type) e['bond.type'] = 'Required';
  if (!d.bond?.suretyCode) e['bond.suretyCode'] = 'Required';
  else if (!/^[A-Z0-9]{3}$/.test(d.bond.suretyCode)) e['bond.suretyCode'] = 'Surety codes are 3 characters';
  if (d.bond?.type === '9' && !(d.bond.stbAmount && d.bond.stbAmount > 0)) e['bond.stbAmount'] = 'Required for a single transaction bond';
  if (!d.bond?.taxId) e['bond.taxId'] = 'Required';

  if (d.payment?.typeCode === undefined || d.payment?.typeCode === null) {
    e['payment.typeCode'] = 'Required';
  }
  // Statement fields follow the payment type (CATAIR note y): none for
  // individual payment (1), a statement date for 2-8, a month for 6-8.
  const type = d.payment?.typeCode;
  const statement = type !== undefined && type !== null && type !== 1;
  if ((type === 6 || type === 7 || type === 8) && !d.payment?.periodicStatementMonth) {
    e['payment.periodicStatementMonth'] = 'Required';
  }
  if (!statement) {
    // nothing more to check
  } else if (!d.payment?.preliminaryStatementDate) {
    e['payment.preliminaryStatementDate'] = 'Required';
  } else if (
    d.dates?.entryDate &&
    d.payment.preliminaryStatementDate < d.dates.entryDate
  ) {
    e['payment.preliminaryStatementDate'] =
      'Must be on or after the Entry Date (Step 1)';
  }
  return e;
}

// ─── Step 3 — Consignee ──────────────────────────────────────
export function validateStep3(d: ABIDocumentDraft): FieldErrors {
  const e: FieldErrors = {};
  const c = d.entryConsignee;
  if (!c?.name) e['entryConsignee.name'] = 'Required';
  if (!c?.taxId) {
    e['entryConsignee.taxId'] = 'Required';
  } else if (!isPartyNumber(c.taxId)) {
    e['entryConsignee.taxId'] = TAXID_HINT;
  }
  if (!c?.address) e['entryConsignee.address'] = 'Required';
  if (!c?.city) e['entryConsignee.city'] = 'Required';
  if (!c?.state) e['entryConsignee.state'] = 'Required';
  if (!c?.postalCode) e['entryConsignee.postalCode'] = 'Required';
  if (!c?.country) e['entryConsignee.country'] = 'Required';
  return e;
}

// ─── Step 4 — Manifest (Bill + Carrier + Ports) ──────────────

/** Vessel entries need the Schedule K foreign port of lading (ACE F429)
 *  unless every invoice is exported from the US. */
export function needsForeignPortOfLading(d: ABIDocumentDraft): boolean {
  if (d.modeOfTransport !== '10' && d.modeOfTransport !== '11') return false;
  const invoices = d.manifest?.[0]?.invoices ?? [];
  return invoices.length === 0 || invoices.some((inv) => inv?.countryOfExport !== 'US');
}

/** Air entries (MOT 40 air, 41 air container) carry air waybills and an IATA carrier, not BOLs and a SCAC. */
export function isAirEntry(d: Pick<ABIDocumentDraft, 'modeOfTransport'>): boolean {
  return d.modeOfTransport === '40' || d.modeOfTransport === '41';
}

/** Master AWB: 3-character airline prefix + 8-digit serial (ACE Air AWB line). */
export const MASTER_AWB = /^(\d{3}|[A-Z]{3}|[A-Z]\d{2})\d{8}$/;
/** IATA airline code (2 characters) or ICAO code (3 letters). */
export const AIR_CARRIER = /^([A-Z0-9]{2}|[A-Z]{3})$/;

export function validateStep4(d: ABIDocumentDraft): FieldErrors {
  const e: FieldErrors = {};
  const m = d.manifest?.[0];
  const air = isAirEntry(d);
  if (!m?.bill?.type) e['bill.type'] = 'Required';
  if (!m?.bill?.mBOL) e['bill.mBOL'] = 'Required';
  else if (air && !MASTER_AWB.test(m.bill.mBOL)) e['bill.mBOL'] = 'Use the 11-character master AWB: 3-character airline prefix and 8-digit serial';
  if (!m?.bill?.hBOL) e['bill.hBOL'] = air ? 'Required (use the master AWB if there is no house AWB)' : 'Required (use Master BOL if no separate house bill)';
  // Until the carrier is typed, its own error is the one to fix.
  const { master, house } = readBills(d);
  if (master?.error && (m?.carrier?.code || m?.bill?.issuerCode)) e['bill.issuerCode'] = master.error;
  if (house?.error) e['bill.houseIssuerCode'] = house.error;
  if (!m?.carrier?.code) e['carrier.code'] = 'Required';
  else if (air && !AIR_CARRIER.test(m.carrier.code)) e['carrier.code'] = 'Use the 2-character IATA airline code';
  const vessel = vesselNameError(d);
  if (vessel) e['carrier.vesselName'] = vessel === 'long' ? 'CBP takes 20 characters. Shorten the name.' : 'Required for vessel entries';
  if (!m?.ports?.portOfUnlading) e['ports.portOfUnlading'] = 'Required';
  const lading = m?.ports?.foreignPortOfLading;
  if (lading && !/^\d{5}$/.test(lading)) e['ports.foreignPortOfLading'] = 'Use the 5-digit Schedule K code';
  else if (!lading && needsForeignPortOfLading(d)) e['ports.foreignPortOfLading'] = 'Required for vessel entries';
  if (!m?.quantity) e.quantity = 'Required';
  if (!m?.quantityUOM) {
    e.quantityUOM = 'Required';
  } else if (!isManifestUnit(m.quantityUOM)) {
    e.quantityUOM = `${m.quantityUOM} is not one of CBP's packaging codes. Choose again.`;
  }
  return e;
}

/** CTN and PLT were offered as cartons and pallets, which they are not to CBP. */
export const isManifestUnit = (code: string) => QUANTITY_UOM.some((o) => o.value === code);

/** A line in another currency than its invoice: one of them is wrong (server services/cbp/currency.ts refuses it). */
export function currencyDiffers(inv: { currency?: string } | undefined, item: { values?: { currency?: string } } | undefined): boolean {
  return !!inv?.currency && (item?.values?.currency || 'USD') !== inv.currency;
}

// ─── Step 5 — Invoices & Items ───────────────────────────────
export function validateStep5(d: ABIDocumentDraft, units: HtsUnitsByNumber = {}, releaseOnly = false): FieldErrors {
  const e: FieldErrors = {};
  const m = d.manifest?.[0];
  const invoices = m?.invoices ?? [];

  if (invoices.length === 0) {
    e.invoices = 'Add at least one invoice';
    return e;
  }

  // One seller for the whole entry; asked for on the first line. Not for Type 86, which has no certified release.
  const needsSeller = d.entryType !== '86' && !sellerComplete((d.manifest ?? []).flatMap((x) => (x?.invoices ?? []).flatMap((inv) => inv?.items ?? [])) as Parameters<typeof sellerComplete>[0]);

  invoices.forEach((inv, i) => {
    const p = `invoices.${i}`;
    if (!inv?.purchaseOrder) e[`${p}.purchaseOrder`] = 'Required';
    if (!inv?.invoiceNumber) e[`${p}.invoiceNumber`] = 'Required';
    if (!inv?.exportDate) e[`${p}.exportDate`] = 'Required';
    if (!inv?.relatedParties) e[`${p}.relatedParties`] = 'Required';
    if (!inv?.countryOfExport) e[`${p}.countryOfExport`] = 'Required';
    if (!inv?.currency) e[`${p}.currency`] = 'Required';

    const items = inv?.items ?? [];
    if (items.length === 0) {
      e[`${p}.items`] = 'Add at least one item';
    } else {
      items.forEach((it, j) => {
        const ip = `${p}.items.${j}`;
        if (!it?.sku) e[`${ip}.sku`] = 'Required';
        if (!it?.htsNumber) {
          e[`${ip}.htsNumber`] = 'Required';
        } else if (!HTS_RE.test(it.htsNumber)) {
          e[`${ip}.htsNumber`] = 'Must be 10 digits';
        }
        if (!it?.description) e[`${ip}.description`] = 'Required';
        if (!it?.origin?.country) e[`${ip}.origin.country`] = 'Required';
        if (it?.values?.totalValueOfGoods === undefined) {
          e[`${ip}.values.totalValueOfGoods`] = 'Required';
        }
        if (currencyDiffers(inv, it)) {
          e[`${ip}.values.currency`] = `The invoice is in ${inv?.currency}. Use one currency for the invoice and its lines.`;
        }
        for (const [field, message] of Object.entries(quantityErrors(it ?? {}, units[it?.htsNumber ?? '']))) e[`${ip}.${field}`] = message;
        if (!it?.weight?.gross) e[`${ip}.weight.gross`] = 'Required';
        if (it?.chargesUsd !== undefined && !(Number.isInteger(it.chargesUsd) && it.chargesUsd >= 0)) e[`${ip}.chargesUsd`] = 'Whole dollars, 0 or more';
        if (!(it?.parties?.length)) {
          e[`${ip}.parties`] = 'Add at least one party';
        } else if (!releaseOnly && (d.entryType === '01' || d.entryType === '03')
          && !it.parties.some((p) => p?.type === 'buyer' && p.taxId?.trim())) {
          // CBP's "sold to" party (ESF-134): mandatory on 01/03 lines of a summary. A release names the importer as buyer.
          e[`${ip}.parties`] = 'Add a Buyer party with its tax ID (CBP needs the "sold to" party on this entry type)';
        } else {
          const maker = manufacturerProblem(it.parties);
          if (maker) e[`${ip}.parties`] = maker;
          else if (needsSeller && i === 0 && j === 0) e[`${ip}.parties`] = 'Add a seller with its name, street, city and country. CBP needs it to release the goods';
        }
        if (d.entryType === '03') {
          (it?.adCvdCases ?? []).forEach((c, k) => {
            const cp = `${ip}.adCvdCases.${k}`;
            if (!/^[AC]-?\d{3}-?\d{3}-?\d{3}$/i.test(c.caseNumber || '')) e[`${cp}.caseNumber`] = 'Format A-570-967-000';
            if (!(c.rate > 0)) e[`${cp}.rate`] = 'Required';
            if (c.rateType === 'S' && !(c.quantity && c.quantity > 0)) e[`${cp}.quantity`] = 'Required for a specific rate';
          });
        }
      });
    }
  });

  // Type 03 is the AD/CVD entry: at least one line carries a case.
  if (d.entryType === '03') {
    const hasCase = invoices.some((inv) => (inv?.items ?? []).some((it) => (it?.adCvdCases?.length ?? 0) > 0));
    if (!hasCase) e['invoices.0.items.0.adCvdCases'] = 'Entry type 03 needs at least one AD/CVD case';
  }

  return e;
}

// ─── Step 6 is the review screen — uses validateAbiDraft from
//     ./Step6Review.tsx for its summary; nothing extra to gate Next on
//     since Step 6 already controls the Transmit button itself.
export function validateStep6(_d: ABIDocumentDraft): FieldErrors {
  return {};
}

export const STEP_VALIDATORS: Array<(d: ABIDocumentDraft, units?: HtsUnitsByNumber, releaseOnly?: boolean) => FieldErrors> = [
  validateStep1,
  validateStep2,
  validateStep3,
  validateStep4,
  validateStep5,
  validateStep6,
];

/** CBP asks for freight and insurance on lines over $1,250 of formal entries (AE usage note v). */
export function chargesExpected(entryType: string | undefined, item: { values?: { totalValueOfGoods?: number } }): boolean {
  return entryType !== '11' && (item.values?.totalValueOfGoods ?? 0) > 1250;
}
