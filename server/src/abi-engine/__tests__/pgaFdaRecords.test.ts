/**
 * PGA records added for the FDA module (docs/specs/fda-pga.md, task 1):
 * PG04, PG14, PG24, PG28 layouts; PG14/PG24/PG25/PG28 emitted by the line
 * builder; PG60 continuation for values longer than their field.
 *
 * Layouts are asserted digit-for-digit against the "Participating
 * Government Agencies Message Set" chapter (July 01, 2026, page refs) and
 * the FDA Supplemental Guide v2.6 (section/table refs).
 */
import { describe, it, expect } from 'vitest';
import { buildPgaLine, type PgaDataSet, type PgaLineInput } from '../pga/builder.js';
import { INPUT_PG04, INPUT_PG14, INPUT_PG24, INPUT_PG28 } from '../pga/recordDefs.js';
import { writeRecord, RecordCodecError } from '../records/codec.js';

// ── Record layouts ─────────────────────────────────────────

describe('PGA record layouts added for FDA', () => {
  it('PG04 constituent element (p.23): Y(5) name(6-56) qty 12N(57-68) uom(69-73) percent 7N(74-80)', () => {
    const line = writeRecord(INPUT_PG04, {
      constituentActiveIngredientQualifier: 'Y',
      constituentElementName: 'ACETAMINOPHEN',
      constituentElementQuantity: '000000050000', // 500.00
      constituentElementUnitOfMeasure: 'MG',
      constituentElementPercent: '0090000', // 9% (Note 1)
    });
    expect(line).toBe('PG04Y' + 'ACETAMINOPHEN'.padEnd(51) + '000000050000' + 'MG   ' + '0090000');
    expect(line).toHaveLength(80);
  });

  it('PG14 LPCO (p.32), as FDA uses it for a PN confirmation number (SG 10.7, Table 10-10)', () => {
    const line = writeRecord(INPUT_PG14, {
      lpcoTransactionType: '1',
      lpcoType: 'PNC',
      lpcoNumber: '123456789012',
    });
    // type(5) LPCO type(6-8) number(9-41); date, quantity, uom, exemption blank.
    expect(line).toBe('PG141PNC' + '123456789012'.padEnd(33) + ' '.repeat(39));
    expect(line).toHaveLength(80);
  });

  it('PG14 full layout: date qualifier(42) date(43-50) quantity 16N(51-66) uom(67-71) exemption(72-80)', () => {
    const line = writeRecord(INPUT_PG14, {
      lpcoTransactionType: '2',
      lpcoType: 'ABC',
      lpcoNumber: 'PERMIT-77',
      lpcoDateQualifier: '1',
      lpcoDate: '12312027',
      lpcoQuantity: '0000000000150000', // 15.0000
      lpcoUnitOfMeasure: 'KG',
      exemptionCode: 'EX1',
    });
    expect(line).toBe(
      'PG142ABC' + 'PERMIT-77'.padEnd(33) + '1' + '12312027' + '0000000000150000' + 'KG   ' + 'EX1'.padEnd(9)
    );
  });

  it('PG24 remarks (p.40): type(5-7) code(8-12) text(13-80); FDA uses only GEN with text (SG 5.12)', () => {
    const line = writeRecord(INPUT_PG24, { remarksTypeCode: 'GEN', remarksText: 'SAMPLES FOR TRADE SHOW' });
    expect(line).toBe('PG24GEN' + ' '.repeat(5) + 'SAMPLES FOR TRADE SHOW'.padEnd(68));
    expect(line).toHaveLength(80);
  });

  it('PG28 (p.44): dims 4N x3 (5-16) tracking code(17-20) tracking number(21-70) filler(71-80)', () => {
    const line = writeRecord(INPUT_PG28, {
      containerDimension1: '0307', // 3 7/16 in
      containerDimension2: '0408',
      trackingNumberCode: 'FDE',
      trackingNumber: '771234567890',
    });
    expect(line).toBe('PG28' + '0307' + '0408' + '    ' + 'FDE ' + '771234567890'.padEnd(50) + ' '.repeat(10));
    expect(line).toHaveLength(80);
  });
});

