/**
 * Document extraction, step 2 (read): the shape of what the reader reports.
 *
 * Document facts are in the document's own terms: "the block labelled
 * Shipper", "the cell under HS Code". The reader is never asked what the ISF
 * seller is. Turning facts into ISF fields is code (mapIsf.ts), so the roles
 * a value may play are fixed by a table and not by a model's judgement.
 *
 * A value is reported as printed, with the ids of the lines it came from, so
 * it can be checked against the page. The goods table is different: the
 * reader only points at its column headers, and code reads every row off the
 * page (verify.ts). A model loses its place in a hundred-line table; a loop
 * over the lines does not.
 */
import { z } from 'zod';

export const SCALAR_FIELDS = [
  'document_title', 'bill_number', 'master_bill_reference', 'scac', 'vessel', 'voyage', 'vessel_and_voyage',
  'port_of_loading', 'port_of_discharge', 'place_of_delivery', 'etd', 'eta', 'on_board_date',
  'invoice_number', 'invoice_date', 'packing_list_number', 'invoice_reference', 'country_of_origin',
] as const;
export type ScalarField = (typeof SCALAR_FIELDS)[number];

export const COLUMN_FIELDS = [
  'description', 'hs_code', 'country_of_origin', 'quantity', 'unit', 'gross_weight', 'net_weight', 'manufacturer', 'container_number',
] as const;
export type ColumnField = (typeof COLUMN_FIELDS)[number];

export const DOCUMENT_TYPES = ['bill_of_lading', 'commercial_invoice', 'packing_list', 'other'] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];

const lineId = z.string().regex(/^p\d{1,3}\.l\d{1,4}$/);
const printed = z.string().min(1).max(400);

const quoted = z.object({ value: printed, lines: z.array(lineId).min(1).max(6) });
export type Quoted = z.infer<typeof quoted>;

const scalar = z.object({
  field: z.enum(SCALAR_FIELDS),
  label: printed.nullable(),
  labelLine: lineId.nullable(),
  value: printed,
  valueLines: z.array(lineId).min(1).max(6),
});
export type ScalarFact = z.infer<typeof scalar>;

const party = z.object({
  label: printed.nullable(),
  labelLine: lineId.nullable(),
  /** Every line of the block, name first. */
  blockLines: z.array(lineId).min(1).max(12),
  name: printed.nullable(),
  address1: printed.nullable(),
  address2: printed.nullable(),
  city: printed.nullable(),
  state: printed.nullable(),
  postalCode: printed.nullable(),
  country: printed.nullable(),
});
export type PartyFact = z.infer<typeof party>;

const column = z.object({ field: z.enum(COLUMN_FIELDS), label: printed, line: lineId });
export type ColumnFact = z.infer<typeof column>;

const container = z.object({ value: printed, line: lineId, label: printed.nullable(), labelLine: lineId.nullable() });
export type ContainerFact = z.infer<typeof container>;

/** The reply's outer shape. Its lists are checked item by item (parseDocumentRead). */
export const documentRead = z.object({
  documentType: z.enum(DOCUMENT_TYPES),
  scalars: z.array(z.unknown()).max(60),
  parties: z.array(z.unknown()).max(20),
  columns: z.array(z.unknown()).max(30),
  containers: z.array(z.unknown()).max(200),
  /** Lines that contain text addressed to software. Reported, never acted on. */
  anomalyLines: z.array(z.unknown()).max(50),
});

export interface DocumentRead {
  documentType: DocumentType;
  scalars: ScalarFact[];
  parties: PartyFact[];
  columns: ColumnFact[];
  containers: ContainerFact[];
  anomalyLines: string[];
  /** Facts the reply contained that did not fit the schema and were left out. */
  dropped: number;
}

/**
 * Validates a reply. The outer shape must be right or the whole reply is
 * refused (null). Inside the lists, a fact that does not fit (a field outside
 * the fixed list, a citation that is not a line id) is dropped on its own, so
 * one slip does not cost the document. Nothing is ever repaired.
 */
export function parseDocumentRead(json: unknown): DocumentRead | null {
  const outer = documentRead.safeParse(json);
  if (!outer.success) return null;
  let dropped = 0;
  const keep = <T>(items: unknown[], schema: z.ZodType<T, z.ZodTypeDef, unknown>): T[] => items.flatMap((item) => {
    const parsed = schema.safeParse(item);
    if (!parsed.success) dropped += 1;
    return parsed.success ? [parsed.data] : [];
  });
  const read = {
    documentType: outer.data.documentType,
    scalars: keep(outer.data.scalars, scalar),
    parties: keep(outer.data.parties, party),
    columns: keep(outer.data.columns, column),
    containers: keep(outer.data.containers, container),
    anomalyLines: keep(outer.data.anomalyLines, lineId),
  };
  return { ...read, dropped };
}

// ─── The same shape as JSON Schema, for the provider's strict mode ────
// Strict mode wants every property listed as required and no extras;
// "may be absent" is expressed as null.

const S = { type: 'string' } as const;
const N = { type: ['string', 'null'] } as const;
/** A pointer: the id of a line, never its text. */
const L = { type: 'string', description: 'A line id such as p1.l12. Never the text of the line.' } as const;
const LN = { type: ['string', 'null'], description: 'A line id such as p1.l12, or null. Never the text of the line.' } as const;
const obj = (properties: Record<string, unknown>) => ({
  type: 'object', properties, required: Object.keys(properties), additionalProperties: false,
});
const list = (items: unknown) => ({ type: 'array', items });

export const DOCUMENT_READ_JSON_SCHEMA = obj({
  documentType: { type: 'string', enum: DOCUMENT_TYPES },
  scalars: list(obj({ field: { type: 'string', enum: SCALAR_FIELDS }, label: N, labelLine: LN, value: S, valueLines: list(L) })),
  parties: list(obj({ label: N, labelLine: LN, blockLines: list(L), name: N, address1: N, address2: N, city: N, state: N, postalCode: N, country: N })),
  columns: list(obj({ field: { type: 'string', enum: COLUMN_FIELDS }, label: S, line: L })),
  containers: list(obj({ value: S, line: L, label: N, labelLine: LN })),
  anomalyLines: list(L),
});
