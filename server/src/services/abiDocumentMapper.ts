import type { AbiDocument, Prisma } from '@prisma/client';
import { canonicalImporterNumber } from '../abi-engine/records/importerNumber.js';
import { partyField } from './customscity/helpers.js';
import {
  abiDocumentBodySchema,
  type ABIDocumentBody,
} from '../schemas/abiDocument.js';
import type {
  CCABICreateDocumentPayload,
  CCABISendPayload,
} from './customscity.js';

/**
 * Wrap the stored ABI document payload in the CC envelope expected by
 * `POST /api/abi/documents`:
 *   { type: 'abi', version: '2.1', body: [<payload>] }
 *
 * The payload is validated against `abiDocumentBodySchema` — this runs at
 * transmit time (the wizard saves partial drafts, so draft-time writes use
 * the deep-partial schema instead).
 *
 * Throws a ZodError if the payload is not a complete, valid ABI body.
 */
/**
 * Normalise an ABI entry number into the canonical CC form `XXX-NNNNNNN-N`
 * (3-letter filer code, 7-digit sequence, 1-digit check digit, 13 chars
 * total with hyphens). CC's DELETE endpoint accepts either hyphenated or
 * un-hyphenated, but `/api/abi/send` only finds entries by the canonical
 * hyphenated form. We therefore canonicalise on both create AND send so
 * the value CC stores matches the value we look up by.
 *
 * Falls back to the stripped uppercase value when the input doesn't match
 * the standard 11-char shape (defensive — Zod already enforces the format
 * before we reach this point).
 */
export function canonicaliseEntryNumber(s: string): string {
  const stripped = s.replace(/-/g, '').toUpperCase();
  if (/^[A-Z0-9]{11}$/.test(stripped)) {
    return `${stripped.slice(0, 3)}-${stripped.slice(3, 10)}-${stripped.slice(10, 11)}`;
  }
  return stripped;
}

/** True when any line carries data only the native engine can file:
 *  Chapter 99 numbers, a trade program claim, AD/CVD cases, a second quantity,
 *  a foreign currency, or a unit code shorter than the gateway's 3 letters. */
export function hasNativeOnlyData(body: ABIDocumentBody): boolean {
  // A foreign currency needs CBP's certified rate, which only the native path applies.
  const foreign = (currency: string) => currency.toUpperCase() !== 'USD';
  return body.manifest.some((m) =>
    m.quantityUOM.length < 3 ||
    m.invoices.some((inv) =>
      foreign(inv.currency) ||
      inv.items.some((it) => foreign(it.values.currency) || (it.additionalHtsNumbers?.length ?? 0) > 0 || !!it.spiClaimCode || (it.adCvdCases?.length ?? 0) > 0 || !!it.quantity2 || it.chargesUsd !== undefined || (it.pga?.length ?? 0) > 0)
    )
  );
}

export function mapABIDocumentToCC(
  doc: { payload: Prisma.JsonValue }
): CCABICreateDocumentPayload {
  const parsed: ABIDocumentBody = abiDocumentBodySchema.parse(doc.payload);
  if (hasNativeOnlyData(parsed)) {
    throw new Error('The CustomsCity fallback cannot carry Chapter 99, trade program or AD/CVD claims, a second quantity, freight charges, a foreign currency, a two-letter unit code or agency (PGA) data.');
  }
  // CC's item schema has none of these fields: never forward them (audit MHT-06).
  const body: ABIDocumentBody = {
    ...parsed,
    manifest: parsed.manifest.map(({ bill: { issuerCode: _issuer, houseIssuerCode: _houseIssuer, ...bill }, carrier: { vesselName: _vessel, ...carrier }, ...m }) => ({
      ...m,
      bill,
      carrier,
      invoices: m.invoices.map((inv) => ({
        ...inv,
        exchangeRate: inv.exchangeRate ?? 1,
        items: inv.items.map(({ additionalHtsNumbers: _ch99, adCvdCases: _adcvd, spiClaimCode: _spi, quantity2: _q2, chargesUsd: _charges, pga: _pga, ...item }) => ({
          ...item,
          values: { ...item.values, exchangeRate: item.values.exchangeRate ?? 1 },
        })),
      })),
    })),
  };

  const normalised: ABIDocumentBody = {
    ...body,
    entryNumber: canonicaliseEntryNumber(body.entryNumber),
  };

  return {
    type: 'abi',
    version: '2.1',
    body: [normalised],
  };
}

/**
 * Build the `POST /api/abi/send` body. The CC action + application are derived
 * from the entry type:
 *   - 01 (consumption) / 11 (informal): `entry-summary-cargo-release` — these
 *     carry a formal entry summary (7501).
 *   - 86 (de minimis, Section 321): `cargo-release` only — there is no entry
 *     summary, so an `add` becomes `add-cargo-release`.
 *
 * Requires `doc.mbolNumber` and `doc.entryNumber` — callers must have
 * already denormalised those from the payload before invoking this.
 */