// ── Builder: FDA food, PN previously filed (SG chapter 10) ─

const FOOD_PN_FILED: PgaDataSet = {
  kind: 'data',
  agencyCode: 'FDA',
  programCode: 'FOO',
  processingCode: 'NSF',
  product: { codes: [{ qualifier: 'FDP', number: '24AFT02' }] },
  sources: [{ typeCode: '39', countryCode: 'MX' }],
  productName: 'CANNED PEACHES',
  lpcos: [{ transactionType: '1', typeCode: 'PNC', number: '123456789012' }],
  entities: [
    {
      roleCode: 'FD1',
      name: 'SIGMA IMPORTS LLC',
      address1: '100 MAIN ST',
      city: 'HOUSTON',
      stateProvince: 'TX',
      country: 'US',
      zip: '77002',
    },
  ],
  remarks: [{ typeCode: 'GEN', text: 'RETAIL PACK' }],
  lots: [{ lotQualifier: '1', lotNumber: 'LOT2026A' }],
  quantities: [{ qualifier: 1, quantityHundredths: 1000, uom: 'CS' }],
  dimensionsAndTracking: { containerDimensions: ['0307', '0408'] },
  arrival: { status: 'A', dateMMDDCCYY: '01202027' },
};

describe('buildPgaLine — FDA food with PN previously filed (SG chapter 10)', () => {
  it('emits PG14, PG24, PG25 and PG28 in the FDA guide record order', () => {
    const lines = buildPgaLine({ commercialDescription: 'CANNED PEACHES IN SYRUP', sets: [FOOD_PN_FILED] });
    expect(lines.map((l) => l.slice(0, 4))).toEqual([
      'OI  ',
      'PG01',
      'PG02',
      'PG06',
      'PG10',
      'PG14',
      'PG19',
      'PG20',
      'PG24',
      'PG25',
      'PG26',
      'PG28',
      'PG30',
    ]);
    expect(lines[5]).toBe('PG141PNC' + '123456789012'.padEnd(33) + ' '.repeat(39));
    expect(lines[8]).toBe('PG24GEN' + ' '.repeat(5) + 'RETAIL PACK'.padEnd(68));
    expect(lines[9]).toBe('PG25' + ' '.repeat(10) + '1' + 'LOT2026A'.padEnd(25) + ' '.repeat(40));
    expect(lines[11]).toBe('PG28' + '03070408' + ' '.repeat(68));
    for (const line of lines) expect(line).toHaveLength(80);
  });

  it('PG25 zero-fills temperature, line value and unit value and flags negatives (p.41)', () => {
    const lines = buildPgaLine({
      commercialDescription: 'FROZEN SHRIMP',
      sets: [
        {
          ...FOOD_PN_FILED,
          lpcos: undefined,
          remarks: undefined,
          dimensionsAndTracking: undefined,
          lots: [
            {
              temperatureQualifier: 'F',
              degreeType: 'C',
              temperatureHundredths: -1850,
              recordingLocation: 'A',
              lotQualifier: '1',
              lotNumber: 'LOT2026A',
              productionStartMMDDCCYY: '01012026',
              productionEndMMDDCCYY: '01152026',
              lineValueDollars: 12000,
              unitValueHundredths: 550,
            },
          ],
        },
      ],
    });
    const pg25 = lines.find((l) => l.startsWith('PG25'));
    expect(pg25).toBe('PG25FCX001850A1' + 'LOT2026A'.padEnd(25) + '0101202601152026000000012000000000000550');
  });

  it('PG28 carries an express courier tracking number in place of the bill (SG 9.18)', () => {
    const lines = buildPgaLine({
      commercialDescription: 'SPICES',
      sets: [{ ...FOOD_PN_FILED, dimensionsAndTracking: { trackingCode: 'FDE', trackingNumber: '771234567890' } }],
    });
    expect(lines.find((l) => l.startsWith('PG28'))).toBe(
      'PG28' + ' '.repeat(12) + 'FDE ' + '771234567890'.padEnd(50) + ' '.repeat(10)
    );
  });

  it('PG14 zero-fills the LPCO quantity to 16N with four implied decimals (p.32)', () => {
    const lines = buildPgaLine({
      commercialDescription: 'TEST',
      sets: [
        {
          ...FOOD_PN_FILED,
          lpcos: [{ transactionType: '2', typeCode: 'ABC', number: 'P-1', quantityTenThousandths: 150000, uom: 'KG' }],
        },
      ],
    });
    expect(lines.find((l) => l.startsWith('PG14'))).toBe(
      'PG142ABC' + 'P-1'.padEnd(33) + ' ' + ' '.repeat(8) + '0000000000150000' + 'KG   ' + ' '.repeat(9)
    );
  });
});

