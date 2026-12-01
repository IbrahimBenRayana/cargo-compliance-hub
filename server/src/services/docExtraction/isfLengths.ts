/**
 * Document extraction, G4 for length: the longest value each ISF form field
 * takes. A value that is read correctly and is longer than this cannot go on
 * the form as printed, so it is offered as Check ("too long") for the user to
 * shorten, never Filled.
 *
 * These are the ISF wizard's own input limits (src/pages/ShipmentWizard.tsx).
 * The review screen keeps the same table for values the user types
 * (src/components/doc-extraction/fields.ts); a test there holds the two together.
 */
const PARTY_PART: Record<string, number> = { name: 35, address1: 35, address2: 35, city: 35, state: 4, zip: 10 };
const PARTIES = /^(seller|buyer|shipToParty|manufacturer|consolidator|containerStuffingLocation|consigneeAddress|additionalManufacturers\[\d+\])\.(\w+)$/;
const SCALAR: Record<string, number> = {
  houseBol: 50, masterBol: 50, scacCode: 4, houseBillScac: 4, importerName: 35, consigneeName: 35, vesselName: 35, voyageNumber: 20,
};
const BOOKING: Record<string, number> = {
  bookingPartyName: 35, bookingPartyAddress1: 35, bookingPartyAddress2: 35, bookingPartyCity: 35, bookingPartyStateOrProvince: 4, bookingPartyPostalCode: 10,
};
const LINE: Record<string, number> = { description: 45 };

/** The limit for a wizard form path, or undefined where the form sets none (codes, dates, numbers). */
export function maxLengthFor(path: string): number | undefined {
  if (SCALAR[path]) return SCALAR[path];
  let m = PARTIES.exec(path);
  if (m) return PARTY_PART[m[2]];
  m = /^isf5\.(\w+)$/.exec(path);
  if (m) return BOOKING[m[1]];
  m = /^commodities\[\d+\]\.(\w+)$/.exec(path);
  if (m) return LINE[m[1]];
  return undefined;
}

/** How far over the limit a value is, or null when it fits. */
export function overLength(path: string, value: string): { length: number; max: number } | null {
  const max = maxLengthFor(path);
  return max !== undefined && value.length > max ? { length: value.length, max } : null;
}

export const tooLongMessage = (over: { length: number; max: number }) => `${over.length} characters. The ISF takes ${over.max}.`;