export function buildSendPayload(
  doc: Pick<AbiDocument, 'mbolNumber' | 'entryNumber' | 'entryType'>,
  action: CCABISendPayload['action']
): CCABISendPayload {
  if (!doc.mbolNumber) {
    throw new Error('Cannot build ABI send payload: missing MBOL number');
  }
  if (!doc.entryNumber) {
    throw new Error('Cannot build ABI send payload: missing entry number');
  }

  // Type 86 is release-only (no entry summary). Map the generic `add` intent to
  // the cargo-release-specific action + application; other types keep the
  // combined entry-summary + cargo-release transmission.
  const isType86 = doc.entryType === '86';
  const application: CCABISendPayload['application'] = isType86
    ? 'cargo-release'
    : 'entry-summary-cargo-release';
  const resolvedAction: CCABISendPayload['action'] =
    isType86 && action === 'add' ? 'add-cargo-release' : action;

  return {
    type: 'abi',
    action: resolvedAction,
    application,
    MBOLNumber: doc.mbolNumber,
    // Canonical hyphenated form so CC's send-time lookup finds the entry
    // we created. Storage normalises both ways but lookup is exact.
    entryNumber: [canonicaliseEntryNumber(doc.entryNumber)],
  };
}

/**
 * Extract shipment-level fields from a completed ManifestQuery response
 * into a draft-shaped partial that the wizard can pre-fill.
 *
 * The `response.data.response[0]` item follows the CCManifestResponseItem
 * shape; the first child house (if present) supplies HBOL / port details.
 *
 * Dates from CC come through as YYYYMMDD strings already; we pass them
 * through unchanged (ABI uses YYYYMMDD strings, unlike ISF which uses ints).
 */
type DraftParty = { type: 'manufacturer' | 'seller' | 'buyer' } & Record<string, string>;

/** An ISF party as an invoice-line party; only what the ISF holds. The
 *  address is the street line alone: the manufacturer ID is derived from it. */
function lineParty(type: DraftParty['type'], party: unknown): DraftParty | null {
  const name = partyField(party, 'name');
  if (!name) return null;
  const fields = {
    name,
    address: partyField(party, 'address1'),
    city: partyField(party, 'city'),
    state: partyField(party, 'state'),
    postalCode: partyField(party, 'zip'),
    country: partyField(party, 'country').toUpperCase(),
  };
  return { type, ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v)) };
}

/** One invoice holding a line per ISF commodity, or none. */
function invoicesFromFiling(filing: any): unknown[] | undefined {
  const commodities: any[] = Array.isArray(filing.commodities) ? filing.commodities : [];
  if (commodities.length === 0) return undefined;
  const manufacturers: unknown[] = Array.isArray(filing.manufacturer) ? filing.manufacturer : [filing.manufacturer];
  const items = commodities.map((c) => {
    // With several manufacturers, only the ISF's own link says who made this line.
    const maker = manufacturers.length === 1 ? manufacturers[0] : manufacturers[c?.manufacturerIndex];
    return {
      htsNumber: String(c?.htsCode ?? '').replace(/\D/g, ''),
      description: c?.description ?? '',
      origin: { country: String(c?.countryOfOrigin ?? '').toUpperCase() },
      values: { currency: 'USD' },
      parties: [lineParty('manufacturer', maker), lineParty('seller', filing.seller), lineParty('buyer', filing.buyer)].filter((p) => p !== null),
    };
  });
  return [{ currency: 'USD', items }];
}

/** With CBP's hyphens when it is a number CBP knows, else as typed. */
const partyNumber = (raw: string | null | undefined) => canonicalImporterNumber(raw ?? '')?.number ?? raw ?? '';

/**
 * Pre-fill an ABI draft from an existing ISF Filing record. Pulls IOR,
 * consignee, master/house BOL and its issuer, carrier (SCAC), vessel, bond type,
 * estimated arrival date, U.S. port of unlading, vessel transport mode when the
 * ISF lists containers, and one invoice line per ISF commodity (HTS,
 * country, description, manufacturer, seller, buyer). Bond type is translated from the ISF enum
 * ("continuous" | "single") to the ABI enum ("8" | "9"). Fields the user
 * still has to fill: bond.taxId, payment, firms, location.portOfEntry,
 * destinationStateUS, dates.entryDate / importDate, the foreign port of lading,
 * quantity / quantityUOM, the invoice's own details, each line's value,
 * quantities and weight (the ISF's are estimates), and the filer-assigned
 * entryNumber.
 */
