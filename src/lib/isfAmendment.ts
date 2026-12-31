/**
 * What an ISF amendment changes. CBP replaces the whole ISF, so the server
 * merges these edits over the version on file: only fields the person really
 * changed are sent, and a cleared one is sent as empty rather than left out,
 * which would keep the old value.
 */

/** One field an amendment changes, as shown to the person sending it. Empty `to` means it is removed. */
export interface IsfChange {
  label: string;
  from: string;
  to: string;
  /** False for what we keep on the shipment but an ISF message does not carry (vessel, dates). */
  toCbp: boolean;
}

export interface IsfAmendment {
  edits: Record<string, unknown>;
  changes: IsfChange[];
  /** Fields that were emptied but that an amendment cannot remove. */
  blocked: string[];
}

type Payload = Record<string, unknown>;
type Kind = 'text' | 'date' | 'party' | 'parties' | 'commodities' | 'containers';

/**
 * Every field the wizard can change. `cbp` follows the native ISF mapper
 * (server/src/abi-engine/isf/fromFiling.ts): which filing types carry it.
 */
const FIELDS: { key: string; label: string; kind: Kind; cbp: ('ISF-10' | 'ISF-5')[] }[] = [
  { key: 'masterBol', label: 'Master bill', kind: 'text', cbp: ['ISF-10', 'ISF-5'] },
  { key: 'houseBol', label: 'House bill', kind: 'text', cbp: ['ISF-10', 'ISF-5'] },
  { key: 'houseBillScac', label: 'House bill issuer SCAC', kind: 'text', cbp: ['ISF-10', 'ISF-5'] },
  { key: 'bondType', label: 'Bond type', kind: 'text', cbp: ['ISF-10', 'ISF-5'] },
  { key: 'bondSuretyCode', label: 'Surety code', kind: 'text', cbp: ['ISF-10', 'ISF-5'] },
  { key: 'bondReferenceNumber', label: 'Bond reference number', kind: 'text', cbp: ['ISF-10', 'ISF-5'] },
  { key: 'importerName', label: 'Importer name', kind: 'text', cbp: [] },
  { key: 'importerNumber', label: 'Importer number', kind: 'text', cbp: ['ISF-10', 'ISF-5'] },
  { key: 'consigneeName', label: 'Consignee name', kind: 'text', cbp: [] },
  { key: 'consigneeNumber', label: 'Consignee number', kind: 'text', cbp: ['ISF-10'] },
  { key: 'consigneeAddress', label: 'Consignee address', kind: 'party', cbp: [] },
  { key: 'buyer', label: 'Buyer', kind: 'party', cbp: ['ISF-10'] },
  { key: 'seller', label: 'Seller', kind: 'party', cbp: ['ISF-10'] },
  { key: 'shipToParty', label: 'Ship-to party', kind: 'party', cbp: ['ISF-10', 'ISF-5'] },
  { key: 'manufacturer', label: 'Manufacturer', kind: 'parties', cbp: ['ISF-10'] },
  { key: 'consolidator', label: 'Consolidator', kind: 'party', cbp: ['ISF-10'] },
  { key: 'containerStuffingLocation', label: 'Container stuffing location', kind: 'party', cbp: ['ISF-10'] },
  { key: 'scacCode', label: 'Carrier SCAC', kind: 'text', cbp: ['ISF-10', 'ISF-5'] },
  { key: 'vesselName', label: 'Vessel', kind: 'text', cbp: [] },
  { key: 'voyageNumber', label: 'Voyage', kind: 'text', cbp: [] },
  { key: 'foreignPortOfUnlading', label: 'Port', kind: 'text', cbp: ['ISF-5'] },
  { key: 'estimatedDeparture', label: 'Est. departure date', kind: 'date', cbp: [] },
  { key: 'estimatedLading', label: 'Est. lading date', kind: 'date', cbp: [] },
  { key: 'estimatedArrival', label: 'Est. arrival date', kind: 'date', cbp: [] },
  { key: 'commodities', label: 'Commodities', kind: 'commodities', cbp: ['ISF-10', 'ISF-5'] },
  { key: 'containers', label: 'Containers', kind: 'containers', cbp: ['ISF-10', 'ISF-5'] },
];

/** Fields a saved draft can have emptied (lines and containers are cleared with an empty list). */
export const CLEARABLE_FIELDS = [...FIELDS.filter((f) => f.kind !== 'commodities' && f.kind !== 'containers').map((f) => f.key), 'clientId'];

const ISF5_FIELDS: { key: string; label: string; cbp: boolean }[] = [
  { key: 'ISFFilerName', label: 'ISF filer name', cbp: false },
  { key: 'ISFFilerNumber', label: 'ISF filer number', cbp: true },
  { key: 'bondHolderID', label: 'Bond holder ID', cbp: false },
  { key: 'USPortOfArrival', label: 'US port of arrival', cbp: false },
  { key: 'bookingPartyName', label: 'Booking party name', cbp: true },
  { key: 'bookingPartyTaxID', label: 'Booking party tax ID', cbp: false },
  { key: 'bookingPartyAddress1', label: 'Booking party address', cbp: true },
  { key: 'bookingPartyAddress2', label: 'Booking party address line 2', cbp: true },
  { key: 'bookingPartyCity', label: 'Booking party city', cbp: true },
  { key: 'bookingPartyStateOrProvince', label: 'Booking party state', cbp: true },
  { key: 'bookingPartyPostalCode', label: 'Booking party postal code', cbp: true },
  { key: 'bookingPartyCountry', label: 'Booking party country', cbp: true },
];

