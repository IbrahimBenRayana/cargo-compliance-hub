/**
 * Radiation-Emitting Products (program RAD, processing REP) rules — SG v2.6
 * chapter 13 ("Radiation Emitting Products Commodity Data Elements and
 * Values", p.252-279).
 *
 * "2877 required" below means the product's category has a performance
 * standard, so Form FDA 2877 applies (Table 13-2, "2877 Required" = Y).
 * A radiation-emitting product that is also a medical device is filed under
 * DEV with processing code RED, not here, and carries both the device and
 * the RAD AoC sets (Table 13-2 footnote; section 13.10).
 *
 * Facts that do not fit the shared types, kept here for the check layer:
 * - PG07 is conditional: brand name is mandatory if the product requires
 *   2877 (Table 13-9 Note 1).
 * - PG26 is conditional: it "applies only for products subject to 2877
 *   otherwise, it is optional"; if sent, packaging qualifier, unit of
 *   measure and quantity must all be sent (section 13.13).
 * - PG06 source type is 30 (Country of Source) for a component or 39
 *   (Country of Production) for a finished product; 294 for a country that
 *   previously refused the line (Table 13-8).
 * - PG02 industry code is 94 to 97 inclusive (section 13.3).
 * - Intended use 980.000: describe the intended use in PG10 (Note 4).
 * - PG55 (section 13.16) is "Not supported by FDA at this time"; use one
 *   PG19 per entity-role instead. It has no status line, so it is left out
 *   of every record bucket below.
 */
import type { FdaScenarioRules } from './types.js';

/** Condition shared by the Form FDA 2877 declaration codes in Table 13-18. */
const IF_2877 = 'If 2877 is required (performance standard applies, Table 13-2); replicates Form FDA 2877';

