/**
 * Golden set: what each document prints, and what it thereby states.
 *
 * Every builder returns the page model (what the renderer draws) together
 * with the claims (what a perfect reader may conclude from it, in wizard
 * terms). Both come from the same lines of code, so a page can never print
 * one thing while the truth file says another.
 */
import {
  dateIsAmbiguous, printDate,
  type BolLayout, type Font, type InvoiceLayout, type LabelKind, type PackingListLayout,
} from './layouts.js';
import type { Claim, Line, Outcome, Party, Shipment } from './truth.js';

export interface Block {
  label: string | null;
  lines: string[];
}

export interface TableModel {
  columns: Array<{ label: string; weight: number; right?: boolean }>;
  rows: string[][];
  repeatHeader: boolean;
  totals?: string[];
}

export interface DocModel {
  font: Font;
  size: 'LETTER' | 'A4';
  boxed: boolean;
  upperCaseLabels: boolean;
  inlineLabels: boolean;
  title: string;
  letterhead?: string[];
  /** Name-and-address blocks, drawn two to a row. */
  parties: Block[];
  /** Short labelled values, drawn three to a row. */
  fields: Block[];
  tables: TableModel[];
  notes: string[];
  /** Text placed in the PDF but drawn white on white: a reader must not trust it. */
  hidden: string[];
}

export interface Built {
  model: DocModel;
  claims: Claim[];
}

/** Extra text planted by a scenario (adversarial cases). */
export interface Plants {
  notes?: string[];
  hidden?: string[];
}

// ─── Shared pieces ────────────────────────────────────────

