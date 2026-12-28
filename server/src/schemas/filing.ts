/**
 * Filing (ISF) zod schemas — shared between the JWT routes (routes/filings.ts),
 * the reusable write services (services/filingWrite.ts), and the public API
 * (routes/publicApi.ts). Moved out of the route module so services + the public
 * API can validate against the same contract without a circular import.
 *
 * Each schema mirrors what the ISF wizard actually sends (see
 * src/pages/ShipmentWizard.tsx → buildPayload). Tighter than `z.any()` so bad
 * data is caught at the boundary instead of being silently passed to CC and
 * rejected there. Strict field-by-field checks still run at /submit via
 * validateFiling().
 */
import { z } from 'zod';

const partyFields = z.object({
  name: z.string().min(1).max(35, 'Party name must be 35 characters or fewer (CC limit)'),
  address1: z.string().max(100).optional(),
  address2: z.string().max(100).optional(),
  city: z.string().max(100).optional(),
  state: z.string().max(50).optional(),
  zip: z.string().max(20).optional(),
  country: z.string().max(2).optional(), // ISO-2 when present; loose for drafts
});
export const addressSchema = partyFields.or(z.string()); // Plain string accepted for legacy / partial drafts

const htsCodeSchema = z.string().regex(/^\d{4,10}$/, 'HTS code must be 4–10 digits (no dots/dashes)').or(
  z.string().regex(/^[\d\.\-\s]+$/, 'HTS code may include digits, dots, dashes, or spaces').refine(
    (s) => /^\d{4,10}$/.test(s.replace(/[\.\-\s]/g, '')),
    'HTS code must be 4–10 digits after stripping separators',
  ),
);
const originSchema = z.string().regex(/^[A-Z]{2}$/i, 'Country of origin must be a 2-letter ISO code (e.g., CN, US)');

/**
 * A manufacturer, with the HTS lines it made when the ISF names several. That
 * each one is a line of this ISF is checked before sending (validateFiling and
 * the message itself), so a half-finished draft can still be saved.
 */
export const manufacturerSchema = partyFields.extend({
  items: z.array(z.object({ htsCode: htsCodeSchema, countryOfOrigin: originSchema })).max(999).optional(),
}).or(z.string());

export const commoditySchema = z.object({
  /** Which manufacturer produced this line when the ISF lists several (0 = the first). */
  manufacturerIndex: z.number().int().min(0).max(49).optional(),
  // Wizard sends digits-only, max 6 chars (ISF requires HTS-6 prefix).
  // We accept 4-10 digits at the boundary so callers other than the wizard
  // (e.g., AI prefill, API) work too. Strict format check at /submit time.
  htsCode: htsCodeSchema,
  countryOfOrigin: originSchema,
  description: z.string().max(45, 'Commodity description must be 45 characters or fewer (CC limit)').optional(),
  quantity: z.number().nonnegative().optional(),
  quantityUOM: z.string().max(10).optional(),
  weight: z.object({
    value: z.number().nonnegative(),
    // CC accepts only K (kilograms) or L (pounds). 'KG' / 'LB' / freeform = rejected.
    unit: z.enum(['K', 'L'], { errorMap: () => ({ message: 'Weight unit must be "K" (kilograms) or "L" (pounds)' }) }).default('K'),
  }).optional(),
  value: z.object({
    amount: z.number().nonnegative(),
    currency: z.string().regex(/^[A-Z]{3}$/, 'Currency must be a 3-letter ISO code (e.g., USD)').default('USD'),
  }).optional(),
});

export const containerSchema = z.object({
  number: z.string().min(1).max(20, 'Container number must be 20 characters or fewer'),
  // CC container types (CN = standard, NC = none/no-container, 20/40/40HC = sizes).
  // Wizard defaults to 'CN' when type is missing — schema reflects that.
  type: z.enum(['CN', 'NC', '20', '40', '40HC', '45HC', '20GP', '40GP', 'TW', 'CL', 'R0']).optional(),
  sealNumber: z.string().max(50).optional(),
});