export const RAD_RULES: FdaScenarioRules = {
  id: 'RAD',
  program: 'RAD',
  sgChapter: 13,
  processingCodes: [{ code: 'REP', description: 'Non-Medical Radiation Emitting Products' }],

  records: {
    mandatory: ['PG01', 'PG02', 'PG06', 'PG10', 'PG19', 'PG20', 'PG21', 'PG30'],
    conditional: ['PG07', 'PG23', 'PG26'],
    optional: ['PG24', 'PG25', 'PG27', 'PG60', 'PG00'],
    source:
      'SG v2.6 Table 13-3; sections 13.2-13.15 and 13.17 status lines; 13.18 text ("an optional record", no status line); PG55 excluded per 13.16 ("Not supported by FDA at this time")',
  },

  intendedUse: [
    {
      processing: ['REP'],
      // Mandatory unless disclaimed (PG01 Notes 2 and 6; change log v2.6
      // "PG01: Added note 6 to clarify when IUC is required"). Only one
      // code may be entered (Note 3).
      required: true,
      unkAllowed: true,
      codes: [
        {
          code: '085.000',
          description: 'For Veterinary Medical Use as a Non-Food Product under Controlled Distribution',
        },
        { code: '090.000', description: 'For Military Use as a Non- Food Product' },
        {
          code: '100.000',
          description: 'Importation for personal use, not for further sale or distribution into U.S. commerce',
        },
        { code: '110.000', description: 'For Public Exhibition or Display as a Non-Food Product' },
        { code: '120.000', description: 'For Public Safety Use as a Non-Food Product' },
        { code: '130.000', description: 'For Consumer Use as a Non- Food Product' },
        { code: '140.000', description: 'For Charitable Organization Use as Non-Food Product' },
        { code: '150.000', description: 'For Commercial Processing as a Non-Food Product' },
        { code: '155.000', description: 'For Commercial Assembly as a Non-Food Product' },
        { code: '170.000', description: 'For Repair of a Non-Food Product' },
        { code: '180.000', description: 'For Research and Development as a Non-Food Product' },
        { code: '970.000', description: 'For Import for Export' },
        { code: '980.000', description: 'For Other Use' },
      ],
      source: 'SG v2.6 Table 13-5; Table 13-4 notes 2-6; change log v2.6 (p.12)',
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
          'At least one PG21 with individual qualifier "FD1" is required per FDA line, sent with the preceding PG19 and PG20 FD1 records (section 13.9).',
      },
      { code: 'DP', description: 'Delivered-To Party' },
    ],
    exactlyOneOf: [],
    conditional: [],
    optional: [
      {
        code: 'PK',
        description: 'Point of Contact (Filer/Broker contact information)',
        condition:
          'Optional but highly encouraged; at most one PK per FDA line. A PK contact may be sent under a PG19 PK (FDA preferred), as a second PG21 under FD1, or as a PG21 with qualifier "PK" under any other required PG19 entity (section 13.9).',
      },
    ],
    identificationCodes: [
      { code: '16', description: 'D&B-assigned (DUNS number); must be 9 digits' },
      { code: '47', description: 'FDA-assigned (FEI number); must be from 1 to 10 digits' },
    ],
    source:
      'SG v2.6 Tables 13-12 (mandatory), 13-13 (optional), 13-14 (identification codes); Table 13-11 and section 13.7 (each role once per PGA line; identification code and entity number sent together or not at all; FDA prefers DUNS, FEI if DUNS unavailable); section 13.9',
  },

  aoc: {
    conditional: [
      {
        code: 'RA1',
        description:
          '1. Was manufactured prior to the effective date of any applicable standard. Date of Manufacture.',
        condition: `${IF_2877}. Qualifier required: date, format MM/YYYY.`,
      },
      {
        code: 'RA2',
        description:
          '2. Are excluded by the applicability clause or definition in the standard or by FDA written guidance. Specify reason for exclusion.',
        condition: `${IF_2877}. Qualifier required: text, the reason for exclusion (example: DOD exemption).`,
      },
      {
        code: 'RA3',
        description:
          '3. Are personal household goods of an individual entering the U.S. or being returned to a U.S. resident (Limit: 3 of each product type)',
        condition: `${IF_2877}. No qualifier.`,
      },
      {
        code: 'RA4',
        description:
          '4. Are property of a party residing outside the U.S. and will be returned to the owner after repair or servicing.',
        condition: `${IF_2877}. No qualifier.`,
      },
      {
        code: 'RA5',
        description: '5. Are components or subassemblies to be used in manufacturing or as replacement parts',
        condition: `${IF_2877}. Qualifier required: text, description of the end-product (example: Laser Diode).`,
      },
      {
        code: 'RA6',
        description:
          '6. Are prototypes intended for ongoing product development by the importing firms, are labeled "FOR TEST/EVALUATION ONLY" and will be exported, destroyed, or held for future testing - there is a quantity limit for this option-stated on the back of the 2877 (page 2)',
        condition: `${IF_2877}. No qualifier.`,
      },
      {
        code: 'RA7',
        description:
          '7. Are being reprocessed in accordance with P.L. 104-134 or other FDA guidance, are labeled "FOR EXPORT ONLY" and will not be sold, distributed or transferred without FDA approval.',
        condition: `${IF_2877}. Qualifier required: text, description of the end-product.`,
      },
      {
        code: 'RB1',
        description: 'B1. Comply with the performance standards-1. Last annual report or Product/Initial Report',
        condition: `${IF_2877}. No qualifier. If RB1 is entered, then either ACC or ANC is required.`,
      },
      {
        code: 'RB2',
        description:
          'B2. Comply with the performance standards-2. Unknown manufacturer/report number. State reason:',
        condition: `${IF_2877}. Qualifier required: text, the reason the product complies.`,
      },
      {
        code: 'RC1',
        description:
          'C1. Do not comply with performance standards; are being held under a temporary import bond; will not be introduced into commerce, will be used under a radiation protection plan, and will be destroyed or exported under U.S. Customs Supervision when the mission is complete - 1. Research, Investigations/Studies, or Training (Attach Form FDA 766)',
        condition: `${IF_2877}. No qualifier. Marked ±: additional information may be needed at time of entry for FDA to make a final admissibility decision.`,
      },
      {
        code: 'RC2',
        description:
          'C2. Do not comply with performance standards; are being held under a temporary import bond; will not be introduced into commerce, will be used under a radiation protection plan, and will be destroyed or exported under U.S. Customs Supervision when the mission is complete - 1. Trade Show/Demonstration; List dates and use restrictions',
        condition: `${IF_2877}. Qualifier required: text, dates and use restriction.`,
      },
      {
        code: 'RD1',
        description:
          'D1. Do not comply with performance standards; are held and will remain under bond; and will not be introduced into commerce until notification is received from FDA that products have been brought into compliance in accordance with an FDA approved petition. (Refer to the Form FDA 766) -1. Approved Petition is attached.',
        condition: `${IF_2877}. No qualifier. Marked ±: additional information may be needed at time of entry for FDA to make a final admissibility decision.`,
      },
      {
        code: 'RD2',
        description:
          'D2. Do not comply with performance standards; are held and will remain under bond; and will not be introduced into commerce until notification is received from FDA that products have been brought into compliance in accordance with an FDA approved petition. (Refer to the Form FDA 766) -2. Petition request is attached.',
        condition: `${IF_2877}. No qualifier. Marked ±: additional information may be needed at time of entry for FDA to make a final admissibility decision.`,
      },
      {
        code: 'RD3',
        description:
          'D3. Do not comply with performance standards; are held and will remain under bond; and will not be introduced into commerce until notification is received from FDA that products have been brought into compliance in accordance with an FDA approved petition. (Refer to the Form FDA 766) -3. Request will be submitted within 60 days.',
        condition: `${IF_2877}. Qualifier required: date, the date form 766 will be provided, due within 60 days of submission.`,
      },
      {
        code: 'ACC',
        description: 'Product Report accession number',
        condition:
          "If 2877 is required (Table 13-18). If ACC is entered, then RB1 is required. Qualifier required: syntax 7 or 11 characters long, format nnXnnnn-nnn where n is a 1-digit number and X is either a letter or a 1-digit number; '-nnn' is the optional Supplement Number.",
      },
      {
        code: 'ANC',
        description: 'Annual Report accession number',
        condition:
          "If 2877 is required (Table 13-18). If ANC is entered, then RB1 is required. Qualifier required: syntax 7 or 11 characters long, format nnXnnnn-nnn where n is a 1-digit number and X is either a letter or a 1-digit number; '-nnn' is the optional Supplement Number.",
      },
    ],
    optional: [
      {
        code: 'MDL',
        description: 'Model Number of the Product',
        condition: 'Qualifier: text, the model number of the product.',
      },
      {
        code: 'ERR',
        description: 'Entry Review Requested',
        condition: 'Indicator Only. No data will follow.',
      },
      {
        code: 'IFE',
        description: 'Import For Export',
        condition: 'Indicator only. No data will follow.',
      },
      {
        code: 'CCM',
        description: 'Name of the Certified Component Manufacturer',
        condition:
          'Qualifier: text, name of the EPRC certified component manufacturer. Under the diagnostic x-ray systems and major components performance standard, may be used where the certifying component manufacturer differs from the manufacturer shipping the entire system to the U.S.',
      },
    ],
    source:
      'SG v2.6 Tables 13-18 (conditional, with ± footnote) and 13-19 (optional); Table 13-17 and section 13.10 (PG23 conditional; each AoC code once per line); Table 13-2 (2877 required)',
  },
};