// ── PG60 continuation ──────────────────────────────────────

describe('buildPgaLine — PG60 continuation of long values (p.58; SG Table 5-30)', () => {
  const withEntity = (entity: PgaDataSet['entities'][number], extra: Partial<PgaDataSet> = {}): PgaLineInput => ({
    commercialDescription: 'TEST',
    sets: [
      {
        kind: 'data',
        agencyCode: 'FDA',
        programCode: 'FOO',
        product: { codes: [{ qualifier: 'FDP', number: '24AFT02' }] },
        entities: [entity],
        ...extra,
      },
    ],
  });

  it('continues a long entity name (ENA) and address line 1 (AD1) right after the PG19', () => {
    const name = 'INTERNATIONAL CONSOLIDATED FRUIT PACKERS COOPERATIVE';
    const address1 = '1200 INDUSTRIAL PARK AVENUE NORTH';
    const lines = buildPgaLine(withEntity({ roleCode: 'MF', name, address1, city: 'MONTERREY', country: 'MX' }));
    const at = lines.findIndex((l) => l.startsWith('PG19'));
    // Split at the last space that fits; the space opens the continuation,
    // so the text rejoins exactly whether the parts are concatenated raw or
    // trimmed and joined with a space.
    expect(lines[at]).toBe(
      'PG19MF ' + ' '.repeat(18) + 'INTERNATIONAL CONSOLIDATED FRUIT'.padEnd(32) + '1200 INDUSTRIAL PARK'.padEnd(23)
    );
    expect(lines[at + 1]).toBe('PG60ENA' + ' PACKERS COOPERATIVE'.padEnd(73));
    expect(lines[at + 2]).toBe('PG60AD1' + ' AVENUE NORTH'.padEnd(73));
    expect(lines[at + 3].startsWith('PG20')).toBe(true);
  });

  it('continues address line 2 (AD2) and city (ECI) right after the PG20', () => {
    const lines = buildPgaLine(
      withEntity({
        roleCode: 'MF',
        name: 'ACME',
        address2: 'BUILDING 7 SOUTH WAREHOUSE COMPLEX GATE 4',
        city: 'SAN PEDRO GARZA GARCIA NUEVO LEON',
        country: 'MX',
      })
    );
    const at = lines.findIndex((l) => l.startsWith('PG20'));
    expect(lines[at].slice(4, 36)).toBe('BUILDING 7 SOUTH WAREHOUSE'.padEnd(32));
    expect(lines[at].slice(41, 62)).toBe('SAN PEDRO GARZA'.padEnd(21));
    expect(lines[at + 1]).toBe('PG60AD2' + ' COMPLEX GATE 4'.padEnd(73));
    expect(lines[at + 2]).toBe('PG60ECI' + ' GARCIA NUEVO LEON'.padEnd(73));
  });

  it('continues a long contact name (INA) and splits an email mid-string (EMA) after the PG21', () => {
    const email = 'IMPORT.COMPLIANCE.DEPARTMENT@SIGMAIMPORTS-HOLDINGS.COM';
    const lines = buildPgaLine(
      withEntity({
        roleCode: 'FD1',
        name: 'SIGMA IMPORTS LLC',
        contacts: [{ qualifier: 'FD1', name: 'MARIA DEL CARMEN RODRIGUEZ LOPEZ', emailOrFax: email }],
      })
    );
    const at = lines.findIndex((l) => l.startsWith('PG21'));
    expect(lines[at]).toBe('PG21FD1' + 'MARIA DEL CARMEN'.padEnd(23) + ' '.repeat(15) + email.slice(0, 35));
    expect(lines[at + 1]).toBe('PG60INA' + ' RODRIGUEZ LOPEZ'.padEnd(73));
    expect(lines[at + 2]).toBe('PG60EMA' + email.slice(35).padEnd(73));
  });

  it('continues a long trade name (TBN) right after the PG07', () => {
    const lines = buildPgaLine(
      withEntity(
        { roleCode: 'FD1', name: 'SIGMA' },
        { item: { tradeName: 'GRANDMA ROSITAS ORIGINAL HOMESTYLE MOLE POBLANO SAUCE' } }
      )
    );
    const at = lines.findIndex((l) => l.startsWith('PG07'));
    expect(lines[at].slice(4, 39)).toBe('GRANDMA ROSITAS ORIGINAL HOMESTYLE'.padEnd(35));
    expect(lines[at + 1]).toBe('PG60TBN' + ' MOLE POBLANO SAUCE'.padEnd(73));
  });

  it('emits no PG60 when every value fits (existing scenario bytes stay identical)', () => {
    const lines = buildPgaLine(withEntity({ roleCode: 'FD1', name: 'SIGMA IMPORTS LLC', address1: '100 MAIN ST' }));
    expect(lines.some((l) => l.startsWith('PG60'))).toBe(false);
  });

  it('rejects a value too long for its field plus one PG60', () => {
    expect(() => buildPgaLine(withEntity({ roleCode: 'MF', name: 'X'.repeat(32 + 74) }))).toThrow(/PG60/);
  });
});

