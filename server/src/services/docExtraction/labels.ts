/**
 * Document extraction: the fixed tables behind gates G2 and G3.
 *
 * G2: a value counts as labelled only when the label printed beside it is in
 * one of these lists. G3: which ISF field a labelled value may fill, and
 * whether that is stated by the label (may be Filled) or assumed from it
 * (Check at best), is decided here and nowhere else. The reader reports
 * labels; it never picks roles.
 */
import type { ColumnField, DocumentType, ScalarField } from './facts.js';
import { fold } from './normalize.js';

export type PartyRole =
  | 'shipper' | 'consignee' | 'notify' | 'seller' | 'exporter' | 'buyer' | 'bill_to' | 'ship_to'
  | 'manufacturer' | 'consolidator' | 'stuffing_location';

const PARTY_LABELS: Record<PartyRole, string[]> = {
  shipper: ['shipper', 'shipper exporter', 'consignor', 'shipper consignor'],
  consignee: ['consignee', 'consigned to', 'consignee name and address'],
  notify: ['notify party', 'notify', 'notify address', 'also notify', 'notify party name and address'],
  seller: ['seller', 'sold by', 'vendor'],
  exporter: ['exporter', 'beneficiary'],
  buyer: ['buyer', 'sold to', 'purchaser'],
  bill_to: ['bill to', 'customer', 'invoice to', 'billed to'],
  ship_to: ['ship to', 'deliver to', 'delivery address', 'ship to party', 'delivery to', 'shipped to'],
  manufacturer: ['manufacturer', 'producer', 'factory', 'maker', 'manufactured by', 'supplier', 'manufacturer supplier'],
  consolidator: ['consolidator', 'stuffer', 'consolidator stuffer'],
  stuffing_location: ['container stuffing location', 'stuffing location', 'stuffed at', 'place of stuffing'],
};

const SCALAR_LABELS: Record<Exclude<ScalarField, 'document_title'>, string[]> = {
  bill_number: ['b l no', 'bl no', 'b l number', 'bill of lading number', 'bill of lading no', 'hbl no', 'house b l no', 'house bill of lading no', 'waybill no', 'sea waybill no', 'hb l no'],
  master_bill_reference: ['master b l no', 'mbl no', 'ocean b l no', 'master bill of lading no', 'mb l no', 'master b l number', 'ocean bill of lading no'],
  scac: ['scac', 'scac code', 'carrier scac', 'nvocc scac'],
  vessel: ['vessel', 'ocean vessel', 'vessel name', 'mother vessel'],
  voyage: ['voyage', 'voyage no', 'voy no', 'voy', 'voyage number'],
  vessel_and_voyage: ['vessel voyage', 'vessel voy', 'vessel and voyage', 'ocean vessel voyage', 'vessel voyage no'],
  port_of_loading: ['port of loading', 'pol'],
  port_of_discharge: ['port of discharge', 'pod'],
  place_of_delivery: ['place of delivery', 'final destination'],
  etd: ['etd', 'sailing date', 'est departure', 'estimated departure', 'estimated time of departure'],
  eta: ['eta', 'est arrival', 'estimated arrival', 'estimated time of arrival'],
  on_board_date: ['shipped on board date', 'laden on board', 'on board date', 'shipped on board', 'laden on board date'],
  invoice_number: ['invoice no', 'invoice number', 'inv no', 'invoice'],
  invoice_date: ['invoice date', 'date', 'inv date', 'date of issue'],
  packing_list_number: ['packing list no', 'p l no', 'list no', 'packing list number'],
  invoice_reference: ['invoice no', 'ref invoice', 'invoice number', 'invoice ref', 'inv no'],
  country_of_origin: ['country of origin', 'origin', 'made in'],
};

const COLUMN_LABELS: Record<ColumnField, string[]> = {
  description: ['description', 'description of goods', 'goods', 'commodity', 'goods description'],
  hs_code: ['hs code', 'h s code', 'hts', 'hts code', 'tariff no', 'hs no', 'harmonized code', 'hts no', 'tariff code'],
  country_of_origin: ['country of origin', 'origin', 'made in', 'coo'],
  // One header over one column of "169 CTNS" cells is the quantity column: the unit rides in the cell.
  quantity: ['quantity', 'qty', 'qty uom', 'quantity unit', 'qty unit', 'quantity uom'],
  unit: ['unit', 'uom'],
  gross_weight: ['gross weight', 'g w', 'gw'],
  net_weight: ['net weight', 'n w', 'nw'],
  manufacturer: ['manufacturer', 'producer', 'factory', 'maker'],
  container_number: ['container no', 'container number', 'cntr no', 'container', 'container nos'],
};

/** A label as compared: no bracketed remark, no punctuation, no trailing colon. */
export function foldLabel(label: string): string {
  return fold(label.replace(/\([^)]*\)/g, ' '));
}

