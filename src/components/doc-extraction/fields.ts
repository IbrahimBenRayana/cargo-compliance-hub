/**
 * Document extraction: how a proposed field is named, grouped and explained
 * to the user. Every sentence shown in the review step is written here from
 * a fixed code; nothing the model wrote is ever displayed as prose.
 */
import type { ExtractionCandidate, ExtractionDocument, ExtractionField, ReasonCode } from '@/types/extraction';

export const GROUPS = ['Filing info', 'IOR and consignee', 'Booking party', 'Trade parties', 'Transport', 'Cargo'] as const;
export type Group = (typeof GROUPS)[number];

export interface FieldMeta {
  group: Group;
  /** Sub-heading inside the group ("Seller", "Line 3"), when the field belongs to one. */
  section?: string;
  label: string;
  /** The longest value the ISF form takes here. */
  maxLength?: number;
}

const PARTY_PARTS: Record<string, { label: string; maxLength?: number }> = {
  name: { label: 'Company / Name', maxLength: 35 },
  address1: { label: 'Address Line 1', maxLength: 35 },
  address2: { label: 'Address Line 2', maxLength: 35 },
  city: { label: 'City', maxLength: 35 },
  state: { label: 'State', maxLength: 4 },
  zip: { label: 'Postal Code', maxLength: 10 },
  country: { label: 'Country' },
};

const PARTIES: Record<string, string> = {
  seller: 'Seller', buyer: 'Buyer', shipToParty: 'Ship-To Party', manufacturer: 'Manufacturer / Supplier',
  consolidator: 'Consolidator', containerStuffingLocation: 'Container Stuffing Location',
};

const SCALARS: Record<string, FieldMeta> = {
  houseBol: { group: 'Filing info', label: 'House Bill of Lading', maxLength: 50 },
  masterBol: { group: 'Filing info', label: 'Master Bill of Lading', maxLength: 50 },
  scacCode: { group: 'Filing info', label: 'SCAC Code', maxLength: 4 },
  houseBillScac: { group: 'Filing info', label: 'House bill SCAC', maxLength: 4 },
  importerName: { group: 'IOR and consignee', label: 'Importer Name', maxLength: 35 },
  consigneeName: { group: 'IOR and consignee', label: 'Consignee Name', maxLength: 35 },
  vesselName: { group: 'Transport', label: 'Vessel Name', maxLength: 35 },
  voyageNumber: { group: 'Transport', label: 'Voyage Number', maxLength: 20 },
  foreignPortOfUnlading: { group: 'Transport', label: 'US Port of Arrival' },
  estimatedDeparture: { group: 'Transport', label: 'Est. Departure Date' },
  estimatedLading: { group: 'Transport', label: 'Est. Lading Date' },
  estimatedArrival: { group: 'Transport', label: 'Est. Arrival Date' },
};

const LINE_FIELDS: Record<string, { label: string; maxLength?: number }> = {
  htsCode: { label: 'HTS Code' }, countryOfOrigin: { label: 'Country of Origin' }, description: { label: 'Description', maxLength: 45 },
  quantity: { label: 'Quantity' }, quantityUOM: { label: 'Quantity Unit' }, weight: { label: 'Weight' }, weightUOM: { label: 'Weight Unit' },
  manufacturerIndex: { label: 'Manufacturer' },
};

const BOOKING: Record<string, string> = {
  bookingPartyName: 'Booking Party Name', bookingPartyAddress1: 'Address Line 1', bookingPartyAddress2: 'Address Line 2',
  bookingPartyCity: 'City', bookingPartyStateOrProvince: 'State or Province', bookingPartyPostalCode: 'Postal Code', bookingPartyCountry: 'Country',
};
const BOOKING_MAX: Record<string, number> = {
  bookingPartyName: 35, bookingPartyAddress1: 35, bookingPartyAddress2: 35, bookingPartyCity: 35, bookingPartyStateOrProvince: 4, bookingPartyPostalCode: 10,
};

const words = (key: string) => key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase());

/**
 * Where a proposed field belongs in the wizard and what the form calls it.
 * The lengths are the wizard's own input limits (ShipmentWizard.tsx): a value
 * over one cannot be applied until it is shortened. The server applies the
 * same limits when it decides a field's state (isfLengths.ts); a test holds
 * the two tables together.
 */