// ── Structural rejections for the new records ──────────────

describe('buildPgaLine — rejections for PG14, PG24, PG25, PG28', () => {
  const set = (extra: Partial<PgaDataSet>): PgaLineInput => ({
    commercialDescription: 'TEST',
    sets: [
      {
        kind: 'data',
        agencyCode: 'FDA',
        programCode: 'FOO',
        product: { codes: [{ qualifier: 'FDP', number: '24AFT02' }] },
        entities: [],
        ...extra,
      },
    ],
  });

  it('rejects a PG24 remarks type without a remarks code or text (p.40)', () => {
    expect(() => buildPgaLine(set({ remarks: [{ typeCode: 'GEN' }] }))).toThrow(/PG24/);
  });

  it('rejects PG28 dimensions that are not 4 digits of inches and sixteenths (p.44)', () => {
    expect(() => buildPgaLine(set({ dimensionsAndTracking: { containerDimensions: ['307', '0408'] } }))).toThrow(
      RecordCodecError
    );
    expect(() => buildPgaLine(set({ dimensionsAndTracking: { containerDimensions: ['0316', '0408'] } }))).toThrow(
      /16ths/
    );
  });

  it('rejects more than three PG28 dimensions', () => {
    expect(() =>
      buildPgaLine(set({ dimensionsAndTracking: { containerDimensions: ['0100', '0100', '0100', '0100'] } }))
    ).toThrow(/PG28/);
  });

  it('rejects a PG28 tracking code without a tracking number', () => {
    expect(() => buildPgaLine(set({ dimensionsAndTracking: { trackingCode: 'FDE' } }))).toThrow(/tracking/);
  });

  it('rejects a PG25 temperature without a degree type (p.41)', () => {
    expect(() => buildPgaLine(set({ lots: [{ temperatureHundredths: 400 }] }))).toThrow(/degree/);
  });
});
