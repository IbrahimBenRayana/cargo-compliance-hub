/**
 * FOO with Prior Notice carried in the entry — SG v2.6 chapter 9 ("Food
 * Commodity Combined Entry Submission - Data Elements and Values",
 * p.135-168). 801(a) and 801(m) data go in one PGA message set per line.
 *
 * Records come from Table 9-2 and each record section's status line
 * (sections 9.3-9.22; the status line is the authority, Table 9-2 has no
 * status column). PG55 and PG00 have no status line; their sections call
 * them optional, and PG55 is "Not supported by FDA at this time" (9.20), so PG55 is left out of every bucket.
 *
 * AoC code PND is not used here: the SG change log (v2.3.2) deleted all
 * references to PND from the Food chapters.
 */
import type { FdaScenarioRules } from './types.js';

/** SG 9.10 Note 3: full address = PG19 & PG20 with street, suite/unit, city, province/state, mail code, country. */
const NOTE_3 = 'see Note 3 (full address in PG19 & PG20)';

/** SG Table 9-22 footnote §, printed against FME, PFR, CFR and GFR. */
const SECTION_NOTE =
  'When AoC codes are entered on the PG23 record for Entity Role Codes MF/FDC/DFI in PG19, then only a PFR or FME shall be used along with MF; only a GFR may be used in conjunction with DFI; and only a CFR may be used in conjunction with FDC.';

/** SG 9.13 Note 3 (LACF/AF definition), referenced by FCE, SID and VOL. */
const LACF_AF_NOTE =
  'LACF: Industry Codes 02-05, 07, 09, 12-18, 20-39, 41, 71, & 72 with PIC F (Aseptic) and E (Commercially Sterile); AF: same industry codes with PIC I (Acidified). If LACF or AF, both FCE and SID must be provided, plus either Container Measurements in PG28 or Container Volume AoC VOL (Note 3).';

