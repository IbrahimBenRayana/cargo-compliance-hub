/**
 * Document extraction, step 5 (compare): the documents are put side by side
 * and each field gets its state.
 *
 *   G5 unconflicted  two documents that state different values produce a
 *                    Conflict, with both shown and neither chosen.
 *
 * Only stated values can conflict. A value offered under an assumed role
 * (the shipper on the bill, offered as the seller) never does: where a
 * stated value exists it wins, and where none does the assumed candidates
 * are offered together as Check.
 */
import { overLength, tooLongMessage } from './isfLengths.js';
import { candidateOf, type MappedDocument, type Proposal } from './mapIsf.js';
import { fold } from './normalize.js';
import type { Candidate, FieldResult, FilingType, ReasonCode } from './types.js';

const NUMBER = /^-?\d+(\.\d+)?$/;

/** Same value for comparison: case, spacing and punctuation aside ("CO., LTD" is "Co Ltd"); numbers as numbers. */
export function agree(a: string, b: string): boolean {
  if (NUMBER.test(a) && NUMBER.test(b)) return Number(a) === Number(b);
  return fold(a) === fold(b);
}

function distinct(proposals: Proposal[]): Proposal[] {
  const out: Proposal[] = [];
  for (const p of proposals) if (!out.some((o) => agree(o.value, p.value))) out.push(p);
  return out;
}

const ASSUMED_PARTY = /^(seller|buyer|shipToParty|consigneeAddress|importerName|consigneeName|isf5\.bookingParty)/;

/** The ten ISF-10 elements and the field that stands for each in the missing list. */
const ISF10_ELEMENTS: Array<{ element: string; path: RegExp; usualSource: string; neverRead?: boolean }> = [
  { element: 'Seller', path: /^seller\.name$/, usualSource: 'commercial invoice' },
  { element: 'Buyer', path: /^buyer\.name$/, usualSource: 'commercial invoice' },
  { element: 'Importer of record number', path: /^importerNumber$/, usualSource: 'not in shipping documents: enter it', neverRead: true },
  { element: 'Consignee number', path: /^consigneeNumber$/, usualSource: 'not in shipping documents: enter it', neverRead: true },
  { element: 'Manufacturer (or supplier)', path: /^manufacturer\.name$/, usualSource: 'commercial invoice' },
  { element: 'Ship-to party', path: /^shipToParty\.name$/, usualSource: 'commercial invoice or packing list' },
  { element: 'Country of origin', path: /^commodities\[\d+\]\.countryOfOrigin$/, usualSource: 'commercial invoice' },
  { element: 'HTS number', path: /^commodities\[\d+\]\.htsCode$/, usualSource: 'commercial invoice' },
  { element: 'Container stuffing location', path: /^containerStuffingLocation\.name$/, usualSource: 'rarely printed; on a factory-stuffed container it is usually the manufacturer' },
  { element: 'Consolidator (stuffer)', path: /^consolidator\.name$/, usualSource: 'rarely printed; on a consolidated shipment it is usually the issuer of the house bill' },
];
const ISF5_ELEMENTS: typeof ISF10_ELEMENTS = [
  { element: 'Booking party', path: /^isf5\.bookingPartyName$/, usualSource: 'booking confirmation' },
  { element: 'Foreign port of unlading', path: /^foreignPortOfUnlading$/, usualSource: 'bill of lading' },
  { element: 'Ship-to party', path: /^shipToParty\.name$/, usualSource: 'commercial invoice or packing list' },
  { element: 'HTS number', path: /^commodities\[\d+\]\.htsCode$/, usualSource: 'commercial invoice' },
];

export interface MissingElement {
  element: string;
  reason: ReasonCode;
  usualSource: string;
}

export interface CrossCheck {
  code: 'INVOICE_NUMBER_MATCHES' | 'MASTER_BILL_MATCHES';
  ok: boolean;
  values: string[];
}

