/**
 * Document extraction, step 4 (map): verified document facts become
 * proposals for ISF fields.
 *
 *   G3 stated  the document's own label means the ISF field ("Seller" is the
 *              seller); anything else is `assumed` and can only be offered;
 *   G4 valid   the value, normalised, passes the rule for its field.
 *
 * Which label may fill which field comes from labels.ts. Nothing in this
 * file reads a document or asks a model anything.
 */
import type { ScalarField } from './facts.js';
import { partyTargets, type Basis, type PartyTarget } from './labels.js';
import {
  billNumber, containerNumber, countryCode, fold, hts6, parseDate, positiveNumber, quantityUnit, resolvePort, scac,
  scacFromBillNumber, shortenDescription, splitVesselVoyage, weightUnitFromHeader,
} from './normalize.js';
import type { Candidate, FilingType, SourceRef } from './types.js';
import type { Checked, PartyPart, VerifiedDocument, VerifiedParty } from './verify.js';

export type BillKind = 'house' | 'master' | 'unknown';

export interface Proposal {
  path: string;
  /** Normalised. Empty when the rule rejected the printed value. */
  value: string;
  asPrinted: string;
  basis: Basis;
  located: boolean;
  labelled: boolean;
  /** G4 failed: the sentence to show. */
  ruleMessage?: string;
  /** More than one reading (a date that reads two ways): the other values. */
  alternatives?: string[];
  source: SourceRef;
  documentId: string;
}

export interface MappedDocument {
  id: string;
  kind: 'bill_of_lading_house' | 'bill_of_lading_master' | 'bill_of_lading' | 'commercial_invoice' | 'packing_list' | 'other';
  proposals: Proposal[];
  /** How many cargo lines the document lists, for lining documents up row by row. */
  rowCount: number;
  listsContainers: boolean;
  /** Printed values used to cross-check documents against each other. */
  references: Partial<Record<ScalarField, string>>;
}

/** House or master, decided from what is printed: never from the reader's opinion. */
export function billKind(doc: VerifiedDocument): BillKind {
  const good = (field: ScalarField) => doc.scalars.find((s) => s.field === field && s.located && s.labelled);
  if (good('master_bill_reference') || /\bhouse\b|\bhbl\b|\bfbl\b/.test(fold(doc.title ?? ''))) return 'house';
  const number = good('bill_number');
  return number && scacFromBillNumber(number.text) ? 'master' : 'unknown';
}

const PART_PATHS: Record<PartyPart, string> = { name: 'name', address1: 'address1', address2: 'address2', city: 'city', state: 'state', zip: 'zip', country: 'country' };
const BOOKING_PATHS: Record<PartyPart, string> = {
  name: 'isf5.bookingPartyName', address1: 'isf5.bookingPartyAddress1', address2: 'isf5.bookingPartyAddress2', city: 'isf5.bookingPartyCity',
  state: 'isf5.bookingPartyStateOrProvince', zip: 'isf5.bookingPartyPostalCode', country: 'isf5.bookingPartyCountry',
};