/** What the form calls a field, by its key. */
export const isfFieldLabel = (key: string): string | undefined => [...FIELDS, ...ISF5_FIELDS].find((f) => f.key === key)?.label;

const text = (v: unknown) => (v == null ? '' : String(v));
/** Equal as JSON, which is how it travels: an undefined key is the same as a missing one. */
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? '') === JSON.stringify(b ?? '');
const list = (v: unknown) => (Array.isArray(v) ? (v as Record<string, unknown>[]) : v ? [v as Record<string, unknown>] : []);

const party = (p: Record<string, unknown>) => [p.name, p.address1, p.address2, p.city, p.state, p.zip, p.country].map(text).filter(Boolean).join(', ');

function commodity(c: Record<string, unknown>): string {
  const weight = c.weight as { value?: number; unit?: string } | undefined;
  return [
    `${text(c.htsCode)} ${text(c.countryOfOrigin)}`.trim(),
    text(c.description),
    c.quantity != null ? `${text(c.quantity)} ${text(c.quantityUOM)}`.trim() : '',
    weight?.value != null ? `${weight.value} ${weight.unit === 'L' ? 'lb' : 'kg'}` : '',
    typeof c.manufacturerIndex === 'number' ? `manufacturer ${c.manufacturerIndex + 1}` : '',
  ].filter(Boolean).join(', ');
}

function show(kind: Kind, v: unknown): string {
  switch (kind) {
    case 'party': case 'parties': return list(v).map(party).join('; ');
    case 'commodities': return list(v).map(commodity).join('; ');
    case 'containers': return list(v).map((c) => `${text(c.number)} (${text(c.type)})`).join('; ');
    default: return text(v);
  }
}

/** The part of a commodity line an ISF carries: its HTS number and origin (SF40). */
const carried = (v: unknown) => list(v).map((c) => [c.htsCode, c.countryOfOrigin, c.manufacturerIndex]);

/**
 * @param before the version CBP holds, as the form reads it
 * @param after  the form now
 * @param storedIsf5 the stored ISF-5 details, so keys the form does not show survive
 */
export function isfAmendment(before: Payload, after: Payload, storedIsf5?: unknown): IsfAmendment {
  const type = before.filingType === 'ISF-5' ? 'ISF-5' : 'ISF-10';
  const out: IsfAmendment = { edits: {}, changes: [], blocked: [] };

  for (const f of FIELDS) {
    const was = before[f.key];
    const now = after[f.key];
    if (same(was, now)) continue;
    // The server reads an absent date or party as "no change", so these cannot be taken away.
    if (!now && f.kind !== 'text') { out.blocked.push(f.label); continue; }
    out.edits[f.key] = now ?? '';
    const from = show(f.kind, was);
    const to = show(f.kind, now);
    // Which lines a manufacturer made can change with the lines alone; the commodities say so.
    if (f.kind === 'parties' && from === to) continue;
    const toCbp = f.cbp.includes(type) && !(f.kind === 'commodities' && same(carried(was), carried(now)));
    out.changes.push({ label: f.label, from, to, toCbp });
  }

  // A lone manufacturer made every line. One stored through the API can still
  // list its old lines, and the server would refuse the new ones against them.
  if (out.edits.commodities && !out.edits.manufacturer && list(after.manufacturer).length === 1) {
    out.edits.manufacturer = after.manufacturer;
  }

  if (type === 'ISF-5') {
    const was = (before.isf5Data ?? {}) as Payload;
    const now = (after.isf5Data ?? {}) as Payload;
    const edited: Payload = {};
    for (const key of new Set([...Object.keys(was), ...Object.keys(now)])) {
      if (same(was[key], now[key])) continue;
      edited[key] = now[key] ?? '';
      const field = ISF5_FIELDS.find((f) => f.key === key);
      if (field) out.changes.push({ label: field.label, from: text(was[key]), to: text(now[key]), toCbp: field.cbp });
    }
    if (Object.keys(edited).length > 0) out.edits.isf5Data = { ...((storedIsf5 ?? {}) as Payload), ...edited };
  }
  return out;
}

/**
 * The edits of a correction that waits for approval, as the approver reads
 * them. `held` is the stored record, whose dates carry a time.
 */
export function proposedChanges(held: Payload, edits: Payload): IsfChange[] {
  const type = held.filingType === 'ISF-5' ? 'ISF-5' : 'ISF-10';
  const as = (kind: Kind, v: unknown) => (kind === 'date' ? show(kind, v).slice(0, 10) : show(kind, v));
  const changes = FIELDS.filter((f) => f.key in edits).map((f) => ({ label: f.label, from: as(f.kind, held[f.key]), to: as(f.kind, edits[f.key]), toCbp: f.cbp.includes(type) }));
  const was = (held.isf5Data ?? {}) as Payload;
  const now = (edits.isf5Data ?? {}) as Payload;
  return [...changes, ...ISF5_FIELDS.filter((f) => f.key in now).map((f) => ({ label: f.label, from: text(was[f.key]), to: text(now[f.key]), toCbp: f.cbp }))].filter((c) => c.from !== c.to);
}