export const FOO_PN_RULES: FdaScenarioRules = {
  id: 'FOO_PN',
  program: 'FOO',
  sgChapter: 9,
  // SG Table 9-1, Commodity Sub-Type column.
  processingCodes: [
    { code: 'NSF', description: 'Natural State Food' },
    { code: 'PRO', description: 'Processed Food' },
    { code: 'FEE', description: 'Animal Food (includes pet food, medicated feed and feeds)' },
    { code: 'ADD', description: 'Additives and Colors' },
    { code: 'DSU', description: 'Dietary Supplements' },
  ],
  records: {
    mandatory: ['PG01', 'PG02', 'PG06', 'PG10', 'PG19', 'PG20', 'PG21', 'PG26', 'PG30'],
    // PG13/PG14: privately owned vehicle licence plate, only when the carrier is a POV with no SCAC or IATA (9.8, 9.9).
    // PG28: LACF/AF container dimensions, or express courier tracking number for PN by mail/express courier (9.18).
    conditional: ['PG13', 'PG14', 'PG23', 'PG25', 'PG27', 'PG28'],
    optional: ['PG07', 'PG24', 'PG60', 'PG00'],
    source: 'SG Table 9-2 and section status lines 9.3-9.22 (PG00 9.22 described as optional, no status line; PG55 excluded, 9.20: "Not supported by FDA at this time")',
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
      source: 'SG Table 9-5; Table 9-4 (PG01 Intended Use Code status O); 9.3 Note 3 (not required for FOO NSF, PRO, FEE, DSU, ADD); Note 4 allows UNK in lieu of an IUC (not listed here; checker rule)',
    },
  ],
  entityRoles: {
    mandatory: [
      {
        code: 'PNS',
        description: 'Prior Notice submitter',
        condition:
          'If the facility is registered, then Submitter Food Facility Registration Number (SRN) may be provided in PG23 with Name, City and Country or provide full address in PG19 and PG20, ' +
          NOTE_3 +
          '. Entity Address 1 is conditional for PNS only if a Food Facility Registration number is included in PG23 (Table 9-13). A PG21 with individual qualifier PNS is required (9.12).',
      },
      {
        code: 'PNT',
        description: 'Prior Notice transmitter',
        condition:
          'If the facility is registered, the Transmitter Food Facility Registration Number (TFR) may be provided in PG23 with Name, City and Country or provide full address in PG19 and PG20, ' +
          NOTE_3 +
          '. Entity Address 1 is conditional for PNT only if a Food Facility Registration number is included in PG23 (Table 9-13). A PG21 with individual qualifier PNT is required (9.12).',
      },
      {
        code: 'DEQ',
        description: 'Shipper',
        condition:
          'Full address of Shipper is required for all combined entries, ' +
          NOTE_3 +
          '. If registered, then Shipper Food Facility Registration Number (SFR) may be provided in PG23.',
      },
      {
        code: 'FD1',
        description: 'FDA Importer (Importer of Record)',
        condition:
          'Full address of the Importer is required for combined entries, ' +
          NOTE_3 +
          ". If registered, the Importer's Food Facility Registration (IFR) Number may be provided PG23.",
      },
      {
        code: 'DFP',
        description: 'Owner',
        condition:
          'Full address of the Owner is required for combined entries, ' +
          NOTE_3 +
          ". If registered, the Owner's Food Facility Registration (ORN) Number may be provided in PG23.",
      },
      {
        code: 'UC',
        description: 'Ultimate Consignee (Deliver to Party)',
        condition:
          'Full address of the UC is required for combined entries, ' +
          NOTE_3 +
          ". If registered, the Ultimate Consignee's Food Facility Registration (UFR) Number may be provided in PG23. FDA interprets the Prior Notice requirement for Ultimate Consignee to be synonymous with the \"Deliver to Party\", the U.S. party that physically receives the good(s) (footnote 1).",
      },
    ],
    // Table 9-14 footnotes 2 and 3: the PN regulation requires ONLY ONE of MF / DFI / FDC; only one is permitted.
    exactlyOneOf: [
      [
        {
          code: 'MF',
          description: 'Manufacturer',
          condition:
            'IF the food/feed is not in natural state THEN Manufacturer (MF). Provide the Manufacturer Food Facility Registration Number (PFR) in PG23 with Name, City and Country or provide full address in PG19 and PG20, ' +
            NOTE_3 +
            '.',
        },
        {
          code: 'DFI',
          description: 'Grower',
          condition:
            'IF the food/feed is in natural state THEN Grower (DFI). Full address of the growing location of the grower or person (if individual) is required when the food/feed is in its natural state. If registered, then the Grower Food Facility Registration Number (GFR) may be provided (if available) in PG23.',
        },
        {
          code: 'FDC',
          description: 'FDA Consolidator',
          condition:
            'IF the food/feed is in natural state, and grower is unknown THEN Consolidator (FDC). Full address of the firm or person (if individual) who consolidated the articles of food from the grower(s) is required when the food/feed is in its natural state and the grower(s) is/are unknown. If registered, then Consolidator Food Facility Registration Number (CFR) may be provided in PG23 with Name, City and Country or provide full address in PG19 and PG20, ' +
            NOTE_3 +
            '.',
        },
      ],
    ],
    conditional: [
      {
        code: 'LG',
        description: 'Location of Goods (Secure Holding Facility for PN Purposes)',
        condition:
          'This entity is only required for PN when the article of food/feed was refused for inadequate PN and moved under CBP Supervision. This entity is the location and address where refused food is held.',
      },
      {
        code: 'FSV',
        description: 'Foreign Supplier Verification Program Importer',
        condition:
          'If GOVT Agency program code is FOO and processing code is ADD, DSU, FEE, NSF, or PRO, then the following FSVP-related details are mandatory for all FDA FOO lines, except if PG02 Industry Code = 16 or 32 OR PG23 AoC FSX or RNE is present: 1. DUNS#, Firm Name, Firm Address1 are required in PG19; 2. All the elements, except Apt#, are required in PG20 AND 3. PG20 Country = US and PG20 State can only be 50 US States, DC and PR. 4. Qualifier Code=FSV and email address are required in PG21; individual\'s name and telephone number are optional in PG21.',
      },
    ],
    optional: [
      {
        code: 'PK',
        description: 'Point of Contact (Filer/Broker Contact Information)',
        condition:
          'These codes may not be used as a substitute for the mandatory or conditional entities listed above. If provided, there should be only one PK per FDA line (9.12).',
      },
    ],
    identificationCodes: [
      { code: '16', description: 'D&B-assigned (DUNS number); must be 9 digits' },
      { code: '47', description: 'FDA-assigned (FEI number); must be from 1 to 10 digits' },
    ],
    source: 'SG Tables 9-14 (with footnotes 1-3), 9-15, 9-16, 9-17; Table 9-13 and section 9.10 notes; section 9.12 (PG21)',
  },
  aoc: {
    conditional: [
      {
        code: 'FME',
        description: 'Food Processing Facility Registration Exemption',
        condition:
          'Refer to the Appendix B: Food Facility Registration Exemption (FME) at the end of this document for valid codes. When food or feed is in a natural state and the entity role code DFI (Grower) or FDC (Consolidator) is entered in lieu of manufacturer, FME and food facility registration number are not required. Either FME or PFR is required when the Manufacturer is transmitted. If both FME and PFR are submitted, FDA will review the registration. ' +
          SECTION_NOTE,
      },
      {
        code: 'RNO',
        description: 'Rail Car Number',
        condition:
          "Required If MOT = Rail or MOT = Containerized Rail. For multiple Rail Car Numbers, repeat PG23 as needed. If the Rail Car Number is unavailable, enter 'Does Not Exist'. (RNO is the only AoC code that may be repeated on a line, 9.13.)",
      },
      {
        code: 'CAN',
        description: 'Carrier Name',
        condition: 'If using a PG13 record OR if the SCAC or IATA are not provided, this AoC value is required.',
      },
      {
        code: 'VFT',
        description: 'Voyage, Trip, Flight Number',
        condition:
          "If the article of food is arriving by express consignment operator or carrier, and neither the PN submitter nor PN transmitter is the express consignment operator or carrier, the express consignment operator or carrier tracking number may be submitted in lieu of the flight number. Otherwise, VFT is required if MOT = Air, Rail, Truck or Ocean if it exists. If the Trip Number is unavailable, enter 'Does Not Exist'.",
      },
      {
        code: 'VES',
        description: 'Vessel Name',
        condition: 'Required If MOT = Ocean',
      },
      {
        code: 'PFR',
        description: 'Manufacturers food facility registration number',
        condition:
          'Manufacturer registration number is required unless FME and Reason code is submitted, or consolidator / grower role code is submitted in lieu of manufacturer for food/feed in its natural state. Refer to the Appendix B: Food Facility Registration Exemption (FME) of this document for valid codes. If both FME and PFR are submitted, then FME is not used by the FDA. ' +
          SECTION_NOTE,
      },
      {
        code: 'FCE',
        description: 'Food Canning Establishment Number',
        condition:
          'If Government Agency Program Code = "FOO" and the product is either LACF or AF, then FCE must be entered. ' +
          LACF_AF_NOTE,
      },
      {
        code: 'SID',
        description: 'Schedule Identifier Number',
        condition:
          'If Government Agency Program Code = "FOO" and the product is LACF or AF, then AoC Code SID must be entered. Format: CCYYMMDDnnn. ' +
          LACF_AF_NOTE,
      },
      {
        code: 'VOL',
        description: 'LACF/AF Volume',
        condition:
          'If Government Agency Program Code = "FOO" and the product is LACF or AF, then either VOL or Container Dimensions (PG28 for details) must be entered. ' +
          LACF_AF_NOTE,
      },
      {
        code: 'FSX',
        description: 'Product is exempt from FSVP requirements',
        condition: 'Indicator only. This AoC is not required for Industry Codes 16 and 32.',
      },
      {
        code: 'RNE',
        description: 'Product is for R&E (Research and Evaluation), therefore exempt from FSVP requirements',
        condition: 'Indicator only.',
      },
    ],
    optional: [
      { code: 'SFR', description: 'Shipper Food Facility Registration Number' },
      { code: 'UFR', description: 'Ultimate Consignee Food Facility Registration Number' },
      { code: 'IFR', description: 'Importer Food Facility Registration Number' },
      { code: 'TFR', description: 'Transmitter Food Facility Registration Number' },
      { code: 'ORN', description: 'Owners Food Facility Registration Number' },
      { code: 'SRN', description: 'Submitter Food Facility Registration Number' },
      { code: 'CFR', description: 'Consolidator Food Facility Registration Number', condition: SECTION_NOTE },
      { code: 'GFR', description: 'Grower Food Facility Registration Number', condition: SECTION_NOTE },
      { code: 'LFR', description: 'Location of Goods (Holding Facility Registration Number)' },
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
        code: 'IBP',
        description: 'Indian Black Pepper Certificate',
        condition: 'If Government Agency Program Code = "FOO", then IBP is allowed.',
      },
      { code: 'IFE', description: 'Import For Export' },
      {
        code: 'PKC',
        description: 'Package/Can Code',
        condition: 'If Government Agency Program Code = "FOO", then PKC is allowed.',
      },
      {
        code: 'AIN',
        description: 'Food Additive Identification Number',
        condition: 'If Government Agency Program Code = "FOO" and Government Agency Processing Code = "ADD", then AIN is allowed.',
      },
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
      { code: 'VQI', description: 'Voluntary Qualified Importer' },
      {
        code: 'REG',
        description: 'Animal Drug Establishment Registration Number',
        condition: 'If Government Agency Program Code ="FOO" and Government Agency Processing Code = "FEE", then REG is allowed.',
      },
      {
        code: 'VFL',
        description: 'Medicated Feed Mill License (MFL)',
        condition: 'If Government Agency Program Code ="FOO" and Government Agency Processing Code = "FEE", then VFL is allowed.',
      },
      {
        code: 'VFD',
        description: 'Veterinary Feed Directive',
        condition: 'If Government Agency Program Code ="FOO" and Government Processing Code = "FEE", then VFD is allowed.',
      },
    ],
    source: 'SG Tables 9-21 and 9-22 (with footnote §); section 9.13 Notes 1-3; section 9.8 (PG13 requires PG23 CAN); Table 9-3 (PN data by MOT)',
  },
};