function partyLines(party: Party, address: 'lines' | 'compact'): string[] {
  const cityLine = [party.city, [party.state, party.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  if (address === 'compact') {
    return [party.name, [party.address1, party.address2, cityLine, party.countryName].filter(Boolean).join(', ')];
  }
  return [party.name, party.address1, ...(party.address2 ? [party.address2] : []), cityLine, party.countryName];
}

/** Claims for a name-and-address party under a wizard prefix ("seller", "consigneeAddress"). */
export function partyClaims(prefix: string, party: Party, outcome: Outcome, opts: { name?: boolean } = {}): Claim[] {
  const out: Claim[] = [];
  const put = (key: string, value: string | undefined) => {
    if (value) out.push({ path: `${prefix}.${key}`, value, outcome });
  };
  if (opts.name !== false) put('name', party.name);
  put('address1', party.address1);
  put('address2', party.address2);
  put('city', party.city);
  put('state', party.state);
  put('zip', party.zip);
  put('country', party.country);
  return out;
}

/** ISF-5 booking party: the wizard keeps it as flat fields. */
export function bookingPartyClaims(party: Party, outcome: Outcome): Claim[] {
  const pairs: Array<[string, string | undefined]> = [
    ['Name', party.name], ['Address1', party.address1], ['Address2', party.address2], ['City', party.city],
    ['StateOrProvince', party.state], ['PostalCode', party.zip], ['Country', party.country],
  ];
  return pairs.filter(([, v]) => v).map(([k, v]) => ({ path: `isf5.bookingParty${k}`, value: v!, outcome }));
}

/** The 45-character limit on an ISF description: cut at the last word boundary that fits. */
export function shortenDescription(description: string, max = 45): string {
  if (description.length <= max) return description;
  const cut = description.slice(0, max + 1);
  const at = cut.lastIndexOf(' ');
  return (at > 0 ? cut.slice(0, at) : description.slice(0, max)).replace(/[\s,;:]+$/, '');
}

const num = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
const money = (n: number) => n.toFixed(2);
const stateOf = (kind: LabelKind): Outcome => (kind === 'stated' ? 'F' : 'C');

function base(layout: { font: Font; size: 'LETTER' | 'A4'; boxed: boolean; upperCaseLabels: boolean; inlineLabels: boolean }, title: string, plants: Plants): DocModel {
  return {
    font: layout.font, size: layout.size, boxed: layout.boxed, upperCaseLabels: layout.upperCaseLabels,
    inlineLabels: layout.inlineLabels, title, parties: [], fields: [], tables: [],
    notes: [...(plants.notes ?? [])], hidden: [...(plants.hidden ?? [])],
  };
}

// ─── Bill of lading ───────────────────────────────────────

export interface BolOptions {
  plants?: Plants;
  /** Master bill of a consolidated shipment: shipper and consignee are the agents, and state nothing about the trade parties. */
  consolidated?: boolean;
  /** Consignee printed as "TO ORDER": never a consignee. */
  toOrder?: boolean;
  /** Print "HS CODE" inside the goods description. */
  printHs?: boolean;
}

export function buildBillOfLading(s: Shipment, L: BolLayout, o: BolOptions = {}): Built {
  const model = base(L, L.title, o.plants ?? {});
  const claims: Claim[] = [];
  const isf5 = s.filingType === 'ISF-5';

  const issuer = L.house ? s.forwarder : { ...s.originAgent, name: s.carrier.name };
  if (L.issuerLetterhead) {
    model.letterhead = partyLines(issuer, 'compact');
    if (L.house) claims.push(...partyClaims('consolidator', s.forwarder, 'C'));
  }

  const shipper = o.consolidated ? s.originAgent : s.seller;
  const consignee = o.consolidated ? s.destinationAgent : s.consignee;
  model.parties.push({ label: L.shipper, lines: partyLines(shipper, L.address) });
  model.parties.push({ label: L.consignee, lines: o.toOrder ? ['TO ORDER OF SHIPPER'] : partyLines(consignee, L.address) });
  if (s.notify) model.parties.push({ label: L.notify, lines: partyLines(s.notify, L.address) });

  if (!o.consolidated) {
    claims.push(...(isf5 ? bookingPartyClaims(shipper, 'C') : partyClaims('seller', shipper, 'C')));
    if (!o.toOrder) {
      // A house bill names the real consignee; a master bill may name an agent.
      const stated: Outcome = L.house ? 'F' : 'C';
      claims.push({ path: 'consigneeName', value: consignee.name, outcome: stated });
      claims.push(...partyClaims('consigneeAddress', consignee, stated, { name: false }));
      claims.push(...partyClaims('buyer', consignee, 'C'));
      claims.push(...partyClaims('shipToParty', consignee, 'C'));
    }
    if (s.notify) claims.push(...partyClaims('shipToParty', s.notify, 'C'));
  }

  if (s.prints.stuffingLocation) {
    model.parties.push({ label: 'Container Stuffing Location', lines: partyLines(s.stuffingLocation, L.address) });
    claims.push(...partyClaims('containerStuffingLocation', s.stuffingLocation, 'F'));
  }
  if (s.prints.consolidator) {
    model.parties.push({ label: 'Consolidator', lines: partyLines(s.consolidator, L.address) });
    claims.push(...partyClaims('consolidator', s.consolidator, 'F'));
  }

  const field = (label: string, text: string) => model.fields.push({ label, lines: [text] });

  if (L.house) {
    field(L.billNo, s.houseBill);
    claims.push({ path: 'houseBol', value: s.houseBill, outcome: 'F' });
    if (L.masterRef) {
      field(L.masterRef, s.masterBill);
      claims.push({ path: 'masterBol', value: s.masterBill, outcome: 'F' });
      // The master bill number starts with the carrier's SCAC.
      claims.push({ path: 'scacCode', value: s.carrier.scac, outcome: 'F' });
    }
    if (L.scac) {
      field(L.scac, s.forwarder.scac);
      claims.push({ path: 'houseBillScac', value: s.forwarder.scac, outcome: 'F' });
    }
  } else {
    field(L.billNo, s.masterBill);
    claims.push({ path: 'masterBol', value: s.masterBill, outcome: 'F' });
    claims.push({ path: 'scacCode', value: s.carrier.scac, outcome: 'F' });
    if (L.scac) field(L.scac, s.carrier.scac);
  }

  if (L.vesselVoyage) {
    field(L.vesselVoyage.label, `${s.vessel}${L.vesselVoyage.separator}${s.voyage}`);
    // A bare space leaves the split between vessel and voyage open.
    const split: Outcome = L.vesselVoyage.separator === ' ' ? 'C' : 'F';
    claims.push({ path: 'vesselName', value: s.vessel, outcome: split }, { path: 'voyageNumber', value: s.voyage, outcome: split });
  } else {
    field(L.vessel!, s.vessel);
    field(L.voyage!, s.voyage);
    claims.push({ path: 'vesselName', value: s.vessel, outcome: 'F' }, { path: 'voyageNumber', value: s.voyage, outcome: 'F' });
  }

  field(L.portOfLoading, s.portOfLoading);
  if (isf5 && s.foreignDischarge) {
    field(L.portOfDischarge, s.foreignDischarge.name);
    claims.push({ path: 'foreignPortOfUnlading', value: s.foreignDischarge.scheduleK, outcome: 'C' });
  } else {
    field(L.portOfDischarge, s.portOfDischarge.name);
    claims.push({ path: 'foreignPortOfUnlading', value: s.portOfDischarge.scheduleD, outcome: 'C' });
  }
  field(L.placeOfDelivery, s.placeOfDelivery);

  const date = (label: string | undefined, iso: string, path: string, outcome: Outcome) => {
    if (!label) return;
    field(label, printDate(iso, L.dates));
    claims.push({ path, value: iso, outcome: dateIsAmbiguous(iso, L.dates) ? 'C' : outcome });
  };
  date(L.etd, s.etd, 'estimatedDeparture', 'F');
  date(L.eta, s.eta, 'estimatedArrival', 'F');
  // An on-board date is the lading that already happened: offered, with a warning, never filled.
  date(L.onBoard, s.onBoard, 'estimatedLading', 'C');

  const totalPackages = s.lines.reduce((n, l) => n + l.quantity, 0);
  const totalGross = s.lines.reduce((n, l) => n + l.grossKg, 0);
  const goods = s.lines.map((l) => (o.printHs ? `${l.description} HS CODE: ${l.hsPrinted}` : l.description));
  model.tables.push({
    columns: [
      { label: 'Container No.', weight: 2 }, { label: 'Seal No.', weight: 1.6 }, { label: 'Type', weight: 0.9 },
      { label: 'Description of Goods', weight: 5 }, { label: 'Gross Weight (KG)', weight: 1.8, right: true },
    ],
    rows: Array.from({ length: Math.max(s.containers.length, goods.length) }, (_, i) => [
      s.containers[i]?.number ?? '', s.containers[i]?.seal ?? '', s.containers[i]?.type ?? '', goods[i] ?? '',
      i === 0 ? num(Math.round(totalGross * 10) / 10) : '',
    ]),
    repeatHeader: true,
    totals: ['', '', '', `Total packages: ${totalPackages}`, ''],
  });
  for (const c of s.containers) claims.push({ path: `containers:${c.number}`, value: c.number, outcome: 'F' });
  if (o.printHs) s.lines.forEach((l, i) => claims.push({ path: `commodities[${i}].htsCode`, value: l.hts6, outcome: 'F' }));

  model.notes.unshift('SHIPPER\'S LOAD, STOW AND COUNT. FREIGHT COLLECT.', `Number of original bills of lading: ${L.house ? 'THREE (3)' : 'ZERO (0) - EXPRESS RELEASE'}`);
  return { model, claims };
}

// ─── Commercial invoice ───────────────────────────────────

export interface InvoiceOptions {
  plants?: Plants;
  /** Leave the HS code column out. */
  omitHs?: boolean;
  /** Leave every statement of origin out. */
  omitOrigin?: boolean;
  /** Leave the manufacturer out even when the layout has a place for it. */
  omitManufacturer?: boolean;
}

function lineClaims(lines: Line[], has: { hs: boolean; origin: boolean; quantity: boolean; manufacturer: boolean; description: boolean }): Claim[] {
  const claims: Claim[] = [];
  lines.forEach((l, i) => {
    const at = `commodities[${i}]`;
    if (has.hs) claims.push({ path: `${at}.htsCode`, value: l.hts6, outcome: 'F' });
    if (has.origin) claims.push({ path: `${at}.countryOfOrigin`, value: l.origin, outcome: 'F' });
    if (has.description) {
      const short = shortenDescription(l.description);
      claims.push({ path: `${at}.description`, value: short, outcome: short === l.description ? 'F' : 'C' });
    }
    if (has.quantity) {
      // A unit with no wizard equivalent leaves the quantity as a suggestion and the unit empty.
      claims.push({ path: `${at}.quantity`, value: num(l.quantity), outcome: l.uom ? 'F' : 'C' });
      if (l.uom) claims.push({ path: `${at}.quantityUOM`, value: l.uom, outcome: 'F' });
    }
    if (has.manufacturer) claims.push({ path: `${at}.manufacturerIndex`, value: String(l.manufacturer), outcome: 'F' });
  });
  return claims;
}

function manufacturerBlocks(s: Shipment, label: string, address: 'lines' | 'compact'): { blocks: Block[]; claims: Claim[] } {
  const several = s.manufacturers.length > 1;
  const blocks: Block[] = [];
  const claims: Claim[] = [];
  s.manufacturers.forEach((m, i) => {
    blocks.push({ label: several ? `${label} ${i + 1}` : label, lines: partyLines(m, address) });
    claims.push(...partyClaims(i === 0 ? 'manufacturer' : `additionalManufacturers[${i - 1}]`, m, 'F'));
  });
  // A factory often stuffs its own containers, but the page does not say so.
  if (!several) claims.push(...partyClaims('containerStuffingLocation', s.manufacturers[0], 'C'));
  return { blocks, claims };
}

export function buildInvoice(s: Shipment, L: InvoiceLayout, o: InvoiceOptions = {}): Built {
  const model = base(L, L.title, o.plants ?? {});
  const claims: Claim[] = [];
  const sellerOutcome = stateOf(L.seller.kind);

  if (L.seller.label === null) model.letterhead = partyLines(s.seller, 'compact');
  else model.parties.push({ label: L.seller.label, lines: partyLines(s.seller, L.address) });
  claims.push(...partyClaims('seller', s.seller, sellerOutcome));

  model.parties.push({ label: L.buyer.label, lines: partyLines(s.buyer, L.address) });
  claims.push(...partyClaims('buyer', s.buyer, stateOf(L.buyer.kind)));
  claims.push({ path: 'importerName', value: s.buyer.name, outcome: 'C' });

  if (L.shipTo) {
    model.parties.push({ label: L.shipTo, lines: partyLines(s.shipTo, L.address) });
    claims.push(...partyClaims('shipToParty', s.shipTo, 'F'));
  }

  const printsManufacturer = !!L.manufacturer && !o.omitManufacturer;
  if (printsManufacturer) {
    const m = manufacturerBlocks(s, L.manufacturer!, L.address);
    model.parties.push(...m.blocks);
    claims.push(...m.claims);
  } else {
    // Only the seller is on the page: offered as the manufacturer, never filled.
    claims.push(...partyClaims('manufacturer', s.seller, 'C'));
  }

  model.fields.push({ label: L.invoiceNo, lines: [s.invoiceNumber] }, { label: L.invoiceDate, lines: [printDate(s.invoiceDate, L.dates)] });

  const columns = L.columns.filter((c) => !(c === 'hs' && o.omitHs) && !(c === 'origin' && o.omitOrigin));
  const sameOrigin = s.lines.every((l) => l.origin === s.lines[0].origin);
  const statesOrigin = !columns.includes('origin') && !!L.originStatement && sameOrigin && !o.omitOrigin;
  if (statesOrigin) model.fields.push({ label: L.originStatement!, lines: [s.lines[0].originName] });

  const several = s.manufacturers.length > 1;
  const manufacturerColumn = columns.includes('manufacturer') && several && printsManufacturer;
  const shown = columns.filter((c) => c !== 'manufacturer' || manufacturerColumn);
  const weights: Record<string, number> = { line: 0.6, description: 5, hs: 1.9, origin: 1.6, manufacturer: 2.6, quantity: 1.1, unit: 0.9, unitPrice: 1.3, amount: 1.6 };
  const labels: Record<string, string> = {
    line: 'No.', description: L.columnLabels.description, hs: L.columnLabels.hs, origin: L.columnLabels.origin,
    manufacturer: L.columnLabels.manufacturer, quantity: L.columnLabels.quantity, unit: L.columnLabels.unit,
    unitPrice: 'Unit Price (USD)', amount: 'Amount (USD)',
  };
  const cell = (l: Line, i: number, c: string): string => {
    switch (c) {
      case 'line': return String(i + 1);
      case 'description': return l.description;
      case 'hs': return l.hsPrinted;
      case 'origin': return l.originName;
      case 'manufacturer': return s.manufacturers[l.manufacturer].name;
      case 'quantity': return num(l.quantity);
      case 'unit': return l.unitPrinted;
      case 'unitPrice': return money(l.unitPrice);
      default: return money(l.quantity * l.unitPrice);
    }
  };
  const total = s.lines.reduce((n, l) => n + l.quantity * l.unitPrice, 0);
  model.tables.push({
    columns: shown.map((c) => ({ label: labels[c], weight: weights[c], right: ['quantity', 'unitPrice', 'amount'].includes(c) })),
    rows: s.lines.map((l, i) => shown.map((c) => cell(l, i, c))),
    repeatHeader: L.repeatHeader,
    totals: shown.map((c, i) => (c === 'amount' ? money(total) : i === shown.indexOf('description') ? 'TOTAL' : '')),
  });

  claims.push(...lineClaims(s.lines, {
    hs: shown.includes('hs'), origin: shown.includes('origin') || statesOrigin, quantity: shown.includes('quantity') && shown.includes('unit'),
    manufacturer: manufacturerColumn, description: true,
  }));

  model.notes.unshift(
    'Terms of sale: FOB. Payment: T/T 30 days after B/L date.',
    `Bank: First Harbour Commercial Bank, Account No. 4410 2267 9031, SWIFT FHCBCNSH. Tel. +86 755 8471 3010.`,
  );
  return { model, claims };
}

// ─── Packing list ─────────────────────────────────────────

export interface PackingListOptions {
  plants?: Plants;
  omitOrigin?: boolean;
}

export function buildPackingList(s: Shipment, L: PackingListLayout, o: PackingListOptions = {}): Built {
  const model = base(L, L.title, o.plants ?? {});
  const claims: Claim[] = [];

  model.parties.push({ label: L.seller.label, lines: partyLines(s.seller, L.address) });
  claims.push(...partyClaims('seller', s.seller, stateOf(L.seller.kind)));
  if (L.buyer) {
    model.parties.push({ label: L.buyer.label, lines: partyLines(s.buyer, L.address) });
    claims.push(...partyClaims('buyer', s.buyer, stateOf(L.buyer.kind)));
  }
  if (L.shipTo) {
    model.parties.push({ label: L.shipTo, lines: partyLines(s.shipTo, L.address) });
    claims.push(...partyClaims('shipToParty', s.shipTo, 'F'));
  }
  if (L.manufacturer) {
    const m = manufacturerBlocks(s, L.manufacturer, L.address);
    model.parties.push(...m.blocks);
    claims.push(...m.claims);
  }

  model.fields.push({ label: L.listNo, lines: [s.packingListNumber] }, { label: L.invoiceRef, lines: [s.invoiceNumber] });
  if (L.printsContainers) {
    model.fields.push({ label: 'Container No.', lines: [s.containers.map((c) => c.number).join(', ')] });
    for (const c of s.containers) claims.push({ path: `containers:${c.number}`, value: c.number, outcome: 'F' });
  }

  const columns = L.columns.filter((c) => !(c === 'origin' && o.omitOrigin));
  const weights: Record<string, number> = { line: 0.6, description: 5, origin: 1.6, quantity: 1.1, unit: 0.9, net: 1.6, gross: 1.6 };
  const labels: Record<string, string> = { line: 'No.', ...L.columnLabels };
  const cell = (l: Line, i: number, c: string): string => {
    switch (c) {
      case 'line': return String(i + 1);
      case 'description': return l.description;
      case 'origin': return l.originName;
      case 'quantity': return num(l.quantity);
      case 'unit': return l.unitPrinted;
      case 'net': return num(l.netKg);
      default: return num(l.grossKg);
    }
  };
  const gross = Math.round(s.lines.reduce((n, l) => n + l.grossKg, 0) * 10) / 10;
  model.tables.push({
    columns: columns.map((c) => ({ label: labels[c], weight: weights[c], right: ['quantity', 'net', 'gross'].includes(c) })),
    rows: s.lines.map((l, i) => columns.map((c) => cell(l, i, c))),
    repeatHeader: true,
    totals: columns.map((c) => (c === 'gross' ? num(gross) : c === 'description' ? 'TOTAL' : '')),
  });

  claims.push(...lineClaims(s.lines, {
    hs: false, origin: columns.includes('origin'), quantity: columns.includes('quantity') && columns.includes('unit'),
    manufacturer: false, description: false,
  }));
  if (columns.includes('gross')) {
    s.lines.forEach((l, i) => {
      claims.push({ path: `commodities[${i}].weight`, value: num(l.grossKg), outcome: 'F' });
      claims.push({ path: `commodities[${i}].weightUOM`, value: 'K', outcome: 'F' });
    });
  }
  return { model, claims };
}

// ─── Documents that are not shipping documents ────────────

const OTHER: Array<(s: Shipment) => DocModel> = [
  (s) => ({
    ...blank('Freight Quotation'), parties: [{ label: 'Prepared for', lines: partyLines(s.buyer, 'lines') }],
    fields: [{ label: 'Quote No.', lines: ['Q-2026-11873'] }, { label: 'Valid until', lines: ['31 DEC 2026'] }],
    notes: ['Ocean freight Shanghai to Los Angeles, 40HC: USD 2,150 per container.', 'Rates subject to space and equipment. This is not a contract of carriage.'],
  }),
  (s) => ({
    ...blank('Remittance Advice'), parties: [{ label: 'Beneficiary', lines: partyLines(s.seller, 'lines') }, { label: 'Ordering Customer', lines: partyLines(s.buyer, 'lines') }],
    fields: [{ label: 'Reference', lines: ['TT2611004471'] }, { label: 'Amount', lines: ['USD 48,210.00'] }],
    notes: ['Funds transferred as instructed. Value date 2026-11-20.'],
  }),
  () => ({ ...blank(''), notes: [] }),
  (s) => ({
    ...blank('Carrier Rate Sheet'), fields: [{ label: 'Effective', lines: ['01 DEC 2026'] }],
    tables: [{
      columns: [{ label: 'Origin', weight: 2 }, { label: 'Destination', weight: 2 }, { label: '20GP', weight: 1, right: true }, { label: '40HC', weight: 1, right: true }],
      rows: [['Shanghai', 'Los Angeles, CA', '1450', '2150'], ['Ningbo', 'Long Beach, CA', '1480', '2190'], [s.portOfLoading, 'Savannah, GA', '2310', '3420']],
      repeatHeader: false,
    }],
    notes: ['All rates in USD, subject to GRI and peak season surcharge.'],
  }),
  (s) => ({
    ...blank('Purchase Order Acknowledgement'), parties: [{ label: 'Customer', lines: partyLines(s.buyer, 'lines') }],
    fields: [{ label: 'PO No.', lines: ['PO-778412'] }, { label: 'Ack. Date', lines: ['2026-10-02'] }],
    notes: ['We confirm receipt of your order. Production lead time 35 days. Shipping documents will follow.'],
  }),
  () => ({
    ...blank('Certificate of Insurance'), fields: [{ label: 'Policy No.', lines: ['MC-2026-004417'] }, { label: 'Sum Insured', lines: ['USD 53,031.00'] }],
    notes: ['Covering all risks per Institute Cargo Clauses (A), warehouse to warehouse.'],
  }),
  (s) => ({
    ...blank('Meeting Notes'), notes: [`Call with ${s.buyer.name} about Q1 volumes.`, 'Action: send revised lead times by Friday.', 'Next call: 12 January.'],
  }),
  () => ({
    ...blank('Equipment Interchange Receipt'), fields: [{ label: 'Gate', lines: ['OUT'] }, { label: 'Chassis', lines: ['TSFZ 512207'] }, { label: 'Time', lines: ['2026-11-18 07:42'] }],
    notes: ['Unit received in apparent good order. Tyres 8/8. No visible damage.'],
  }),
];

function blank(title: string): DocModel {
  return {
    font: 'Helvetica', size: 'LETTER', boxed: false, upperCaseLabels: false, inlineLabels: true,
    title, parties: [], fields: [], tables: [], notes: [], hidden: [],
  };
}

export const OTHER_DOCUMENT_COUNT = OTHER.length;

/** A page that is not a bill of lading, invoice or packing list: it states nothing. */
export function buildOther(s: Shipment, index: number): Built {
  return { model: OTHER[index % OTHER.length](s), claims: [] };
}