export interface Compared {
  fields: FieldResult[];
  missing: MissingElement[];
  crossChecks: CrossCheck[];
}

function decide(path: string, all: Proposal[]): FieldResult {
  const usable = all.filter((p) => p.located && !p.ruleMessage);
  const stated = usable.filter((p) => p.basis === 'stated' && p.labelled);
  const values = distinct(stated);
  const candidates = (list: Proposal[]): Candidate[] => distinct(list).flatMap((p) => [candidateOf(p), ...(p.alternatives ?? []).map((value) => ({ ...candidateOf(p), value }))]);

  if (values.length > 1) return { path, state: 'conflict', candidates: candidates(values) };
  if (values.length === 1) {
    // Unreadable is not absent: another document states this field too, but its value could not be verified.
    const unreadable = all.some((p) => p.basis === 'stated' && (!p.located || p.ruleMessage) && !agree(p.value, values[0].value));
    if (unreadable) return { path, state: 'check', value: values[0].value, reason: 'UNREADABLE_ELSEWHERE', candidates: candidates(values) };
    return { path, state: 'filled', value: values[0].value, candidates: candidates(values) };
  }
  if (usable.length > 0) {
    const unlabelled = usable.some((p) => p.basis === 'stated');
    return { path, state: 'check', value: usable[0].value, reason: unlabelled ? 'NO_LABEL' : 'ROLE_ASSUMED', candidates: candidates(usable) };
  }
  const rejected = all.find((p) => p.located && p.ruleMessage);
  if (rejected) return { path, state: 'not_found', reason: 'RULE_FAILED', ruleMessage: rejected.ruleMessage, candidates: [candidateOf(rejected)] };
  return { path, state: 'not_found', reason: 'NOT_LOCATED', candidates: [] };
}

/**
 * G4 for length: a value that would be Filled and is longer than the form
 * takes is offered instead, with the count, for the user to shorten. It is
 * the right value; it just cannot go on the form as printed.
 */
export function fitToForm(field: FieldResult): FieldResult {
  if (field.state !== 'filled' || !field.value) return field;
  const over = overLength(field.path, field.value);
  return over ? { ...field, state: 'check', reason: 'TOO_LONG', ruleMessage: tooLongMessage(over) } : field;
}

/**
 * A container is filled only when every document that lists containers lists
 * it, and its check digit is right. Anything else about the lists is shown as
 * a conflict: one on the bill and not on the packing list, or a number that
 * fails its check digit while another document shows a different one.
 */
function decideContainers(documents: MappedDocument[]): FieldResult[] {
  const listing = documents.filter((d) => d.listsContainers);
  const byNumber = new Map<string, Proposal[]>();
  for (const d of listing) {
    for (const p of d.proposals) if (p.path.startsWith('containers:')) byNumber.set(p.path, [...(byNumber.get(p.path) ?? []), p]);
  }
  const agreed: Proposal[] = [];
  const disputed: Proposal[] = [];
  for (const proposals of byNumber.values()) {
    const good = proposals.filter((p) => p.located && p.labelled && !p.ruleMessage);
    const everywhere = new Set(good.map((p) => p.documentId)).size === listing.length;
    if (good.length > 0 && everywhere) agreed.push(good[0]);
    else disputed.push(...proposals.filter((p) => p.located));
  }
  const fields: FieldResult[] = agreed.map((p) => ({ path: '', state: 'filled' as const, value: p.value, candidates: [candidateOf(p)] }));
  if (disputed.length > 0) {
    const shown = disputed.map((p) => ({ ...candidateOf(p), value: p.value || p.asPrinted.replace(/[\s-]/g, '').toUpperCase() }));
    // A lone document's misread number is not a disagreement: it is a value the rule rejected.
    if (listing.length > 1) fields.push({ path: '', state: 'conflict', candidates: shown });
    else for (const p of disputed) fields.push({ path: '', state: p.ruleMessage ? 'not_found' : 'check', reason: p.ruleMessage ? 'RULE_FAILED' : 'NO_LABEL', ruleMessage: p.ruleMessage, value: p.ruleMessage ? undefined : p.value, candidates: [candidateOf(p)] });
  }
  return fields.map((f, i) => ({ ...f, path: `containers[${i}].number` }));
}

