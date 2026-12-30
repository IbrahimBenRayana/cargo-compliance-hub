/**
 * Medical Devices (DEV, processing NED and RED) — SG v2.6 chapter 11
 * ("Medical Devices Commodity Data Elements and Values", p.199-227).
 *
 * Records: Table 11-2 (p.199) and each section's status line (11.2-11.18).
 * The status line is the authority. PG55 (11.16) is described as optional
 * but "Not supported by FDA at this time" ("Multiple PG19 records should be
 * used"), so it is left out of every bucket. PG00 (11.18) has no status line;
 * its text calls it "an optional record".
 *
 * Intended use: Table 11-4 (p.202-203) and PG01 notes 2-5 (p.201-203). Note
 * 2 and Note 4: the intended use code is mandatory unless the line is
 * disclaimed. The SG change log has no DEV entry changing this; the rule
 * comes from the chapter notes. NED and RED share one list.
 *
 * AoC: Tables 11-17 to 11-21 (p.212-217). Table 11-18 maps each intended use
 * code to Mandatory / Conditional / Optional AoCs; that mapping is written
 * into each code's `condition`. Table 11-18 note *: "Conditional Affirmations
 * are required if applicable to the product being declared. For example, if
 * the product requires premarket clearance (510(k)), then PM# must be
 * provided." Tables 11-20 and 11-21 apply to DEV/RED only (radiation-emitting
 * medical devices; Table 11-1 note § and PG23 Note 2: both the device and the
 * radiation-emitting AoCs are sent under DEV/RED).
 *
 * Table 11-18 IUCs with no AoC in any column: 100.000, 110.000, 180.010,
 * 180.014, 940.000, 081.006.
 */
import type { FdaScenarioRules } from './types.js';

/** Note * of Table 11-18, appended to conditional-column mentions. */
const IF_APPLICABLE = 'conditional means required if applicable to the product (Table 11-18 note *)';

/** Tables 11-20 and 11-21 scope. */
const RED_2877 = 'DEV/RED only: required when Form FDA 2877 is required (a performance standard applies); send the declaration that applies (Table 11-20)';