export function describeField(path: string): FieldMeta {
  if (SCALARS[path]) return SCALARS[path];
  let m = /^containers\[(\d+)\]\.number$/.exec(path);
  if (m) return { group: 'Cargo', section: 'Containers', label: `Container ${Number(m[1]) + 1}` };
  m = /^commodities\[(\d+)\]\.(\w+)$/.exec(path);
  if (m) return { group: 'Cargo', section: `Line ${Number(m[1]) + 1}`, ...(LINE_FIELDS[m[2]] ?? { label: words(m[2]) }) };
  m = /^consigneeAddress\.(\w+)$/.exec(path);
  if (m) return { group: 'IOR and consignee', section: 'Consignee address', ...(PARTY_PARTS[m[1]] ?? { label: words(m[1]) }) };
  m = /^additionalManufacturers\[(\d+)\]\.(\w+)$/.exec(path);
  if (m) return { group: 'Trade parties', section: `Manufacturer / Supplier ${Number(m[1]) + 2}`, ...(PARTY_PARTS[m[2]] ?? { label: words(m[2]) }) };
  m = /^isf5\.(\w+)$/.exec(path);
  if (m) return { group: 'Booking party', label: BOOKING[m[1]] ?? words(m[1]), maxLength: BOOKING_MAX[m[1]] };
  m = /^(\w+)\.(\w+)$/.exec(path);
  if (m && PARTIES[m[1]]) return { group: 'Trade parties', section: PARTIES[m[1]], ...(PARTY_PARTS[m[2]] ?? { label: words(m[2]) }) };
  return { group: 'Filing info', label: words(path) };
}

// The order the wizard asks for things, so the review reads like the form.
const SCALAR_ORDER = ['masterBol', 'houseBol', 'scacCode', 'houseBillScac', 'importerName', 'consigneeName', 'vesselName', 'voyageNumber', 'foreignPortOfUnlading', 'estimatedDeparture', 'estimatedLading', 'estimatedArrival'];
const PARTY_ORDER = ['buyer', 'seller', 'shipToParty', 'manufacturer', 'additionalManufacturers', 'consolidator', 'containerStuffingLocation'];
const PART_ORDER = ['name', 'address1', 'address2', 'city', 'state', 'zip', 'country'];
const LINE_ORDER = ['description', 'htsCode', 'countryOfOrigin', 'manufacturerIndex', 'quantity', 'quantityUOM', 'weight', 'weightUOM'];
const at = (list: string[], key: string) => { const i = list.indexOf(key); return i === -1 ? list.length : i; };

/** A sort key that puts fields in the wizard's order inside their group. */
export function fieldRank(path: string): number[] {
  if (SCALAR_ORDER.includes(path)) return [0, at(SCALAR_ORDER, path), 0, 0];
  let m = /^consigneeAddress\.(\w+)$/.exec(path);
  if (m) return [1, 0, 0, at(PART_ORDER, m[1])];
  m = /^isf5\.(\w+)$/.exec(path);
  if (m) return [1, 0, 0, at(Object.keys(BOOKING), m[1])];
  m = /^additionalManufacturers\[(\d+)\]\.(\w+)$/.exec(path);
  if (m) return [1, at(PARTY_ORDER, 'additionalManufacturers'), Number(m[1]), at(PART_ORDER, m[2])];
  m = /^commodities\[(\d+)\]\.(\w+)$/.exec(path);
  if (m) return [1, 0, Number(m[1]), at(LINE_ORDER, m[2])];
  m = /^containers\[(\d+)\]\.number$/.exec(path);
  if (m) return [2, 0, Number(m[1]), 0];
  m = /^(\w+)\.(\w+)$/.exec(path);
  if (m) return [1, at(PARTY_ORDER, m[1]), 0, at(PART_ORDER, m[2])];
  return [3, 0, 0, 0];
}
export const byFieldRank = (a: string, b: string) => {
  const x = fieldRank(a);
  const y = fieldRank(b);
  for (let i = 0; i < x.length; i += 1) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
};

const DOCUMENT_NAMES: Record<ExtractionDocument['type'], string> = {
  bill_of_lading_house: 'House bill of lading', bill_of_lading_master: 'Master bill of lading', bill_of_lading: 'Bill of lading',
  commercial_invoice: 'Commercial invoice', packing_list: 'Packing list', other: 'Not a shipping document', not_read: 'Not read',
};
export const documentName = (doc: ExtractionDocument | undefined) => (doc ? DOCUMENT_NAMES[doc.type] : 'Document');

/** "Commercial invoice, page 1": where a value was read. */
export function sourceLine(candidate: ExtractionCandidate, documents: ExtractionDocument[]): string {
  const doc = documents.find((d) => d.id === candidate.source.documentId);
  return `${documentName(doc)}, page ${candidate.source.page}`;
}