const lookup = <K extends string>(table: Record<K, string[]>) => {
  const map = new Map<string, K[]>();
  for (const [key, labels] of Object.entries(table) as Array<[K, string[]]>) {
    for (const l of labels) map.set(l, [...(map.get(l) ?? []), key]);
  }
  return map;
};

const PARTY_BY_LABEL = lookup(PARTY_LABELS);
const SCALAR_BY_LABEL = lookup(SCALAR_LABELS);
const COLUMN_BY_LABEL = lookup(COLUMN_LABELS);

/** The role a party label names, with the number of a numbered label ("Manufacturer 2"). Null when the label is not in the list. */
export function partyRole(label: string): { role: PartyRole; index: number | null } | null {
  const folded = foldLabel(label);
  const numbered = /^(.*?)\s+(\d{1,2})$/.exec(folded);
  const role = PARTY_BY_LABEL.get(numbered ? numbered[1] : folded)?.[0];
  return role ? { role, index: numbered ? Number(numbered[2]) : null } : null;
}

/** True when the label is one this scalar field is printed under. */
export function isScalarLabel(field: ScalarField, label: string): boolean {
  return field !== 'document_title' && (SCALAR_BY_LABEL.get(foldLabel(label)) ?? []).includes(field);
}

/** The scalar fields a label is printed for. More than one when a label is shared ("Invoice No." on an invoice and on a packing list). */
export function scalarFieldsForLabel(label: string): ScalarField[] {
  return SCALAR_BY_LABEL.get(foldLabel(label)) ?? [];
}

/** True when the column header is one this kind of column is printed under. Units in the header are ignored. */
export function isColumnLabel(field: ColumnField, label: string): boolean {
  const folded = foldLabel(label).replace(/\b(kg|kgs|lb|lbs|usd)\b/g, '').replace(/\s+/g, ' ').trim();
  return (COLUMN_BY_LABEL.get(folded) ?? []).includes(field);
}

/** True when a line of text is (or begins with) any label we know: used to find the label nearest a value. */
export function looksLikeLabel(lineText: string): boolean {
  const head = foldLabel(lineText.split(':')[0]);
  const numbered = /^(.*?)\s+\d{1,2}$/.exec(head);
  const key = numbered ? numbered[1] : head;
  return PARTY_BY_LABEL.has(key) || SCALAR_BY_LABEL.has(key) || COLUMN_BY_LABEL.has(key);
}

// ─── G3: which ISF field a labelled party may fill ────────

export type Basis = 'stated' | 'assumed';

export interface PartyTarget {
  /** Wizard party prefix. `consignee` is the consignee name plus address. */
  to: 'seller' | 'buyer' | 'shipToParty' | 'manufacturer' | 'consolidator' | 'containerStuffingLocation' | 'consignee' | 'importerName' | 'bookingParty';
  basis: Basis;
}

type DocKind = Exclude<DocumentType, 'other'> | 'bill_of_lading_house' | 'bill_of_lading_master';

/**
 * Spec "Field map". The same label means different things on different
 * documents: the consignee of a house bill is the consignee; the consignee of
 * a master bill may be an agent.
 */
export function partyTargets(kind: DocKind, role: PartyRole): PartyTarget[] {
  const t = (to: PartyTarget['to'], basis: Basis): PartyTarget => ({ to, basis });
  if (kind === 'bill_of_lading_house' || kind === 'bill_of_lading_master' || kind === 'bill_of_lading') {
    const house = kind === 'bill_of_lading_house';
    switch (role) {
      case 'shipper': return [t('seller', 'assumed'), t('bookingParty', 'assumed')];
      case 'consignee': return [t('consignee', house ? 'stated' : 'assumed'), t('buyer', 'assumed'), t('shipToParty', 'assumed')];
      case 'notify': return [t('shipToParty', 'assumed')];
      case 'consolidator': return [t('consolidator', 'stated')];
      case 'stuffing_location': return [t('containerStuffingLocation', 'stated')];
      default: return [];
    }
  }
  const invoice = kind === 'commercial_invoice';
  switch (role) {
    case 'seller': return [t('seller', 'stated')];
    case 'exporter': case 'shipper': return [t('seller', 'assumed')];
    case 'buyer': return [t('buyer', 'stated'), ...(invoice ? [t('importerName', 'assumed')] : [])];
    case 'bill_to': return [t('buyer', 'assumed'), ...(invoice ? [t('importerName', 'assumed')] : [])];
    case 'ship_to': return [t('shipToParty', 'stated')];
    case 'manufacturer': return [t('manufacturer', 'stated')];
    case 'consolidator': return [t('consolidator', 'stated')];
    case 'stuffing_location': return [t('containerStuffingLocation', 'stated')];
    default: return [];
  }
}
