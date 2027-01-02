/**
 * v1 → v2 payload migrator.
 *
 * v1 (AbiDocumentBody, services/abi/types.ts) mirrors the CustomsCity API:
 * it lacks duty amounts, fee/grand totals, manufacturer MIDs, and most
 * CATAIR conditionals. The migrator maps everything v1 can express and
 * leaves the rest absent — a migrated document validates as v2 but still
 * needs enrichment (duty engine, MID derivation) before it can be built
 * into a native filing. Unmappable values throw rather than degrade
 * silently.
 */
import { wireText } from './wireText.js';
import { RecordCodecError, notEnglish, type CodecIssue } from '../records/codec.js';
import type { AbiDocumentBody, AbiItem, AbiInvoice } from '../../services/abi/types.js';
import { parseAbiPayloadV2, type AbiPayloadV2, type EntrySummaryV2, type LineV2 } from './schemaV2.js';
import { deriveMid } from './mid.js';
import { orderCh99 } from './ch99.js';
import { isVessel, wireBills } from './bills.js';
import { iorDeclarationFrom } from './iorDeclaration.js';
import { lineQuantities, type HtsUnitsMap, type LineQuantities } from '../refdata/htsUnits.js';

function fail(field: string, message: string): never {
  const issue: CodecIssue = { record: 'PayloadV1', field, message };
  throw new RecordCodecError([issue]);
}

/** Split a v1 entry number (ABC-1234567-8 or ABC12345678) into filer + 8-char number. */
export function splitV1EntryNumber(raw: string): { filerCode: string; entryNumber: string } {
  const flat = raw.replace(/-/g, '').toUpperCase();
  if (!/^[A-Z0-9]{3}\d{8}$/.test(flat)) {
    fail('entryNumber', `cannot split '${raw}' into filer code + 8-char entry number`);
  }
  return { filerCode: flat.slice(0, 3), entryNumber: flat.slice(3) };
}

/** How strictly to migrate: pricing tolerates gaps a transmission must not have. */
/** Codes the wizard once offered as cartons, pallets, drums and sets. CBP reads
 *  CTN as a content ton. The wizard's list (src/data/abiEnums.ts) dropped them. */
const NOT_PACKAGES = new Set(['CTN', 'PLT', 'DRM', 'SET']);

export interface MigrateOptions {
  /** The tariff units for the document's HTS numbers (refdata/htsUnits.ts). */
  units?: HtsUnitsMap;
  /** For a transmission: every line reports exactly the units its tariff asks
   *  for, and a vessel entry names its vessel and each bill's issuer. All problems come back at once. */
  strict?: boolean;
}

function toKilograms(gross: string, uom: string): number | undefined {
  const value = Number(gross);
  if (!Number.isFinite(value) || value <= 0) return undefined;
  return uom === 'L' ? Math.round(value * 0.453592) : Math.round(value);
}

/** The manufacturer ID an entry sends. The 7501 copy prints the same one. */
export function manufacturerMid(party: AbiItem['parties'][number], origin: string | undefined): string {
  // The ID keeps only A-Z and 0-9, so it would drop these letters without a word.
  for (const field of ['name', 'address', 'city'] as const) {
    const problem = notEnglish(wireText(party[field]));
    if (problem) fail(`manufacturer.${field}`, `Manufacturer: ${problem}`);
  }
  return deriveMid({
    // The text SE50 sends: CBP matches the two (ESF-89).
    name: wireText(party.name),
    address: wireText(party.address),
    city: wireText(party.city),
    countryCode: (party.country || origin || '').toUpperCase(),
    stateOrProvince: party.state,
  });
}

function migrateItem(item: AbiItem, invoice: AbiInvoice, quantities: LineQuantities['quantities'], foreignPortOfLading?: string): LineV2 {
  const parties: LineV2['parties'] = [];
  for (const party of item.parties) {
    if (party.type === 'buyer' && party.taxId) parties.push({ type: 'S', identifier: party.taxId });
    if (party.type === 'shipTo' && party.taxId) parties.push({ type: 'C', identifier: party.taxId });
    // Manufacturer: derive the MID (Directive 3500-13) from name+address.
    // ACE remains the authority — the $I application verifies/corrects a
    // derived MID once connected.
    if (party.type === 'manufacturer' && party.name) {
      parties.push({ type: 'M', identifier: manufacturerMid(party, item.origin.country) });
    }
  }
  return {
    sku: item.sku || undefined,
    countryOfOrigin: item.origin.country,
    countryOfExport: invoice.countryOfExport || undefined,
    dateOfExportation: invoice.exportDate || undefined,
    relatedPartyIndicator: invoice.relatedParties,
    // The engine prices the claim from the HTS Special column and applies
    // the program's MPF exemption (duty/engine.ts, fees.ts).
    spiClaimCode: item.spiClaimCode || undefined,
    adCvdCases: item.adCvdCases?.length ? item.adCvdCases.map((c) => adCvdCase(c, item)) : undefined,
    foreignPortOfLading: foreignPortOfLading || undefined,
    chargesDollars: item.chargesUsd,
    grossWeightKg: toKilograms(item.weight.gross, item.weight.uom),
    descriptions: wireText(item.description) ? [wireText(item.description).slice(0, 70)] : undefined,
    parties: parties.length > 0 ? parties : undefined,
    tariffs: buildTariffs(item, quantities),
  };
}