export function prefillFromFiling(filing: any): Partial<ABIDocumentBody> {
  const prefill: Partial<ABIDocumentBody> = {};

  if (filing.importerName || filing.importerNumber) {
    prefill.ior = {
      number: partyNumber(filing.importerNumber),
      name: filing.importerName ?? '',
    };
  }

  // ISF stores consigneeAddress as { address1, address2, city, state, zip, country };
  // older rows use street or address (partyField reads them all).
  const ca = filing.consigneeAddress as any;
  if (filing.consigneeName || ca) {
    prefill.entryConsignee = {
      name: filing.consigneeName ?? '',
      taxId: partyNumber(filing.consigneeNumber),
      address: [partyField(ca, 'address1'), partyField(ca, 'address2')].filter(Boolean).join(', '),
      city: ca?.city ?? '',
      state: ca?.state ?? '',
      postalCode: ca?.zip ?? ca?.postalCode ?? '',
      country: ca?.country ?? 'US',
    };
  }

  const manifestEntry: any = {};
  if (filing.masterBol || filing.houseBol) {
    const mBOL = filing.masterBol ?? '';
    // CC requires hBOL non-empty. Convention for non-consolidated
    // shipments: hBOL = mBOL.
    const hBOL = filing.houseBol || mBOL;
    manifestEntry.bill = {
      type: filing.houseBol ? 'H' : 'M',
      mBOL,
      hBOL,
      groupBOL: 'N',
      ...(filing.houseBol && /^[A-Z]{4}$/.test(filing.houseBillScac ?? '') && { houseIssuerCode: filing.houseBillScac }),
    };
  }
  if (filing.scacCode || filing.vesselName) {
    manifestEntry.carrier = {
      ...(filing.scacCode && { code: filing.scacCode }),
      ...(filing.vesselName && { vesselName: filing.vesselName }),
    };
  }
  // Despite its name, the ISF's U.S. port of arrival (4-digit CBP code).
  if (/^\d{4}$/.test(filing.foreignPortOfUnlading ?? '')) {
    manifestEntry.ports = { portOfUnlading: filing.foreignPortOfUnlading };
  }
  // An ISF is always vessel cargo; only a listed container says it is containerized (11).
  if (Array.isArray(filing.containers) && filing.containers.some((c: any) => c?.number)) {
    prefill.modeOfTransport = '11';
  }
  const invoices = invoicesFromFiling(filing);
  if (invoices) manifestEntry.invoices = invoices;
  if (Object.keys(manifestEntry).length > 0) {
    prefill.manifest = [manifestEntry];
  }

  // ISF bondType uses words; ABI uses CBP codes.
  if (filing.bondType === 'continuous') {
    prefill.bond = { type: '8', taxId: partyNumber(filing.importerNumber) } as any;
  } else if (filing.bondType === 'single') {
    prefill.bond = { type: '9', taxId: partyNumber(filing.importerNumber) } as any;
  }

  if (filing.estimatedArrival) {
    const d = new Date(filing.estimatedArrival);
    const ymd = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
    if (/^\d{8}$/.test(ymd)) {
      prefill.dates = { arrivalDate: ymd } as any;
    }
  }

  return prefill;
}

export function prefillFromManifestQuery(
  manifestQuery: { response: Prisma.JsonValue }
): Partial<ABIDocumentBody> {
  const resp = manifestQuery.response as any;
  const item = resp?.data?.response?.[0];
  if (!item) return {};

  const firstHouse = Array.isArray(item.houses) ? item.houses[0] : undefined;

  const mBOL: string | undefined =
    item.masterBOLNumber ?? resp?.data?.masterBOLNumber ?? item.awbNumber;
  const hBOL: string | undefined =
    firstHouse?.hawbNumber ?? firstHouse?.awbNumber;
  const carrierCode: string | undefined = item.carrierCode ?? item.importingCarrierCode;
  const portOfUnlading: string | undefined =
    item.manifestedPortOfUnlading ?? firstHouse?.manifestedPort ?? item.actualPortOcean;
  const arrivalDate: string | undefined =
    item.scheduledArrivalDate ?? firstHouse?.scheduledArrivalDate ?? item.wr1DateOfArrival;

  const prefill: Partial<ABIDocumentBody> = {};

  // Shipment-level manifest block (single entry)
  const manifestEntry: any = {};
  if (mBOL || hBOL) {
    const masterBol = mBOL ?? '';
    // CC requires hBOL non-empty. For master-only shipments use mBOL.
    const houseBol = hBOL || masterBol;
    manifestEntry.bill = {
      type: hBOL ? 'H' : 'M',
      mBOL: masterBol,
      hBOL: houseBol,
      groupBOL: 'N',
    };
  }
  if (carrierCode) {
    manifestEntry.carrier = { code: carrierCode };
  }
  if (portOfUnlading) {
    manifestEntry.ports = { portOfUnlading };
  }

  if (Object.keys(manifestEntry).length > 0) {
    prefill.manifest = [manifestEntry];
  }

  if (arrivalDate && /^\d{8}$/.test(arrivalDate)) {
    prefill.dates = { arrivalDate } as any;
  }

  return prefill;
}

