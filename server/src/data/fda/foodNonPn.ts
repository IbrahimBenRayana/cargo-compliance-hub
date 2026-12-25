/**
 * FOO not subject to Prior Notice, or PN requirements previously met — SG
 * v2.6 chapter 10 ("Non-PN Food Commodity OR PN Requirements Previously Met
 * - Data Elements and Values", p.169-198). A PG14 with the PN Confirmation
 * Number shows PN was already satisfied; it is not needed for CCW or for
 * food withdrawn from an FTZ (section 10.7).
 *
 * Records come from Table 10-2 and each record section's status line
 * (sections 10.2-10.20; the status line is the authority, Table 10-2 has
 * no status column). PG55 and PG00 have no status line; their sections
 * call them optional, and PG55 is "Not supported by FDA at this time"
 * (10.18), so PG55 is left out of every bucket.
 *
 * Table numbering: the SG body prints "Table 10-5" twice, once for the CCW
 * intended use codes (p.172) and once for PG02 (p.173). Citations below
 * use the body captions.
 *
 * AoC code PND is not used here: the SG change log (v2.3.2) deleted all
 * references to PND from the Food chapters.
 */
import type { FdaScenarioRules } from './types.js';

/** SG 10.11 Note 2 (LACF/AF definition), referenced by FCE, SID and VOL. */
const LACF_AF_NOTE =
  'LACF: Industry Codes 02-05, 07, 09, 12-18, 20-39, 41, 71, & 72 with PIC F (Aseptic) and E (Commercially Sterile); AF: same industry codes with PIC I (Acidified). If LACF or AF, both FCE and SID must be provided, plus either Container Measurements in PG28 or Container Volume AoC Code VOL (Note 2).';