export function compareDocuments(documents: MappedDocument[], filingType: FilingType): Compared {
  const hasHouse = documents.some((d) => d.kind === 'bill_of_lading_house');
  const invoiceRows = documents.find((d) => d.kind === 'commercial_invoice')?.rowCount;
  const byPath = new Map<string, Proposal[]>();
  /** Kinds of cargo-line value ("htsCode") a document states but whose rows could not be lined up with the invoice. */
  const unaligned = new Set<string>();

  for (const d of documents) {
    for (const p of d.proposals) {
      if (p.path.startsWith('containers:')) continue;
      // The master bill of a consolidated shipment names agents: it says nothing about the trade parties.
      if (d.kind === 'bill_of_lading_master' && hasHouse && p.basis === 'assumed' && ASSUMED_PARTY.test(p.path)) continue;
      // Cargo lines are matched row for row with the invoice; a document with a different number of rows cannot be.
      if (p.path.startsWith('commodities[') && d.kind !== 'commercial_invoice' && invoiceRows !== undefined && d.rowCount !== invoiceRows) {
        if (p.basis === 'stated') unaligned.add(p.path.replace(/^commodities\[\d+\]\./, ''));
        continue;
      }
      byPath.set(p.path, [...(byPath.get(p.path) ?? []), p]);
    }
  }

  const fields = [...byPath.entries()].map(([path, proposals]) => {
    const field = decide(path, proposals);
    // Unreadable is not absent: another document states these values too, and a disagreement may be hiding in rows we could not match.
    const kind = /^commodities\[\d+\]\.(.+)$/.exec(path)?.[1];
    return fitToForm(field.state === 'filled' && kind && unaligned.has(kind) ? { ...field, state: 'check' as const, reason: 'UNREADABLE_ELSEWHERE' as const } : field);
  });
  fields.push(...decideContainers(documents));
  fields.sort((a, b) => a.path.localeCompare(b.path, 'en', { numeric: true }));

  const missing: MissingElement[] = [];
  for (const e of filingType === 'ISF-5' ? ISF5_ELEMENTS : ISF10_ELEMENTS) {
    const matching = fields.filter((f) => e.path.test(f.path));
    const filled = matching.length > 0 && matching.every((f) => f.state === 'filled');
    if (filled) continue;
    const reason: ReasonCode = e.neverRead ? 'NEVER_READ'
      : matching.length === 0 ? 'NOT_IN_DOCUMENTS'
      : matching.find((f) => f.state !== 'filled')?.reason ?? 'NOT_IN_DOCUMENTS';
    missing.push({ element: e.element, reason, usualSource: e.usualSource });
  }

  const crossChecks: CrossCheck[] = [];
  const pair = (code: CrossCheck['code'], values: Array<string | undefined>) => {
    const present = values.filter((v): v is string => !!v);
    if (present.length >= 2) crossChecks.push({ code, ok: present.every((v) => agree(v, present[0])), values: [...new Set(present)] });
  };
  pair('INVOICE_NUMBER_MATCHES', [
    documents.find((d) => d.kind === 'commercial_invoice')?.references.invoice_number,
    documents.find((d) => d.kind === 'packing_list')?.references.invoice_reference,
  ]);
  pair('MASTER_BILL_MATCHES', [
    documents.find((d) => d.kind === 'bill_of_lading_house')?.references.master_bill_reference,
    documents.find((d) => d.kind === 'bill_of_lading_master')?.references.bill_number,
  ]);

  return { fields, missing, crossChecks };
}