/**
 * An AD/CVD case for the 53-record with its estimated deposit (usage note
 * ff): ad valorem on the line's entered value, specific on the case
 * quantity. CERT 043: $68,707 x 3.80% = 2,610.87.
 */
function adCvdCase(c: NonNullable<AbiItem['adCvdCases']>[number], item: AbiItem): NonNullable<LineV2['adCvdCases']>[number] {
  const valueDollars = Math.round(item.values.totalValueOfGoods);
  const rateHundredths = Math.round(c.rate * 100);
  if (c.rateType === 'S' && c.quantity === undefined) fail('adCvdCases.quantity', 'a specific AD/CVD rate needs the quantity');
  return {
    caseNumber: c.caseNumber.replace(/-/g, '').toUpperCase(),
    bondCashClaimCode: c.bondOrCash,
    depositRateHundredths: rateHundredths,
    rateTypeQualifier: c.rateType,
    valueOfGoodsDollars: valueDollars,
    ...(c.rateType === 'S' && { quantityTenThousandths: Math.round(c.quantity! * 10_000) }),
    dutyCents:
      c.rateType === 'A'
        ? Math.round((valueDollars * rateHundredths) / 100)
        : Math.round(c.quantity! * rateHundredths),
  };
}

/**
 * Build a line's tariff list: ch.99 overlays first, in CBP's program order
 * and deduplicated (ch99.ts), then the base ch.1-97 classification.
 *
 * Value and quantity belong to the base. Each overlay is reported the way
 * CERT accepted it: 8 digits, value 0, and no unit or quantity (a UOM on a
 * zero-reporting-unit tariff draws F441/F442). The duty engine prices each
 * overlay on the base value from its USITC rate text, and zeroes the base
 * when the heading replaces column 1. dutyCents is deliberately absent.
 */
function buildTariffs(
  item: AbiItem,
  [first, second]: LineQuantities['quantities']
): LineV2['tariffs'] {
  const base = {
    htsNumber: item.htsNumber.replace(/\./g, ''),
    valueDollars: Math.round(item.values.totalValueOfGoods),
    uomCode1: first?.code,
    quantity1Hundredths: first?.hundredths,
    ...(second && { uomCode2: second.code, quantity2Hundredths: second.hundredths }),
  };
  const overlays = orderCh99(item.additionalHtsNumbers ?? []).map((htsNumber) => ({ htsNumber, valueDollars: 0 }));
  return [...overlays, base];
}

/** Every base HTS number on a document, for looking its units up. */
export function htsNumbersOf(v1: AbiDocumentBody): string[] {
  return v1.manifest.flatMap((m) => m.invoices.flatMap((inv) => inv.items.map((it) => it.htsNumber)));
}