// ─── Shared payload helpers ────────────────────────────────
// Pure transforms used by the ABI write services + routes. Moved here from
// routes/abiDocuments.ts so the create/send services can share them.

/** Flatten a CC create/send error response into a human-readable message. */
export function extractCCErrorMessage(
  body: any,
  httpStatus: number,
  step: 'create' | 'send',
): string {
  const stepLabel = step === 'create' ? 'Create document' : 'Transmit';

  // 422 with a structured `errors` map → flatten into a list.
  if (body && typeof body.errors === 'object' && body.errors !== null) {
    const flattened: string[] = [];
    for (const [entryKey, entryErrs] of Object.entries(body.errors as Record<string, any>)) {
      if (Array.isArray(entryErrs?.entry)) {
        flattened.push(...(entryErrs.entry as string[]).map((m) => `${entryKey}: ${m}`));
      }
      if (entryErrs?.manifests && typeof entryErrs.manifests === 'object') {
        for (const [manifestKey, manifestMsgs] of Object.entries(entryErrs.manifests as Record<string, any>)) {
          if (Array.isArray(manifestMsgs)) {
            flattened.push(...(manifestMsgs as string[]).map((m) => `${manifestKey}: ${m}`));
          }
        }
      }
    }
    if (flattened.length > 0) {
      return `${stepLabel} rejected (${httpStatus}): ${flattened.join('; ')}`;
    }
  }

  // Generic message field (500s, 400s without structured errors).
  if (typeof body?.message === 'string' && body.message.trim()) {
    return `${stepLabel} failed (${httpStatus}): ${body.message}`;
  }

  return `${stepLabel} failed (${httpStatus})`;
}

/** Derive the denormalized columns (entry/MBOL/IOR/ports/dates) from a payload. */
export function extractDenormFromPayload(payload: any): {
  entryType: string;
  modeOfTransport: string;
  entryNumber: string | null;
  mbolNumber: string | null;
  hbolNumber: string | null;
  iorNumber: string | null;
  iorName: string | null;
  iorUsStatus: 'US' | 'FOREIGN' | null;
  consigneeName: string | null;
  portOfEntry: string | null;
  destinationStateUS: string | null;
  entryDate: string | null;
  importDate: string | null;
  arrivalDate: string | null;
} {
  const p = payload ?? {};
  const firstManifest = Array.isArray(p.manifest) ? p.manifest[0] : undefined;

  // Drafts are saved half-typed: a column takes a value only once it is whole.
  const whole = (v: unknown, shape: RegExp): string | null => (typeof v === 'string' && shape.test(v) ? v : null);
  const text = (v: unknown, max: number): string | null => (typeof v === 'string' && v ? v.slice(0, max) : null);
  const date = (v: unknown) => whole(v, /^\d{8}$/);

  // Filer-assigned entry number. Stored hyphen-stripped so the DELETE
  // endpoint's auto-normalisation matches our denorm column. The column is
  // unique, so a partial number must never claim it.
  const entryNumber = whole(typeof p.entryNumber === 'string' ? p.entryNumber.replace(/-/g, '').toUpperCase() : null, /^[A-Z0-9]{11}$/);

  return {
    entryType: whole(p.entryType, /^\d{2}$/) ?? '01',
    modeOfTransport: whole(p.modeOfTransport, /^\d{2}$/) ?? '', // unset on drafts; required before transmit
    entryNumber,
    mbolNumber: text(firstManifest?.bill?.mBOL, 100),
    hbolNumber: text(firstManifest?.bill?.hBOL, 100),
    iorNumber: text(p.ior?.number, 100),
    iorName: text(p.ior?.name, 255),
    iorUsStatus: p.ior?.usImporterOfRecord === true ? 'US' : p.ior?.usImporterOfRecord === false ? 'FOREIGN' : null,
    consigneeName: text(p.entryConsignee?.name, 255),
    portOfEntry: whole(p.location?.portOfEntry, /^\d{4}$/),
    destinationStateUS: whole(p.location?.destinationStateUS, /^[A-Z]{2}$/),
    entryDate: date(p.dates?.entryDate),
    importDate: date(p.dates?.importDate),
    arrivalDate: date(p.dates?.arrivalDate),
  };
}