export function mapDocument(doc: VerifiedDocument, filingType: FilingType): MappedDocument {
  const proposals: Proposal[] = [];
  const references: MappedDocument['references'] = {};
  const isf5 = filingType === 'ISF-5';
  const kind: MappedDocument['kind'] = doc.type === 'bill_of_lading'
    ? ({ house: 'bill_of_lading_house', master: 'bill_of_lading_master', unknown: 'bill_of_lading' } as const)[billKind(doc)]
    : doc.type;
  if (kind === 'other') return { id: doc.id, kind, proposals, rowCount: 0, listsContainers: false, references };

  const add = (path: string, value: string | null, fact: Checked, basis: Basis, ruleMessage: string, extra: Partial<Proposal> = {}) => {
    proposals.push({
      path, value: value ?? '', asPrinted: fact.text, basis, located: fact.located, labelled: fact.labelled,
      ...(value === null ? { ruleMessage } : {}), source: fact.source, documentId: doc.id, ...extra,
    });
  };
  const scalar = (field: ScalarField) => doc.scalars.find((s) => s.field === field);

  // ─── Bill, vessel, ports, dates ─────────────────────────
  if (doc.type === 'bill_of_lading') {
    const number = scalar('bill_number');
    const master = scalar('master_bill_reference');
    const printedScac = scalar('scac');
    const badBill = 'A bill of lading number is 4 to 50 letters, digits, dashes, slashes or dots.';
    if (number) {
      if (kind === 'bill_of_lading_house') add('houseBol', billNumber(number.text), number, 'stated', badBill);
      else if (kind === 'bill_of_lading_master') add('masterBol', billNumber(number.text), number, 'stated', badBill);
      else {
        // Nothing printed says which it is: offered for both, for the user to place.
        add('houseBol', billNumber(number.text), number, 'assumed', badBill);
        add('masterBol', billNumber(number.text), number, 'assumed', badBill);
      }
    }
    if (master) add('masterBol', billNumber(master.text), master, 'stated', badBill);
    const carrierBill = kind === 'bill_of_lading_master' ? number : master;
    const fromPrefix = carrierBill && scacFromBillNumber(carrierBill.text);
    if (carrierBill && fromPrefix) add('scacCode', fromPrefix, carrierBill, 'stated', '');
    if (printedScac) {
      // On a house bill a printed SCAC is the issuer's (the NVOCC); on a master bill it is the carrier's.
      const path = kind === 'bill_of_lading_house' ? 'houseBillScac' : 'scacCode';
      if (path === 'houseBillScac' || !fromPrefix) add(path, scac(printedScac.text), printedScac, kind === 'bill_of_lading' ? 'assumed' : 'stated', 'A SCAC is four letters.');
    }

    const vessel = scalar('vessel');
    const voyage = scalar('voyage');
    const both = scalar('vessel_and_voyage');
    if (vessel) add('vesselName', vessel.text.trim(), vessel, 'stated', '');
    if (voyage) add('voyageNumber', voyage.text.trim(), voyage, 'stated', '');
    if (both && !vessel && !voyage) {
      const split = splitVesselVoyage(both.text);
      if (split) {
        const basis: Basis = split.certain ? 'stated' : 'assumed';
        add('vesselName', split.vessel, both, basis, '');
        add('voyageNumber', split.voyage, both, basis, '');
      }
    }

    const discharge = scalar('port_of_discharge');
    if (discharge) {
      // The port of discharge is not always the first US port of arrival: offered, never filled.
      const code = resolvePort(discharge.text, isf5 ? 'K' : 'D');
      if (code) add('foreignPortOfUnlading', code, discharge, 'assumed', '');
    }

    const date = (field: ScalarField, path: string, basis: Basis) => {
      const fact = scalar(field);
      if (!fact || isf5) return;
      const readings = parseDate(fact.text);
      if (readings.length === 0) add(path, null, fact, basis, 'This is not a date we can read.');
      // A date that reads two ways is offered with both readings, never filled.
      else add(path, readings[0], fact, readings.length > 1 ? 'assumed' : basis, '', readings.length > 1 ? { alternatives: readings.slice(1) } : {});
    };
    date('etd', 'estimatedDeparture', 'stated');
    date('eta', 'estimatedArrival', 'stated');
    // An on-board date is a lading that has happened: offered with a warning, never filled.
    date('on_board_date', 'estimatedLading', 'assumed');
  }
  for (const field of ['invoice_number', 'invoice_reference', 'packing_list_number', 'bill_number', 'master_bill_reference'] as const) {
    const fact = scalar(field);
    if (fact?.located && fact.labelled) references[field] = fact.text;
  }

  // ─── Containers ─────────────────────────────────────────
  for (const c of doc.containers) {
    // One field may list several numbers ("Container No.: A, B, C"): each is its own container.
    const printed = c.text.match(/[A-Za-z]{4}[\s-]?\d{6}[\s-]?\d/g) ?? [c.text];
    for (const text of printed) {
      const number = containerNumber(text);
      add(`containers:${number ?? fold(text).replace(/ /g, '').toUpperCase()}`, number, { ...c, text }, 'stated', 'The check digit does not match: this container number was probably misread.');
    }
  }

  // ─── Parties ────────────────────────────────────────────
  const partyProposals = (party: VerifiedParty, target: PartyTarget, prefix: string | null) => {
    for (const [part, printed] of Object.entries(party.parts) as Array<[PartyPart, string]>) {
      // A part is eligible to be Filled only when the block is labelled and both splits agree on it.
      const fact = (text: string): Checked => ({ text, located: party.located, labelled: party.labelled && party.whole && !!party.agreed[part], source: party.source });
      if (target.to === 'importerName') {
        if (part === 'name') add('importerName', printed, fact(printed), target.basis, '');
        continue;
      }
      const path = target.to === 'bookingParty' ? BOOKING_PATHS[part]
        : target.to === 'consignee' ? (part === 'name' ? 'consigneeName' : `consigneeAddress.${PART_PATHS[part]}`)
        : `${prefix ?? target.to}.${PART_PATHS[part]}`;
      if (part === 'country') add(path, countryCode(printed), fact(printed), target.basis, `"${printed}" is not a country name we can match to one country.`);
      else add(path, printed, fact(printed), target.basis, '');
    }
  };

  // Which manufacturer is which comes from the number printed on its label ("Manufacturer 2" is the
  // second, even if the first was not read). Unnumbered blocks take the order they are printed in.
  const printed = doc.parties.filter((p) => p.role === 'manufacturer').sort((a, b) => a.order - b.order);
  const numbered = printed.some((m) => m.index !== null);
  const manufacturers: Array<VerifiedParty | undefined> = [];
  printed.forEach((m, i) => {
    const slot = numbered ? (m.index ?? 0) - 1 : i;
    if (slot >= 0 && manufacturers[slot] === undefined) manufacturers[slot] = m;
  });
  const manufacturerNames = Array.from(manufacturers, (m) => fold(m?.parts.name ?? ''));
  const manufacturerCount = printed.length;
  for (const party of doc.parties) {
    if (party.role === 'manufacturer') continue;
    if (party.role === null) {
      // A block with no label: a letterhead. On an invoice it is offered as the seller; on a house bill, as the consolidator.
      if (!party.unlabelled) continue;
      if (kind === 'commercial_invoice') partyProposals(party, { to: 'seller', basis: 'assumed' }, null);
      if (kind === 'bill_of_lading_house' && !isf5) partyProposals(party, { to: 'consolidator', basis: 'assumed' }, null);
      continue;
    }
    for (const target of partyTargets(kind, party.role)) {
      if ((target.to === 'bookingParty') !== isf5 && (target.to === 'bookingParty' || target.to === 'seller')) continue;
      partyProposals(party, target, null);
    }
  }
  manufacturers.forEach((m, i) => {
    if (m) partyProposals(m, { to: 'manufacturer', basis: 'stated' }, i === 0 ? 'manufacturer' : `additionalManufacturers[${i - 1}]`);
  });
  if (manufacturerCount === 1 && manufacturers[0]) partyProposals(manufacturers[0], { to: 'containerStuffingLocation', basis: 'assumed' }, null);
  if (manufacturerCount === 0 && kind === 'commercial_invoice') {
    // Only the seller is named: offered as the manufacturer, never filled.
    const seller = doc.parties.find((p) => p.role === 'seller' || p.role === 'exporter') ?? doc.parties.find((p) => p.role === null && p.unlabelled);
    if (seller) partyProposals(seller, { to: 'manufacturer', basis: 'assumed' }, null);
  }

  // ─── Cargo lines ────────────────────────────────────────
  const originStatement = scalar('country_of_origin');
  doc.rows.forEach((row, i) => {
    const at = `commodities[${i}]`;
    if (row.hsCode) add(`${at}.htsCode`, hts6(row.hsCode.text), row.hsCode, 'stated', 'This is not an HS code: six to ten digits, in chapters 01 to 97.');
    const origin = row.countryOfOrigin ?? (doc.type === 'commercial_invoice' ? originStatement : undefined);
    if (origin) add(`${at}.countryOfOrigin`, countryCode(origin.text), origin, 'stated', `"${origin.text}" is not a country name we can match to one country.`);
    if (row.description && doc.type === 'commercial_invoice') {
      const text = row.description.text;
      const short = shortenDescription(text);
      // Over 45 characters the ISF cannot take it as printed: a shortened form is offered.
      add(`${at}.description`, short, row.description, short === text ? 'stated' : 'assumed', '');
    }
    // Quantity and unit may be printed tight together and come back as one cell ("446 CTNS").
    const tight = row.quantity && /^([\d.,]+)\s+([A-Za-z]+)$/.test(row.quantity.text) ? row.quantity : !row.quantity && row.unit && /^([\d.,]+)\s+([A-Za-z]+)$/.test(row.unit.text) ? row.unit : null;
    const joined = tight && /^([\d.,]+)\s+([A-Za-z]+)$/.exec(tight.text);
    const quantity = joined ? { ...tight!, text: joined[1] } : row.quantity;
    const unitCell = joined ? { ...tight!, text: joined[2] } : row.unit;
    if (quantity && unitCell) {
      const unit = quantityUnit(unitCell.text);
      add(`${at}.quantity`, positiveNumber(quantity.text), quantity, unit ? 'stated' : 'assumed', 'This is not a quantity above zero.');
      if (unit) add(`${at}.quantityUOM`, unit, unitCell, 'stated', '');
    }
    if (row.grossWeight && doc.type === 'packing_list') {
      const unit = weightUnitFromHeader(row.grossWeight.header ?? '');
      if (unit) {
        add(`${at}.weight`, positiveNumber(row.grossWeight.text), row.grossWeight, 'stated', 'This is not a weight above zero.');
        add(`${at}.weightUOM`, unit, { ...row.grossWeight, text: row.grossWeight.header ?? '' }, 'stated', '');
      }
    }
    if (row.manufacturer && manufacturerCount > 1) {
      // A line is tied to a manufacturer only when its cell is exactly that manufacturer's name.
      const name = fold(row.manufacturer.text);
      const index = name ? manufacturerNames.indexOf(name) : -1;
      if (index >= 0) add(`${at}.manufacturerIndex`, String(index), row.manufacturer, 'stated', '');
    }
  });

  return {
    id: doc.id, kind, proposals: isf5 ? proposals.filter((p) => ISF5_PATHS.test(p.path)) : proposals,
    rowCount: doc.rows.length, listsContainers: doc.containers.length > 0, references,
  };
}

/** The fields an ISF-5 has (spec "ISF-5"). */
const ISF5_PATHS = /^(houseBol|masterBol|scacCode|houseBillScac|vesselName|voyageNumber|foreignPortOfUnlading|containers:|shipToParty\.|manufacturer\.|additionalManufacturers\[|commodities\[|isf5\.)/;

export const candidateOf = (p: Proposal): Candidate => ({ value: p.value, asPrinted: p.asPrinted, source: p.source });