/** Migrate a v1 CustomsCity-shaped payload to schema v2. Throws on unmappable data. */
export function migrateV1ToV2(v1: AbiDocumentBody, options: MigrateOptions = {}): AbiPayloadV2 {
  const { filerCode, entryNumber } = splitV1EntryNumber(v1.entryNumber);
  const firstManifest = v1.manifest[0];

  const problemsFound: CodecIssue[] = [];
  let lineNumber = 0;
  const lines = v1.manifest.flatMap((m) =>
    m.invoices.flatMap((inv) =>
      inv.items.map((item) => {
        lineNumber += 1;
        const { quantities, problems } = lineQuantities(item, options.units?.get(item.htsNumber.replace(/\D/g, '')) ?? null);
        for (const p of problems) problemsFound.push({ record: 'Entry', field: `lines[${lineNumber - 1}].quantity`, message: `Line ${lineNumber}: ${p}` });
        return migrateItem(item, inv, quantities, m.ports.foreignPortOfLading);
      })
    )
  );
  const billsByManifest = v1.manifest.map((m) => {
    const { bills, problems } = wireBills(m, v1.modeOfTransport);
    for (const p of problems) problemsFound.push({ record: 'Entry', field: 'manifest.bill', message: p });
    return bills;
  });
  // Mandatory for vessel shipments, "supplied by the Carrier" (ESF-148).
  const vesselName = isVessel(v1.modeOfTransport) ? firstManifest?.carrier.vesselName?.trim() || undefined : undefined;
  if (isVessel(v1.modeOfTransport) && !vesselName) {
    problemsFound.push({ record: 'Entry', field: 'manifest.carrier.vesselName', message: 'CBP needs the vessel name for a vessel entry. Fill it in on the Manifest step.' });
  }
  v1.manifest.forEach((m) => {
    if (NOT_PACKAGES.has(m.quantityUOM)) {
      problemsFound.push({ record: 'Entry', field: 'manifest.quantityUOM', message: `${m.quantityUOM} is not one of CBP's packaging codes. Choose the packaging unit again on the Manifest step.` });
    }
  });
  if (options.strict && problemsFound.length > 0) throw new RecordCodecError(problemsFound);
  if (lines.length === 0) fail('manifest.invoices.items', 'v1 document has no line items to migrate');

  const bondType = v1.bond.type === '8' || v1.bond.type === '9' ? v1.bond.type : undefined;
  if (v1.bond.suretyCode && !bondType) {
    fail('bond.type', `unmappable bond type '${v1.bond.type}' (expected 8 or 9)`);
  }

  const paymentTypeCode = String(v1.payment.typeCode);
  if (!['1', '2', '3', '5', '6', '7', '8'].includes(paymentTypeCode)) {
    fail('payment.typeCode', `unmappable payment type '${v1.payment.typeCode}'`);
  }

  const entrySummary: EntrySummaryV2 = {
    filerCode,
    entryNumber,
    districtPortOfEntry: v1.location.portOfEntry,
    entryTypeCode: v1.entryType,
    motCode: v1.modeOfTransport || undefined,
    dates: {
      estimatedEntry: v1.dates.entryDate || undefined,
      importation: v1.dates.importDate || undefined,
      estimatedArrival: v1.dates.arrivalDate || undefined,
    },
    importerOfRecord: { number: v1.ior.number, name: v1.ior.name || undefined },
    iorDeclaration: iorDeclarationFrom(v1.ior),
    consigneeNumber: v1.entryConsignee.taxId || undefined,
    usStateOfDestination: v1.location.destinationStateUS || undefined,
    bonds: bondType
      ? [
          {
            bondTypeCode: bondType,
            designationTypeCode: 'B',
            suretyCompanyCode: v1.bond.suretyCode,
            ...(bondType === '9' && v1.bond.stbAmount ? { stbAmountDollars: v1.bond.stbAmount } : {}),
          },
        ]
      : undefined,
    payment: {
      typeCode: paymentTypeCode as '1' | '2' | '3' | '5' | '6' | '7' | '8',
      preliminaryStatementPrintDate: v1.payment.preliminaryStatementDate || undefined,
      periodicStatementMonth: v1.payment.periodicStatementMonth || undefined,
      statementClientBranchId: v1.payment.statementBranch || undefined,
    },
    cargo: {
      carrierCode: firstManifest?.carrier.code || undefined,
      conveyanceName: vesselName,
      districtPortOfUnlading: firstManifest?.ports.portOfUnlading || undefined,
      locationOfGoodsCode: v1.firms || undefined,
    },
    manifests: v1.manifest.map((m, i) => {
      const quantity = Number(m.quantity);
      if (!Number.isInteger(quantity) || quantity <= 0) {
        fail('manifest.quantity', `unmappable manifested quantity '${m.quantity}'`);
      }
      return { manifestedQuantity: quantity, uomCode: m.quantityUOM || 'PCS', bills: billsByManifest[i] };
    }),
    lines,
    // grandTotals / feeTotals deliberately absent — enrichment fills them.
  };

  const payload: AbiPayloadV2 = {
    schemaVersion: 2,
    entrySummary,
    commercial: {
      consignee: {
        name: v1.entryConsignee.name || undefined,
        taxId: v1.entryConsignee.taxId || undefined,
        address: v1.entryConsignee.address || undefined,
        city: v1.entryConsignee.city || undefined,
        state: v1.entryConsignee.state || undefined,
        postalCode: v1.entryConsignee.postalCode || undefined,
        country: v1.entryConsignee.country || undefined,
      },
      invoices: v1.manifest.flatMap((m) =>
        m.invoices.map((inv) => ({
          invoiceNumber: inv.invoiceNumber || undefined,
          purchaseOrder: inv.purchaseOrder || undefined,
          exportDate: inv.exportDate || undefined,
          currency: inv.currency || undefined,
          exchangeRate: inv.exchangeRate,
          relatedParties: inv.relatedParties,
          itemSkus: inv.items.map((i) => i.sku).filter(Boolean),
        }))
      ),
    },
  };

  // Validate the result so a bad migration throws here, not at build time.
  return parseAbiPayloadV2(payload);
}