export const DEV_RULES: FdaScenarioRules = {
  id: 'DEV',
  program: 'DEV',
  sgChapter: 11,
  // Table 11-1 (p.199), in table order.
  processingCodes: [
    { code: 'RED', description: 'Radiation Emitting Devices' },
    { code: 'NED', description: 'Non-Radiation Emitting Devices' },
  ],
  records: {
    // Status lines: PG01 11.2, PG02 11.3, PG06 11.4, PG10 11.6, PG19 11.7,
    // PG20 11.8, PG21 11.9, PG30 11.15 — "Mandatory".
    mandatory: ['PG01', 'PG02', 'PG06', 'PG10', 'PG19', 'PG20', 'PG21', 'PG30'],
    // PG07 11.5 (Note 1: optional for NED; for RED, brand name mandatory when
    // the device is subject to a performance standard and needs Form 2877),
    // PG23 11.10, PG26 11.13 (quantity optional for NED, mandatory for RED
    // when the product requires a 2877) — "Conditional".
    conditional: ['PG07', 'PG23', 'PG26'],
    // PG24 11.11, PG25 11.12, PG27 11.14, PG60 11.17 — "Optional"; PG00 11.18
    // described as optional. PG55 omitted: not supported by FDA (11.16).
    optional: ['PG24', 'PG25', 'PG27', 'PG60', 'PG00'],
    source: 'SG Table 11-2 and sections 11.2-11.18',
  },
  intendedUse: [
    {
      processing: ['NED', 'RED'],
      required: true,
      unkAllowed: true,
      codes: [
        // "Relevant Medical Device Import Scenarios" column, where printed, is
        // noted in the trailing comment.
        {
          code: '081.001',
          description:
            'Standard import of a foreign-manufactured device, accessories, or components regulated as a finished device; Import of refurbished device; Import of a reprocessed device',
        },
        { code: '081.002', description: 'Import of a foreign-manufactured device for domestic refurbishing' },
        {
          code: '081.003',
          description:
            'For Human Medical Use as Medical Device–domestically manufactured device that is part of a medical device convenience kit',
        },
        { code: '081.004', description: 'A foreign-manufactured device that is Part of a medical device convenience kit' },
        {
          code: '081.005',
          description:
            'Importation of a device constituent part (finished device) for use in a medical product regulated under a drug (CDER) application type (e.g., for use in an NDA/ANDA/BLA drug-device combination product).',
        },
        {
          // Applicable product codes: 80O--UG; 86N--FF; 86N--FG; 80N--XQ;
          // 90L--MB; 90L--MD; 80P--WC for General Wellness Products.
          code: '081.006',
          description:
            'Import of a medical device under enforcement discretion provisions per final guidance: https://www.fda.gov/regulatory-information/search-fda-guidance-documents/medical-device-data-systems-medical-image-storage-devices-and-medical-image-communications-devices; Import of a General Wellness Product per final guidance: https://www.fda.gov/regulatory-information/search-fda-guidance-documents/general-wellness-policy-low-risk-devices',
        },
        { code: '100.000', description: 'Importation for personal use, not for further sale or distribution into U.S. commerce' },
        // Scenario: includes import of device for trade show.
        { code: '110.000', description: 'For Public Exhibition or Display as a Non-Food Product' },
        { code: '140.000', description: 'For Charitable Organization Use as a Non-Food Product' },
        { code: '081.007', description: 'Component for further manufacturing into a finished medical device' },
        {
          code: '081.008',
          description:
            'Importation of a device component for use in a medical product regulated under a drug (CDER) application type (e.g., for use in an NDA/ANDA/BLA drug-device combination product).',
        },
        // Scenario: repair of medical device and re-exportation.
        { code: '170.000', description: 'For Repair of a Non-Food Product' },
        // Scenario: import of research or investigational use in vitro diagnostic device.
        {
          code: '180.010',
          description: 'For Research and Development as a Non-Food Product - For research and development as a medical device',
        },
        // Scenarios: device for non-clinical use/bench testing; device sample for customer evaluation.
        {
          code: '180.014',
          description: 'For Research and Development as a Non-Food Product – for bench testing or nonclinical research use',
        },
        {
          code: '180.015',
          description:
            'For Research and Development as a Non-Food Product – import of a medical device for clinical investigational use',
        },
        // Scenarios: refund/overstock; bench testing; CAPA plan investigation; recall.
        {
          code: '920.001',
          description: 'Import of a device that is US goods returned for refund/overstock (to manufacturer)',
        },
        { code: '920.002', description: 'Import of a device that is US goods returned for sale to a third party' },
        { code: '940.000', description: 'Import of a Compassionate Use/Emergency Use Device' },
        { code: '950.001', description: 'Import of a single-use device for domestic reprocessing' },
        { code: '950.002', description: 'Import of a multi-use device for domestic reprocessing' },
        // Scenarios: device for further processing and re-exportation; device or
        // accessory for further manufacturing into an export only medical device.
        { code: '970.000', description: 'Import for Export' },
        // Scenario: device component for further manufacturing into an export only medical device.
        { code: '970.001', description: 'Import for Export' },
      ],
      source: 'SG Table 11-4; Table 11-3 notes 2, 4 and 5',
    },
  ],
  entityRoles: {
    mandatory: [
      {
        code: 'MF',
        description: 'Manufacturer of goods',
        condition:
          'If IUC is 081.001, 081.002, or 081.004, the Manufacturer must be foreign; its country code in PG19/PG20 cannot be US (PG01 Note 3; Table 11-18 note +)',
      },
      { code: 'DEQ', description: 'Shipper' },
      {
        code: 'FD1',
        description: 'FDA Importer (Importer of Record)',
        condition: 'At least one PG21 with individual qualifier FD1 is required for each FDA line (section 11.9)',
      },
      {
        code: 'DII',
        description: 'Device Initial Importer',
        condition:
          'Must be in the US. When the DII is not required to register, the name and address of the US based firm receiving the goods is still required (21 CFR 807.3(g)) (Table 11-11 note *)',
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
          'Highly encouraged; if provided, only one PK per FDA line, sent as PG19/PG20/PG21 PK (FDA preferred) or as a PG21 with qualifier PK under another required entity (section 11.9)',
      },
    ],
    identificationCodes: [
      { code: '16', description: 'D&B-assigned (DUNS number); must be 9 digits' },
      { code: '47', description: 'FDA-assigned (FEI number); must be from 1 to 10 digits' },
    ],
    source: 'SG Tables 11-10, 11-11, 11-12, 11-13; section 11.9',
  },
  aoc: {
    conditional: [
      // Table 11-17 codes, required per Table 11-18 by intended use code.
      {
        code: 'PM#',
        description: 'Device Premarket Number',
        condition: `Conditional when IUC is 081.001, 081.002, 081.003, 081.004, 140.000, 170.000, 920.001, 920.002, 950.001 or 950.002 (${IF_APPLICABLE}, e.g. product requires 510(k)); optional when IUC is 081.007 (Table 11-18)`,
      },
      {
        code: 'DDM',
        description: 'Device Domestic Manufacturer',
        condition: `Required when IUC is 081.003, 920.001, 920.002, 950.001 or 970.001; conditional when IUC is 170.000 or 950.002 (${IF_APPLICABLE}) (Table 11-18)`,
      },
      {
        code: 'DEV',
        description: 'Device Foreign Manufacturer Registration Number',
        condition: `Required when IUC is 081.001, 081.002, 081.004, 140.000 or 970.000; conditional when IUC is 081.005 (${IF_APPLICABLE}) (Table 11-18)`,
      },
      {
        code: 'DFE',
        description: 'Device Foreign Exporter Registration Number',
        condition: `Required when IUC is 081.001, 081.002, 081.003, 081.004, 140.000, 920.002 or 970.000; conditional when IUC is 081.005, 170.000, 920.001, 950.001 or 950.002 (${IF_APPLICABLE}) (Table 11-18)`,
      },
      {
        code: 'CPT',
        description: 'Component Identifier',
        condition: 'Required when IUC is 081.007, 081.008 or 970.001 (Table 11-18)',
      },
      {
        code: 'IFE',
        description: 'Import For Export',
        condition:
          'Required when IUC is 970.000 or 970.001 (Table 11-18); also listed as optional for DEV/RED radiation-emitting devices (Table 11-21)',
      },
      {
        code: 'IDE',
        description: 'Investigational Device Exemption Number',
        condition: 'Required when IUC is 180.015 (Table 11-18)',
      },
      {
        code: 'IRC',
        description: 'Device Impact Resistance Lens Certification',
        condition: `Conditional when IUC is 081.001, 081.002, 081.003, 081.004, 140.000, 170.000, 920.001, 920.002, 950.001 or 950.002 (${IF_APPLICABLE}) (Table 11-18)`,
      },
      {
        code: 'KIT',
        description: 'Device Imported Kit of Finished Device',
        condition: 'Required when IUC is 081.003 or 081.004 (Table 11-18)',
      },
      {
        code: 'LST',
        description: 'Device Listing Number',
        condition: `Required when IUC is 081.001, 081.002, 081.003, 081.004, 140.000, 920.001, 920.002, 950.001, 970.000 or 970.001; conditional when IUC is 081.005, 170.000 or 950.002 (${IF_APPLICABLE}); optional when IUC is 081.007 (Table 11-18)`,
      },
      {
        code: 'DA',
        description:
          'New Drug Application Number or Abbreviated New Drug Application Number or Therapeutic Biologic Application Number',
        condition: `Conditional when IUC is 081.005 or 081.008 (${IF_APPLICABLE}) (Table 11-18)`,
      },
      {
        code: 'IND',
        description: 'Investigation New Drug Application Number',
        condition: `Conditional when IUC is 081.005 or 081.008 (${IF_APPLICABLE}) (Table 11-18)`,
      },
      {
        code: 'LWC',
        description: 'Electrode Lead Wire or Patient Cable',
        condition: `Conditional when IUC is 081.001, 081.002, 081.003, 081.004, 140.000, 170.000, 920.001, 920.002, 950.001 or 950.002 (${IF_APPLICABLE}) (Table 11-18)`,
      },
      // Table 11-20 (DEV/RED, Form FDA 2877 declarations). Description is the
      // "Text on 2877" column; qualifier from the "Qualifier" column.
      {
        // Qualifier: date, format MM/YYYY.
        code: 'RA1',
        description: '1. Was manufactured prior to the effective date of any applicable standard. Date of Manufacture.',
        condition: RED_2877,
      },
      {
        // Qualifier: text, reason for exclusion (e.g. DOD exemption).
        code: 'RA2',
        description:
          '2. Are excluded by the applicability clause or definition in the standard or by FDA written guidance. Specify reason for exclusion.',
        condition: RED_2877,
      },
      {
        // Qualifier: none.
        code: 'RA3',
        description:
          '3. Are personal household goods of an individual entering the U.S. or being returned to a U.S. resident (Limit: 3 of each product type)',
        condition: RED_2877,
      },
      {
        // Qualifier: none.
        code: 'RA4',
        description:
          '4. Are property of a party residing outside the U.S. and will be returned to the owner after repair or servicing.',
        condition: RED_2877,
      },
      {
        // Qualifier: text, description of the end-product (e.g. Laser Diode).
        code: 'RA5',
        description: '5. Are components or subassemblies to be used in manufacturing or as replacement parts',
        condition: RED_2877,
      },
      {
        // Qualifier: none.
        code: 'RA6',
        description:
          '6. Are prototypes intended for ongoing product development by the importing firms, are labeled “FOR TEST/EVALUATION ONLY” and will be exported, destroyed, or held for future testing – there is a quantity limit for this option-stated on the back of the 2877 (page 2)',
        condition: RED_2877,
      },
      {
        // Qualifier: text, description of the end-product.
        code: 'RA7',
        description:
          '7. Are being reprocessed in accordance with P.L. 104-134 or other FDA guidance, are labeled “FOR EXPORT ONLY” and will not be sold, distributed or transferred without FDA approval.',
        condition: RED_2877,
      },
      {
        // Qualifier: none.
        code: 'RB1',
        description: 'B1. Comply with the performance standards-1. Last annual report or Product/Initial Report',
        condition: `${RED_2877}. If RB1 is entered, then either ACC or ANC is required`,
      },
      {
        // Qualifier: text, reason the product complies.
        code: 'RB2',
        description:
          'B2. Comply with the performance standards-2. Unknown manufacturer/report number. State reason:',
        condition: RED_2877,
      },
      {
        // Qualifier: none. Marked ± (additional information may be needed at entry).
        code: 'RC1',
        description:
          'C1. Do not comply with performance standards; are being held under a temporary import bond; will not be introduced into commerce, will be used under a radiation protection plan, and will be destroyed or exported under U.S. Customs Supervision when the mission is complete – 1. Research, Investigations/Studies, or Training (Attach Form FDA 766)',
        condition: RED_2877,
      },
      {
        // Qualifier: text, dates and use restriction. "– 1." is as printed.
        code: 'RC2',
        description:
          'C2. Do not comply with performance standards; are being held under a temporary import bond; will not be introduced into commerce, will be used under a radiation protection plan, and will be destroyed or exported under U.S. Customs Supervision when the mission is complete – 1. Trade Show/Demonstration; List dates and use restrictions',
        condition: RED_2877,
      },
      {
        // Qualifier: none. Marked ±.
        code: 'RD1',
        description:
          'D1. Do not comply with performance standards; are held and will remain under bond; and will not be introduced into commerce until notification is received from FDA that products have been brought into compliance in accordance with an FDA approved petition. (Refer to the Form FDA 766) -1. Approved Petition is attached.',
        condition: RED_2877,
      },
      {
        // Qualifier: none. Marked ±.
        code: 'RD2',
        description:
          'D2. Do not comply with performance standards; are held and will remain under bond; and will not be introduced into commerce until notification is received from FDA that products have been brought into compliance in accordance with an FDA approved petition. (Refer to the Form FDA 766) – 2. Petition request is attached.',
        condition: RED_2877,
      },
      {
        // Qualifier: date form 766 will be provided, due within 60 days of submission.
        code: 'RD3',
        description:
          'D3. Do not comply with performance standards; are held and will remain under bond; and will not be introduced into commerce until notification is received from FDA that products have been brought into compliance in accordance with an FDA approved petition. (Refer to the Form FDA 766) – 3. Request will be submitted within 60 days.',
        condition: RED_2877,
      },
      {
        // Qualifier syntax: 7 or 11 characters, nnXnnnn-nnn (n digit, X letter
        // or digit, '-nnn' optional supplement number).
        code: 'ACC',
        description: 'Product Report accession number',
        condition: `${RED_2877}. If ACC is entered, then RB1 is required`,
      },
      {
        // Qualifier syntax: as ACC.
        code: 'ANC',
        description: 'Annual Report accession number',
        condition: `${RED_2877}. If ANC is entered, then RB1 is required`,
      },
    ],
    optional: [
      {
        code: 'DI',
        description: 'Device Identifier (part of the Unique Device Identifier, UDI)',
        condition:
          'Optional when IUC is 081.001, 081.002, 081.003, 081.004, 140.000, 170.000, 920.001, 920.002, 950.001 or 950.002 (Table 11-18; Table 11-19)',
      },
      {
        code: 'ERR',
        description: 'Entry Review Requested',
        condition: 'Indicator only (Tables 11-19 and 11-21)',
      },
      // Table 11-21: DEV/RED only.
      { code: 'MDL', description: 'Model Number of the Product', condition: 'DEV/RED only (Table 11-21)' },
      {
        code: 'CCM',
        description: 'EPRC Certified Component Manufacturer',
        condition:
          'DEV/RED only; qualifier is the name of the certified component manufacturer, used where the certifying component manufacturer (diagnostic x-ray systems and major components) differs from the manufacturer shipping the entire system (Table 11-21)',
      },
    ],
    source: 'SG Tables 11-17, 11-18, 11-19, 11-20, 11-21; PG23 notes 1-2',
  },
};