export const STATE_WORDS: Record<ExtractionField['state'], string> = {
  filled: 'Filled', check: 'Check', conflict: 'Conflict', not_found: 'Not found',
};

const REASONS: Record<ReasonCode, string> = {
  ROLE_ASSUMED: 'The document does not call it this. Tick it if it is right.',
  NO_LABEL: 'Found without a label we recognise. Check it against the page.',
  UNREADABLE_ELSEWHERE: 'Another document states this too, but it could not be read there. Check both.',
  RULE_FAILED: 'The value printed is not valid for this field.',
  TOO_LONG: 'Longer than the ISF takes here. Shorten it to use it.',
  NOT_LOCATED: 'Could not be found on the page.',
  NOT_VISIBLE: 'The text is in the file but not visible on the page.',
  NOT_IN_DOCUMENTS: 'Not in the documents.',
  NEVER_READ: 'Never read from documents. Enter it yourself.',
};

/** The sentence under a field that is not simply filled. */
export function explain(field: ExtractionField, documents: ExtractionDocument[]): string | null {
  if (field.state === 'filled') return null;
  if (field.state === 'conflict') return 'The documents disagree. Choose one, or type the value.';
  if (field.reason === 'RULE_FAILED' && field.ruleMessage) return field.ruleMessage;
  // Read correctly; it only had to be shortened. While it is still too long the row says so with the live count.
  if (field.reason === 'TOO_LONG') return null;
  if (field.reason === 'ROLE_ASSUMED' && field.candidates[0]) {
    const c = field.candidates[0];
    const label = c.source.label ? `Printed as "${c.source.label}" on the ${documentName(documents.find((d) => d.id === c.source.documentId)).toLowerCase()}. ` : '';
    if (field.path === 'estimatedLading') return `${label}This bill shows the cargo already on board. An ISF-10 is due 24 hours before lading.`;
    return `${label}Tick it if it is right.`;
  }
  return field.reason ? REASONS[field.reason] : null;
}

const NOTICES: Record<string, string> = {
  UNSUPPORTED_TYPE: 'Not read: only PDF, JPEG, PNG and WebP files can be read.',
  ENCRYPTED: 'Not read: this PDF is password-protected.',
  TOO_MANY_PAGES: 'Not read: more than 10 pages.',
  IMAGE_TOO_LARGE: 'Not read: the image is too large.',
  IMAGE_TOO_SMALL: 'Not read: the image is too small to read reliably.',
  UNREADABLE: 'Not read: the file could not be opened. It may be damaged.',
  TIMEOUT: 'Not read: the file took too long to open.',
  NO_TEXT: 'Not read: this is a scan or photo. Scans cannot be read yet.',
  OCR_NO_TEXT: 'Not read: no text could be found on this scan or photo.',
  MALFORMED: 'Not read: the document could not be made sense of.',
  TRUNCATED: 'Not read: the document is too long to read in one pass.',
  NOT_A_SHIPPING_DOCUMENT: 'Not a bill of lading, invoice or packing list. Nothing was taken from it.',
  TEXT_ADDRESSED_TO_SOFTWARE: 'This document contains text addressed to software. Check its values carefully.',
  TEXT_HIDDEN: 'This PDF contains text that does not show on the page. It was not read.',
};
export const noticeText = (code: string) => NOTICES[code] ?? 'Not read.';

const FAILURES: Record<string, string> = {
  READER_UNAVAILABLE: 'The documents could not be read just now. Nothing was lost; try again.',
  TOO_MANY_PAGES: 'These documents have more than 30 pages together. Upload fewer at a time.',
  TOO_MANY_FILES: 'Up to 6 documents can be read at once.',
  TIMED_OUT: 'Reading took too long and was stopped. Try again.',
};
export const failureText = (code: string | null) => FAILURES[code ?? ''] ?? 'The documents could not be read.';

const MISSING_REASONS: Partial<Record<ReasonCode, string>> = {
  NEVER_READ: 'Enter it yourself: it is never read from documents.',
  NOT_IN_DOCUMENTS: 'Not found in these documents.',
  ROLE_ASSUMED: 'Offered below for you to check.',
  NO_LABEL: 'Offered below for you to check.',
  UNREADABLE_ELSEWHERE: 'Offered below for you to check.',
  RULE_FAILED: 'The value printed is not valid.',
  TOO_LONG: 'Read, but longer than the ISF takes. Shorten it in the table.',
};
export const missingText = (reason: ReasonCode) => MISSING_REASONS[reason] ?? 'Not found in these documents.';
