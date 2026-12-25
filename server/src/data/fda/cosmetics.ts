/**
 * Cosmetics (program COS) rules — SG v2.6 chapter 6 ("Cosmetics Commodity
 * Data Elements and Values", p.49-71). COS has no processing code (Table
 * 6-1: sub-type and processing code "None").
 *
 * Table numbers are the captions printed under each table in the body of
 * chapter 6. They differ from the SG's own Table of Tables from Table 6-4
 * on: the body inserts "Table 6-4: Cosmetics Intended Use Codes", which the
 * Table of Tables omits, so every later body caption is one higher (e.g.
 * mandatory roles are Table 6-11 in the body, 6-10 in the Table of Tables).
 *
 * Facts that do not fit the shared types, kept here for the check layer:
 * - PG06 source type 39 (Country of Production) is mandatory; 294 may be
 *   used for a country that previously refused the line (Table 6-7).
 * - PG02 industry code must be 50 or 53 (section 6.3).
 * - PG55 (section 6.16) is "Not supported by FDA at this time"; use one
 *   PG19 per entity-role instead. It has no status line, so it is left out
 *   of every record bucket below.
 */
import type { FdaScenarioRules } from './types.js';

export const COS_RULES: FdaScenarioRules = {
  id: 'COS',
  program: 'COS',
  sgChapter: 6,
  processingCodes: [],

  records: {
    mandatory: ['PG01', 'PG02', 'PG06', 'PG10', 'PG19', 'PG20', 'PG21', 'PG30'],
    conditional: [],
    optional: ['PG07', 'PG23', 'PG24', 'PG25', 'PG26', 'PG27', 'PG60', 'PG00'],
    source:
      'SG v2.6 Table 6-2; sections 6.2-6.15 and 6.17 status lines; 6.18 text ("an optional record", no status line); PG55 excluded per 6.16 ("Not supported by FDA at this time")',
  },

  intendedUse: [
    {
      processing: [],
      // Mandatory unless the line is disclaimed (PG01 Note 5; change log
      // v2.5.12 "PG01: Updated IUC to mandatory", v2.6 "Added note 5").
      required: true,
      unkAllowed: true,
      codes: [
        {
          code: '100.000',
          description: 'Importation for personal use, not for further sale or distribution into U.S. commerce',
        },
        { code: '110.000', description: 'For Public Exhibition or Display as a Non-Food Product' },
        { code: '130.000', description: 'For Consumer Use as a Non- Food Product' },
        { code: '150.000', description: 'For Commercial Processing as a Non-Food Product' },
        { code: '180.000', description: 'For Research and Development as a Non-Food Product' },
        { code: '920.000', description: 'US Goods Returned' },
        { code: '970.000', description: 'Import for Export' },
        { code: '980.000', description: 'For Other Use' },
      ],
      source: 'SG v2.6 Table 6-4; Table 6-3 notes 3-5; change log v2.6 and v2.5.12 (p.12)',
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
          'At least one PG21 with individual qualifier "FD1" is required per FDA line, sent with the preceding PG19 and PG20 FD1 records (section 6.9).',
      },
      { code: 'DP', description: 'Delivered-To Party' },
    ],
    exactlyOneOf: [],
    conditional: [],
    optional: [
      {
        code: 'PK',
        description: 'Point of Contact (Filer/Broker Contact Information)',
        condition:
          'Optional but highly encouraged; at most one PK per FDA line. A PK contact may be sent under a PG19 PK (FDA preferred), as a second PG21 under FD1, or as a PG21 with qualifier "PK" under any other required PG19 entity (section 6.9).',
      },
    ],
    identificationCodes: [
      { code: '16', description: 'D&B-assigned (DUNS number); must be 9 digits' },
      { code: '47', description: 'FDA-assigned (FEI number); must be from 1 to 10 digits' },
    ],
    source:
      'SG v2.6 Tables 6-11 (mandatory), 6-12 (optional), 6-13 (identification codes); Table 6-10 and section 6.7 (each role once per PGA line; identification code and entity number sent together or not at all); section 6.9',
  },

  aoc: {
    conditional: [],
    optional: [
      {
        code: 'COS',
        description: 'Cosmetic Registration Number',
        condition: 'If Government Agency Program Code = "COS", then COS is optional. Qualifier syntax: 7N or 10N.',
      },
      {
        code: 'ERR',
        description: 'Entry Review Requested',
        condition: 'Indicator only; ERR is just used as an indicator, no data will follow (qualifier left blank).',
      },
    ],
    source: 'SG v2.6 Table 6-17; Table 6-16 and section 6.10 (PG23 optional; each AoC code once per line)',
  },
};
