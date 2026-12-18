/**
 * FDA master list of Affirmation of Compliance (AoC) codes — "FDA
 * Affirmations of Compliance for the Automated Commercial Environment",
 * dated October 14, 2026 (code table, p.2-3; columns Code / Affirmation /
 * Qualifier Required?). The document states: "Declaration of any code not
 * listed below will result in an entry rejection." So a PG23 code outside
 * this list is always an error, whatever the SG chapter says.
 *
 * Transcribed in FDA's order. Three table rows group codes with one
 * description and one Y/N value ("RA1,RA2,RA5,RA7", "RA3,RA4,RA6",
 * "RD1, RD2"); each is expanded here into one entry per code, in the order
 * printed within the row. ERR's qualifier column reads "N*"; the definition
 * section says "there is no qualifier", so it is false here.
 */
import type { AocDefinition } from './types.js';

export const FDA_AOC_CODES: readonly AocDefinition[] = [
  // Page 2
  { code: 'ACC', description: 'EPRC (Electronic Product Radiation Control) Accession Number', qualifierRequired: true },
  { code: 'AIN', description: 'Food Additive Identification Number', qualifierRequired: true },
  { code: 'ANC', description: 'EPRC Radiation-emitting Products Annual Report Accession Number', qualifierRequired: true },
  { code: 'BLN', description: 'Biologics License Number', qualifierRequired: true },
  { code: 'CAN', description: 'Carrier Name', qualifierRequired: true },
  { code: 'CCC', description: 'Chinese Ceramicware Factory Code', qualifierRequired: true },
  { code: 'CCM', description: 'EPRC Certified Component Manufacturer', qualifierRequired: true },
  { code: 'CFR', description: 'FDA Consolidator Food Facility Registration Number', qualifierRequired: true },
  { code: 'CIN', description: 'Color Index Number', qualifierRequired: true },
  { code: 'CMT', description: 'Commercially Marketed Tobacco', qualifierRequired: false },
  { code: 'COS', description: 'Cosmetic Registration Number', qualifierRequired: true },
  { code: 'CPT', description: 'Component Identifier', qualifierRequired: false },
  {
    code: 'DA',
    description:
      'Drug Application Number (Use for Abbreviated New Drug Application No., New Drug Application No., or Therapeutic Biologic Application No.)',
    qualifierRequired: true,
  },
  { code: 'DDM', description: 'Device Domestic Manufacturer', qualifierRequired: true },
  { code: 'DEV', description: 'Device Foreign Manufacturer Registration Number', qualifierRequired: true },
  { code: 'DFE', description: 'Device Foreign Exporter Registration Number', qualifierRequired: true },
  { code: 'DI', description: 'Device Identifier (part of the Unique Device Identifier, UDI)', qualifierRequired: true },
  {
    code: 'DLS',
    description: 'Drug Listing Number (Human and Animal) or National Drug Code (Human and Animal)',
    qualifierRequired: true,
  },
  // Printed "N*"; the ERR definition: "There is no qualifier for this code."
  { code: 'ERR', description: 'Entry Review Requested', qualifierRequired: false },
  { code: 'FAP', description: 'Food Additive Petition Approval Number', qualifierRequired: true },
  { code: 'FCC', description: 'French Cheese Facility Certification Number', qualifierRequired: true },
  { code: 'FCE', description: 'LACF/AF Food Canning Establishment Number', qualifierRequired: true },
  { code: 'FLV', description: 'Flavor (Tobacco)', qualifierRequired: true },
  { code: 'FME', description: 'Food Processing Facility Registration Exemption', qualifierRequired: true },
  { code: 'FSR', description: 'Canadian Foreign Seller Registration Number', qualifierRequired: true },
  { code: 'FSX', description: 'Foreign Supplier Verification Program (FSVP) Exemption', qualifierRequired: false },
  { code: 'GFR', description: 'Growers Food Facility Registration Number', qualifierRequired: true },
  { code: 'HCT', description: 'Human Cells & Tissue', qualifierRequired: false },
  { code: 'HPC', description: 'Harmful and Potentially Harmful Constituents (Tobacco HPHC)', qualifierRequired: false },
  {
    code: 'HRN',
    description:
      'Biologics Human Cells, Tissues/ Cellular and Tissue-Based Product Establishment Registration Number',
    qualifierRequired: true,
  },
  { code: 'IBP', description: 'Indian Black Pepper Certificate', qualifierRequired: true },
  { code: 'IDE', description: 'Investigational Device Exemption', qualifierRequired: true },
  { code: 'IFE', description: 'Import for Export', qualifierRequired: false },
  { code: 'IFR', description: 'Importers Food Facility Registration Number', qualifierRequired: true },
  { code: 'ILS', description: 'Ingredient Listings Submission-Confirmation (Tobacco)', qualifierRequired: false },
  { code: 'IND', description: 'Investigational New Drug Application Number', qualifierRequired: true },
  { code: 'IRC', description: 'Device Impact Resistance Lens Certification', qualifierRequired: false },
  { code: 'JIF', description: 'Juice HACCP Importer Firm', qualifierRequired: true },
  { code: 'KIT', description: 'Device Imported Kit of Finished Devices', qualifierRequired: false },
  {
    code: 'LFR',
    description: 'Location of Goods (Holding Facility) Food Facility Registration Number',
    qualifierRequired: true,
  },
  // Page 3
  { code: 'LST', description: 'Device Listing Number', qualifierRequired: true },
  { code: 'LWC', description: 'Device Electrode Lead Wire or Patient Cable', qualifierRequired: false },
  { code: 'MDL', description: 'EPRC Radiation-emitting Products Model Number', qualifierRequired: true },
  { code: 'NDC', description: 'National Drug code (Animal Drugs Only)', qualifierRequired: true },
  { code: 'NIC', description: 'Nicotine Concentration (Tobacco)', qualifierRequired: true },
  { code: 'ORN', description: 'Owner Food Facility Registration Number', qualifierRequired: true },
  { code: 'PFR', description: 'Manufacturers Food Facility Registration Number', qualifierRequired: true },
  { code: 'PID', description: 'Product Identification Number (Tobacco)', qualifierRequired: true },
  { code: 'PKC', description: 'Package/Can Code', qualifierRequired: true },
  {
    code: 'PLR',
    description: 'Pre-Launch Activities Importation Request (PLAIR) Import Shipment',
    qualifierRequired: false,
  },
  { code: 'PM#', description: 'Device Premarket Number', qualifierRequired: true },
  { code: 'PRN', description: 'Pre-Import Request Number', qualifierRequired: true },
  // Row "RA1,RA2, RA5,RA7" — Y.
  {
    code: 'RA1',
    description: 'EPRC Radiation-emitting Products–use if FDA compliance is non-applicable, see Form FDA 2877',
    qualifierRequired: true,
  },
  {
    code: 'RA2',
    description: 'EPRC Radiation-emitting Products–use if FDA compliance is non-applicable, see Form FDA 2877',
    qualifierRequired: true,
  },
  {
    code: 'RA5',
    description: 'EPRC Radiation-emitting Products–use if FDA compliance is non-applicable, see Form FDA 2877',
    qualifierRequired: true,
  },
  {
    code: 'RA7',
    description: 'EPRC Radiation-emitting Products–use if FDA compliance is non-applicable, see Form FDA 2877',
    qualifierRequired: true,
  },
  // Row "RA3,RA4, RA6" — N.
  {
    code: 'RA3',
    description: 'EPRC Radiation-emitting Products–use if FDA compliance is non-applicable, see Form FDA 2877',
    qualifierRequired: false,
  },
  {
    code: 'RA4',
    description: 'EPRC Radiation-emitting Products–use if FDA compliance is non-applicable, see Form FDA 2877',
    qualifierRequired: false,
  },
  {
    code: 'RA6',
    description: 'EPRC Radiation-emitting Products–use if FDA compliance is non-applicable, see Form FDA 2877',
    qualifierRequired: false,
  },
  {
    code: 'RB1',
    description:
      'EPRC Radiation-emitting Products-use if product is FDA compliant, see Form FDA 2877 (no qualifier but must transmit with ANC or ACC)',
    qualifierRequired: false,
  },
  {
    code: 'RB2',
    description: 'EPRC Radiation products-use if product is FDA compliant, see Form FDA 2877',
    qualifierRequired: true,
  },
  {
    code: 'RC1',
    description: 'EPRC Radiation products-use if product is FDA non-compliant, see Form FDA 2877',
    qualifierRequired: false,
  },
  { code: 'RC2', description: 'EPRC Product Declaration C2 (FDA 2877)', qualifierRequired: true },
  // Row "RD1, RD2" — N.
  {
    code: 'RD1',
    description:
      'EPRC Radiation products-use if product is non-compliant but will be re- conditioned under bond and Form FDA766, see Form FDA 2877',
    qualifierRequired: false,
  },
  {
    code: 'RD2',
    description:
      'EPRC Radiation products-use if product is non-compliant but will be re- conditioned under bond and Form FDA766, see Form FDA 2877',
    qualifierRequired: false,
  },
  {
    code: 'RD3',
    description:
      'EPRC Radiation products-use if product is non-compliant but will be re- conditioned under bond and Form FDA766, see Form FDA 2877',
    qualifierRequired: true,
  },
  { code: 'REG', description: 'Drug Registration Number (Human and Animal)', qualifierRequired: true },
  { code: 'RNE', description: 'Food for Research and Evaluation', qualifierRequired: false },
  { code: 'RNO', description: 'Rail Car Number', qualifierRequired: true },
  { code: 'SFR', description: 'Shipper Food Facility Registration Number', qualifierRequired: true },
  { code: 'SID', description: 'LACF/AF Submission Identifier Number', qualifierRequired: true },
  { code: 'SIF', description: 'Seafood HACCP Importer Firm', qualifierRequired: true },
  { code: 'SRN', description: 'Submitter Food Facility Registration Number', qualifierRequired: true },
  { code: 'STN', description: 'Biologics Submission Tracking Number', qualifierRequired: true },
  { code: 'TFR', description: 'Transmitter Food Facility Registration Number', qualifierRequired: true },
  { code: 'TST', description: 'Tobacco Submission Tracking Number', qualifierRequired: true },
  { code: 'UFR', description: 'Ultimate Consignee Food Facility Registration Number', qualifierRequired: true },
  { code: 'VAN', description: 'Abbreviated New Animal Drug Number (ANADA)', qualifierRequired: true },
  { code: 'VES', description: 'Ocean Vessel Name', qualifierRequired: true },
  { code: 'VFD', description: 'Veterinary Feed Directive', qualifierRequired: false },
  { code: 'VFL', description: 'Medicated Feed License (MFL)', qualifierRequired: true },
  { code: 'VFT', description: 'Voyage, Flight, or Trip Number', qualifierRequired: true },
  { code: 'VIN', description: 'Investigational New Animal Drug Number (INAD) and JINDA', qualifierRequired: true },
  { code: 'VNA', description: 'New Animal Drug Application Number (NADA)', qualifierRequired: true },
  { code: 'VOL', description: 'LACF/AF Volume', qualifierRequired: true },
  { code: 'VQI', description: 'Voluntary Qualified Importer Program (VQIP) Number', qualifierRequired: true },
];

const KNOWN_CODES: ReadonlySet<string> = new Set(FDA_AOC_CODES.map((c) => c.code));

/** True when `code` is on FDA's master AoC list (exact match, as transmitted in PG23). */
export function isKnownAocCode(code: string): boolean {
  return KNOWN_CODES.has(code);
}
