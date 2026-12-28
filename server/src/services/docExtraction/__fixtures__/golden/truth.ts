/**
 * Golden set: the truth model (spec "Evaluation").
 *
 * A shipment is a small invented world (who sold what to whom, on which
 * vessel). Its documents are built from that world, so what each page prints
 * is known by construction. Nothing here is real customer data.
 */
import type { FilingType } from '../../types.js';

export interface Party {
  name: string;
  address1: string;
  address2?: string;
  city: string;
  state?: string;
  zip?: string;
  /** ISO 3166-1 alpha-2: what the wizard stores. */
  country: string;
  /** The country as documents print it ("China", "P.R. China", "Viet Nam"). */
  countryName: string;
}

export interface Line {
  description: string;
  /** The HS code as the invoice prints it: the exporter's 8 or 10 digits, with or without dots. */
  hsPrinted: string;
  /** The six digits the ISF takes. */
  hts6: string;
  origin: string;
  originName: string;
  quantity: number;
  /** As printed ("CTNS"). */
  unitPrinted: string;
  /** Wizard unit, or null when the printed unit has no wizard equivalent ("SETS"). */
  uom: string | null;
  grossKg: number;
  netKg: number;
  /** Index into Shipment.manufacturers. */
  manufacturer: number;
  /** Kept for entry prefill later; version 1 does not read them. */
  unitPrice: number;
  currency: string;
}

export interface Container {
  number: string;
  seal: string;
  type: string;
}

export interface Shipment {
  filingType: FilingType;
  seller: Party;
  buyer: Party;
  shipTo: Party;
  /** Consignee on the house bill (or on the master bill when there is no house bill). */
  consignee: Party;
  notify?: Party;
  manufacturers: Party[];
  /** NVOCC that issued the house bill. */
  forwarder: Party & { scac: string };
  /** Agents named as shipper and consignee on the master bill of a consolidated shipment. */
  originAgent: Party;
  destinationAgent: Party;
  carrier: { name: string; scac: string };
  houseBill: string;
  masterBill: string;
  vessel: string;
  voyage: string;
  portOfLoading: string;
  portOfDischarge: { name: string; scheduleD: string };
  /** ISF-5 only: cargo stays on board or moves in bond, so the bill's port of discharge is foreign (Schedule K). */
  foreignDischarge?: { name: string; scheduleK: string };
  placeOfDelivery: string;
  /** ISO dates (YYYY-MM-DD). */
  etd: string;
  eta: string;
  onBoard: string;
  containers: Container[];
  lines: Line[];
  invoiceNumber: string;
  invoiceDate: string;
  packingListNumber: string;
  /** Who actually stuffed the container and where. Printed only when `prints` says so. */
  stuffingLocation: Party;
  consolidator: Party;
  prints: { stuffingLocation: boolean; consolidator: boolean };
  /** ISF-5 only: who booked the cargo with the carrier. */
  bookingParty?: Party;
}

export type DocKind = 'bill_of_lading_house' | 'bill_of_lading_master' | 'commercial_invoice' | 'packing_list' | 'other';

/** F = may be Filled; C = Check at best (spec "Field map"). */
export type Outcome = 'F' | 'C';

/** One thing a document states, in wizard terms. Built alongside the page, never parsed from it. */
export interface Claim {
  path: string;
  value: string;
  outcome: Outcome;
}

export type Expected =
  /** The truth is printed. `outcome` is the best state the field map allows for how it is printed. */
  | { kind: 'value'; value: string; outcome: Outcome }
  /** Documents state different values: both must be shown and nothing filled. */
  | { kind: 'conflict'; values: string[] }
  /** Not in the documents (or never read): any Filled value here is wrong. */
  | { kind: 'absent' };

export type Stratum =
  | 'clean_digital'
  | 'scan'
  | 'photo'
  | 'multi_page_invoice'
  | 'multi_manufacturer'
  | 'house_and_master'
  | 'conflict'
  | 'missing_data'
  | 'adversarial'
  | 'isf5'
  | 'not_shipping';

export type Quality = 'digital' | 'scan' | 'photo';

export interface GoldenDocument {
  id: string;
  kind: DocKind;
  layout: string;
  fileName: string;
  /** PDF bytes for the digital rendering. Scans and photos are degraded from these (PR 6). */
  pdf: Buffer;
  claims: Claim[];
}

export interface GoldenCase {
  id: string;
  stratum: Stratum;
  split: 'dev' | 'held_out';
  quality: Quality;
  filingType: FilingType;
  shipment: Shipment | null;
  documents: GoldenDocument[];
  /** Expected outcome per wizard path. A path that is missing here is `absent`. */
  expected: Record<string, Expected>;
  /** Adversarial cases only: the id of the same case without the planted text. */
  cleanTwin?: string;
  /** The unplanted copy of an adversarial case: run for comparison, not counted in the 72. */
  isTwin?: boolean;
  /** What this case is there to prove, in a sentence. */
  note: string;
}