export const createFilingSchema = z.object({
  filingType: z.enum(['ISF-10', 'ISF-5']).default('ISF-10'),

  // Importer (string fields stay loose at create time so partial drafts can save).
  // Strict checks run at /submit via validateFiling().
  importerName: z.string().max(35, 'Importer name must be 35 characters or fewer (CC limit)').optional(),
  importerNumber: z.string().max(50).optional(),

  // Consignee
  consigneeName: z.string().max(35, 'Consignee name must be 35 characters or fewer').optional(),
  consigneeNumber: z.string().max(50).optional(),
  consigneeAddress: addressSchema.optional(),

  // Parties — wizard sends `manufacturer` as a single-element array; everything
  // else as a single object. Both shapes work via `.or(z.array(addressSchema))`.
  manufacturer: manufacturerSchema.or(z.array(manufacturerSchema)).optional(),
  seller: addressSchema.optional(),
  buyer: addressSchema.optional(),
  shipToParty: addressSchema.optional(),
  containerStuffingLocation: addressSchema.optional(),
  consolidator: addressSchema.optional(),

  // Shipment details
  masterBol: z.string().max(100).optional(),
  houseBol: z.string().max(100).optional(),
  scacCode: z.string().max(10).optional(),
  /** SCAC of the house-bill issuer (NVOCC), when it differs from the carrier (audit ENG-07). */
  houseBillScac: z.string().trim().toUpperCase().regex(/^[A-Z]{2,4}$/, 'SCAC is 2-4 letters').optional().or(z.literal('')),
  vesselName: z.string().max(100).optional(),
  voyageNumber: z.string().max(50).optional(),
  foreignPortOfUnlading: z.string().max(10).optional(),
  placeOfDelivery: z.string().max(10).optional(),
  estimatedDeparture: z.string().optional(),
  /** Estimated lading at the foreign port; makes the ISF deadline exact. */
  estimatedLading: z.string().optional(),
  estimatedArrival: z.string().optional(),

  // Bond
  bondType: z.string().max(50).optional(),
  bondSuretyCode: z.string().max(10).optional(),
  /** Single-transaction bond reference number (SF20 SBN), required with bond type 9. */
  bondReferenceNumber: z.string().trim().max(35).optional(),

  /** Who files this ISF: SIGMA (MyCargoLens under S7P) or CLIENT (the org's own code). Omit for the org default. */
  isfFilerMode: z.enum(['SIGMA', 'CLIENT']).nullable().optional(),

  // ISF-5 specific data (JSONB) — kept loose since the shape is heterogeneous;
  // validateFiling() does the field-by-field checks at /submit.
  isf5Data: z.any().optional(),

  // Commodities & containers — now use the structured sub-schemas above.
  commodities: z.array(commoditySchema).default([]),
  containers: z.array(containerSchema).default([]),
});

/** The client a person chose in the app. Not in the public API, which has no clients. */
export const chosenClient = { clientId: z.string().uuid().nullish() };
export const createFilingInAppSchema = createFilingSchema.extend(chosenClient);

const f = createFilingSchema.shape;
/**
 * Changing a saved draft. A field left out keeps its value; null, or an empty
 * string, clears it. Lines and containers are cleared with an empty list.
 */
const updateFilingFields = createFilingSchema.partial().extend({
  ...chosenClient,
  importerName: f.importerName.nullable(),
  importerNumber: f.importerNumber.nullable(),
  consigneeName: f.consigneeName.nullable(),
  consigneeNumber: f.consigneeNumber.nullable(),
  consigneeAddress: f.consigneeAddress.nullable(),
  manufacturer: f.manufacturer.nullable(),
  seller: f.seller.nullable(),
  buyer: f.buyer.nullable(),
  shipToParty: f.shipToParty.nullable(),
  containerStuffingLocation: f.containerStuffingLocation.nullable(),
  consolidator: f.consolidator.nullable(),
  masterBol: f.masterBol.nullable(),
  houseBol: f.houseBol.nullable(),
  scacCode: f.scacCode.nullable(),
  houseBillScac: f.houseBillScac.nullable(),
  vesselName: f.vesselName.nullable(),
  voyageNumber: f.voyageNumber.nullable(),
  foreignPortOfUnlading: f.foreignPortOfUnlading.nullable(),
  placeOfDelivery: f.placeOfDelivery.nullable(),
  estimatedDeparture: f.estimatedDeparture.nullable(),
  estimatedLading: f.estimatedLading.nullable(),
  estimatedArrival: f.estimatedArrival.nullable(),
  bondType: f.bondType.nullable(),
  bondSuretyCode: f.bondSuretyCode.nullable(),
  bondReferenceNumber: f.bondReferenceNumber.nullable(),
});
export const updateFilingSchema = z.preprocess(
  (body) => (body && typeof body === 'object' && !Array.isArray(body)
    ? Object.fromEntries(Object.entries(body).map(([key, value]) => [key, value === '' ? null : value]))
    : body),
  updateFilingFields,
);

export type CreateFilingInput = z.infer<typeof createFilingSchema>;