export const FOO_NON_PN_RULES: FdaScenarioRules = {
  id: 'FOO_NON_PN',
  program: 'FOO',
  sgChapter: 10,
  // SG Table 10-1, Commodity Sub-Type column.
  processingCodes: [
    { code: 'NSF', description: 'Natural State Food' },
    { code: 'PRO', description: 'Processed Food' },
    { code: 'FEE', description: 'Animal Food (includes pet food, medicated feed and feeds)' },
    { code: 'ADD', description: 'Additives and Colors' },
    { code: 'DSU', description: 'Dietary Supplements' },
    { code: 'CCW', description: 'Ceramicware and other food contact substances' },
  ],
  records: {
    mandatory: ['PG01', 'PG02', 'PG06', 'PG10', 'PG19', 'PG20', 'PG21', 'PG30'],
    // PG14: PN Confirmation Number when PN was previously met; not needed for FTZ (Entry Type 21, PG30) or CCW (10.7).
    // PG28: LACF/AF container dimensions when VOL is not sent (10.16).
    conditional: ['PG14', 'PG23', 'PG28'],
    optional: ['PG07', 'PG24', 'PG25', 'PG26', 'PG27', 'PG60', 'PG00'],
    source: 'SG Table 10-2 and section status lines 10.2-10.20 (PG00 10.20 described as optional, no status line; PG55 excluded, 10.18: "Not supported by FDA at this time")',
  },
  intendedUse: [
    {
      processing: ['NSF', 'PRO', 'FEE', 'ADD', 'DSU'],
      required: false,
      unkAllowed: true,
      codes: [
        { code: '260.000', description: 'For Research Use as Human Food' },
        { code: '015.000', description: 'For Research Use as an Animal Food' },
        {
          code: '210.000',
          description: 'Importation for personal use, not for further sale or distribution into U.S. commerce',
        },
      ],
      source: 'SG Table 10-4; Table 10-3 (PG01 Intended Use Code status C); section 10.2 Notes 3 and 5 (optional for NSF, PRO, FEE, ADD, DSU); Note 4 allows UNK in lieu of an IUC (not listed here; checker rule)',
    },
    {
      processing: ['CCW'],
      required: true,
      unkAllowed: true,
      codes: [
        {
          code: '130.029',
          description: 'Chemical substance for use as a food additive; includes importation of food contact substances.',
        },
        { code: '970.000', description: 'Import for Export' },
        { code: '980.000', description: 'For Other Use' },
      ],
      source: 'SG Table 10-5 (CCW Intended Use Codes, p.172); section 10.2 Note 5 (required for CCW unless disclaimed); Note 4 allows UNK in lieu of an IUC (not listed here; checker rule)',
    },
  ],
  entityRoles: {
    mandatory: [
      { code: 'MF', description: 'Manufacturer of goods' },
      { code: 'DEQ', description: 'Shipper' },
      {
        code: 'FD1',
        description: 'FDA Importer (Importer of Record)',
        condition:
          'For processing code CCW, at least one PG21 is required with the individual qualifier "FD1" (sent with the preceding PG19FD1 and PG20FD1 records); for other processing codes a PG21 FD1 is optional (10.10).',
      },
      { code: 'DP', description: 'Delivered-To Party' },
    ],
    exactlyOneOf: [],
    conditional: [
      {
        code: 'FSV',
        description: 'Foreign Supplier Verification Program Importer',
        condition:
          'If GOVT Agency program code is FOO and processing code is ADD, DSU, FEE, NSF, or PRO, then the following FSVP-related details are mandatory for all FDA FOO lines, except if PG02 Industry Code = 16 or 32 OR PG23 AoC FSX or RNE is present: 1. DUNS#, Firm Name, Firm Address1 are required in PG19; 2. All the elements, except Apt#, are required in PG20 AND 3. PG20 Country = US and PG20 State can only be 50 US States, DC and PR 4. Qualifier Code=FSV and email address are required in PG21; individual\'s name and telephone number are optional in PG21.',
      },
    ],
    optional: [
      {
        code: 'PK',
        description: 'Point of Contact (Filer/Broker Contact Information)',
        condition: 'If provided, there should be only one PK per FDA line (10.10).',
      },
    ],
    identificationCodes: [
      { code: '16', description: 'D&B-assigned (DUNS number); must be 9 digits' },
      { code: '47', description: 'FDA-assigned (FEI number); must be from 1 to 10 digits' },
    ],
    source: 'SG Tables 10-12, 10-13, 10-14, 10-15, 10-18; Table 10-11 and section 10.8 notes; section 10.10 (PG21)',
  },
  aoc: {
    conditional: [
      {
        code: 'FCE',
        description: 'Food Canning Establishment Number',
        condition:
          'If Government Agency Program Code = "FOO" and the product is either LACF or AF, then AoC Code FCE must be entered. ' +
          LACF_AF_NOTE,
      },
      {
        code: 'SID',
        description: 'Schedule Identifier Number',
        condition:
          "If Government Agency Program Code = \"FOO\" and the product is either LACF or AF, then AoC Code 'SID' must be entered. Format: CCYYMMDDnnn. " +
          LACF_AF_NOTE,
      },
      {
        code: 'VOL',
        description: 'LACF/AF Volume',
        condition:
          'If Government Agency Program Code = "FOO" and the product is LACF or AF, then AoC Code VOL or Container Dimensions (PG28 for details) must be entered. ' +
          LACF_AF_NOTE,
      },
      {
        code: 'FSX',
        description: 'Product is exempt from FSVP requirements',
        condition: 'Indicator only. This AoC is not required for industry codes 16 and 32.',
      },
      {
        code: 'RNE',
        description: 'Product is for R&E (Research and Evaluation) therefore is exempt from FSVP requirements',
        condition: 'Indicator only.',
      },
    ],
    optional: [
      {
        code: 'CCC',
        description: 'Chinese Ceramic Ware Factory Code',
        condition: 'If Government Agency Program Code = "FOO" and Government Agency Processing Code = "CCW", then CCC is allowed.',
      },
      {
        code: 'CIN',
        description: 'Color Identification Number',
        condition: 'If Government Agency Program Code = "FOO" and Government Agency Processing Code = "ADD", then CIN is allowed.',
      },
      { code: 'ERR', description: 'Entry Review Requested' },
      {
        code: 'FAP',
        description: 'Food Additive Petition Approval Number',
        condition: 'If Government Agency Program Code = "FOO" and Government Agency Processing Code = "ADD", then FAP is allowed.',
      },
      {
        code: 'FCC',
        description: 'French Cheese Facility Certification Number',
        condition:
          "If Government Agency Program Code = \"FOO\" and Government Agency Processing Code = \"PRO\", then FCC is allowed. If length = 9, then the format should be 'NN NNN NN'; if length = 10, then the format should be 'NN NNN NNN'.",
      },
      {
        code: 'AIN',
        description: 'Food Additive Identification Number',
        condition: 'If Government Agency Program Code = "FOO" and Government Agency Processing Code = "ADD", then AIN is allowed.',
      },
      { code: 'VQI', description: 'Voluntary Qualified Importer' },
      {
        code: 'JIF',
        description: 'Juice HACCP Importer Firm',
        condition: 'If Government Agency Program Code = FOO and the product is HACCP, then JIF is allowed.',
      },
      {
        code: 'SIF',
        description: 'Seafood HACCP Importer Firm',
        condition: 'If Government Agency Program Code = FOO and the product is HACCP, then SIF is allowed.',
      },
      {
        code: 'IBP',
        description: 'Indian Black Pepper Certificate',
        condition: 'If Government Agency Program Code = "FOO" THEN IBP is allowed.',
      },
      { code: 'IFE', description: 'Import For Export' },
      {
        code: 'PKC',
        description: 'Package/Can Code',
        condition: 'If Government Agency Program Code = "FOO", then PKC is allowed.',
      },
      {
        code: 'REG',
        description: 'Animal Drug Establishment Registration Number',
        condition: 'If Government Agency Program Code = "FOO" and Government Agency Processing Code = "FEE", then REG is allowed.',
      },
      {
        code: 'VFL',
        description: 'Medicated Feed Mill License (MFL)',
        condition: 'If Government Agency Program Code = "FOO" and Government Agency Processing Code = "FEE", then VFL is allowed.',
      },
      {
        code: 'VFD',
        description: 'Veterinary Feed Directive',
        condition: 'If Government Agency Program Code = "FOO" and Government Agency Processing Code = "FEE", then VFD is allowed.',
      },
    ],
    source: 'SG Tables 10-20 and 10-21; section 10.11 Notes 1-2',
  },
};
