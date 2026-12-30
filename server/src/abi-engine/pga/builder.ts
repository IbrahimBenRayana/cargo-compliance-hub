/**
 * PGA Message Set line builder — assembles the OI + PG-record set for one
 * CBP entry line (HTS code) from a typed input, per the "Participating
 * Government Agencies Message Set" chapter, July 01, 2026
 * (docs/abi-engine/specs/pga/pga-message-set-2026-07.pdf).
 *
 * Output is the record lines that follow the AE 50-record (or SE 60-record)
 * for one tariff line (p.13). AE integration happens separately — this
 * builder only produces the 80-char lines.
 *
 * Structure rules implemented from the chapter:
 * - Exactly one OI per HTS code (p.13, p.16); the OI precedes the PG set.
 * - Each PgaSet is one PGA line: a PG01 followed by its child records in
 *   the parent-child order of the relationship model (p.61-64) — product
 *   detail (PG02, PG06, PG07/PG08, PG10), then entity trios PG19→PG20→PG21
 *   (+ entity-scoped PG23 affirmations) repeated per entity (never grouped
 *   by record id, p.63-64), then PG22, then shipment-level PG23
 *   affirmations, then line-level PG26, PG27 and PG30.
 * - PGA Line Number starts at 001 for a given Agency Code, increments on
 *   each subsequent PG01 for that same agency, and restarts at 001 when
 *   the agency code changes (p.13, p.65). AMBIGUITY: the chapter does not
 *   say what happens if an agency's sets are non-contiguous (e.g. FDA,
 *   EPA, FDA); "restart at 001 when the Agency code changes" is read
 *   literally here, so numbering is per contiguous run of the same agency.
 * - Disclaimer sets: if a disclaimer is provided in the PG01 record, then
 *   only the OI and PG01 records are required (p.21, p.63) — the
 *   discriminated union makes it impossible to attach other records to a
 *   disclaimer set.
 * - One PG02 'P' per PGA line (p.21) — each data set has exactly one
 *   product; multiple product codes of the SAME qualifier at product level
 *   would force a new PGA line (p.21) and are rejected.
 * - PG26 can be repeated up to six times, outermost (level 1) to innermost;
 *   the last quantity is the base quantity (p.42).
 * - PG08 must be used in conjunction with the PG07, and all its numbers
 *   are of the type designated by the PG07 qualifier (p.29).
 * - PG14, PG24, PG25 and PG28 follow the FDA Supplemental Guide v2.6
 *   record order (each program chapter lists PG10, PG13/PG14, PG19-PG23,
 *   PG24, PG25, PG26, PG27, PG28, PG30): PG14 after the product detail and
 *   before the entities; PG24 and PG25 after the PG23s; PG28 after PG27.
 *   The chapter's proximity note (p.61) lets PG14 parent a group; the
 *   CERT run for FDA (docs/specs/fda-pga.md task 12) confirms the order.
 * - PG60 continuation (p.58; FDA SG Table 5-30): a value longer than its
 *   field is cut at the last space that fits and the rest goes in a PG60
 *   placed immediately after the record it continues (ENA, AD1 after PG19;
 *   AD2, ECI after PG20; INA, EMA after PG21; TBN after PG07). The space
 *   opens the continuation, so the text rejoins exactly whether ACE joins
 *   the parts raw or trims and re-spaces them; with no space in reach the
 *   cut falls at the field width. One PG60 per value; longer is rejected.
 *
 * Numeric fields are zero-filled to full width per the chapter's formatting
 * rules (p.14: N = right justify and zero-fill); unused numeric fields are
 * space filled (also p.14), which the codec does when a value is omitted.
 */
import { writeRecord, RecordCodecError, type CodecIssue } from '../records/codec.js';
import {
  INPUT_OI,
  INPUT_PG01,
  INPUT_PG02,
  INPUT_PG06,
  INPUT_PG07,
  INPUT_PG08,
  INPUT_PG10,
  INPUT_PG14,
  INPUT_PG19,
  INPUT_PG20,
  INPUT_PG21,
  INPUT_PG22,
  INPUT_PG23,
  INPUT_PG24,
  INPUT_PG25,
  INPUT_PG26,
  INPUT_PG27,
  INPUT_PG28,
  INPUT_PG30,
  INPUT_PG60,
} from './recordDefs.js';

// ── Input types ────────────────────────────────────────────

/** PG01 position-80 disclaimer codes (p.19-20). */
export type PgaDisclaimerCode = 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G';

/**
 * Disclaimer-only PGA line: OI + PG01 with the disclaimer code in position
 * 80 and nothing else (p.21: "If a disclaimer is provided in the PG01
 * record, then only the OI and PG01 records are required").
 */
export interface PgaDisclaimerSet {
  kind: 'disclaimer';
  /** Government agency code, e.g. FDA, EPA (Appendix V). */
  agencyCode: string;
  /** Government agency program code, e.g. FOO (Appendix PGA). */
  programCode: string;
  /** Government agency processing code, e.g. CCW (Appendix PGA). */
  processingCode?: string;
  disclaimerCode: PgaDisclaimerCode;
}

/** One qualifier/number pair for PG01 (globally unique) or PG02 codes. */
export interface PgaProductCode {
  /** e.g. FDP (FDA product code), SKU, CAS. */
  qualifier: string;
  number: string;
}

/** PG21 individual contact; follows the entity's PG19/PG20 records. */
export interface PgaContact {
  /** Type of party the individual represents (PG19 role codes), e.g. FD1, PK. */
  qualifier?: string;
  name?: string;
  telephone?: string;
  emailOrFax?: string;
}

/**
 * One PG23 FDA affirmation of compliance (or another agency's AoC). For
 * 'indicator only' AoC codes leave the qualifier undefined (FDA guide
 * Table 9-20).
 */
export interface PgaAffirmation {
  /** AoC code, e.g. PFR, VES, VFT, CAN (Appendix PGA FDA AoC codes). */
  code: string;
  /** AoC qualifier — the affirmed value (registration number, vessel name…). */
  qualifier?: string;
}

/** One PG19→PG20→PG21… entity trio. */
export interface PgaEntity {
  /** e.g. MF, DEQ, FD1, DP (Appendix PGA entity role codes). */
  roleCode: string;
  /** Entity identification code, e.g. 16 (DUNS), 47 (FEI). */
  identificationCode?: string;
  /** Identifier for the entity (DUNS/FEI/FIRMS/manufacturer number). */
  number?: string;
  name?: string;
  address1?: string;
  // PG20 fields — the PG20 is emitted when any of these is present.
  address2?: string;
  aptSuite?: string;
  city?: string;
  stateProvince?: string;
  country?: string;
  zip?: string;
  /** PG21 individuals for this entity, emitted after its PG19/PG20. */
  contacts?: PgaContact[];
  /**
   * PG23 affirmations of compliance tied to this entity (e.g. PFR on the
   * MF — FDA guide Table 9-21 note: entity-role AoC codes ride with the
   * PG19 entity they affirm), emitted after the entity's PG19/PG20/PG21.
   */
  affirmations?: PgaAffirmation[];
}

/** PG06 source (origin) / processing data. */
export interface PgaSourceCountry {
  /** e.g. 39 (country of production), 262 (place of growth), HRV (Lacey harvest). */
  typeCode: string;
  /** ISO country (XZ / ZZ special values per p.26). */
  countryCode?: string;
  geographicLocation?: string;
  /** MMDDCCYY. */
  processingStartDate?: string;
  /** MMDDCCYY. */
  processingEndDate?: string;
  processingTypeCode?: string;
  processingDescription?: string;
}

/** PG07 (+ PG08 overflow) trade name / model / item identity data. */
export interface PgaItemIdentity {
  tradeName?: string;
  model?: string;
  /** MMCCYY; zero-fill MM for century+year only (p.28). */
  manufactureMonthYear?: string;
  /** e.g. VIN, serial-number qualifier (Appendix PGA). */
  numberQualifier?: string;
  number?: string;
  /** Additional identity numbers of the same qualifier — PG08 records, 4 per record (p.29). */
  additionalNumbers?: string[];
}

/** One PG26 packaging level. */
export interface PgaQuantity {
  /** Packaging level, 1 = outermost … 6 = innermost (p.42). */
  qualifier: 1 | 2 | 3 | 4 | 5 | 6;
  /** Integer quantity in hundredths (two implied decimals): 277.34 → 27734. */
  quantityHundredths: number;
  /** Unit of measure for the level, e.g. CS, PCS. */
  uom: string;
}

/** PG30 inspection / anticipated arrival data. */
export interface PgaArrival {
  /** R, S, P, L, N, A (anticipated arrival), I, F — p.48. */
  status: 'R' | 'S' | 'P' | 'L' | 'N' | 'A' | 'I' | 'F';
  /** MMDDCCYY. */
  dateMMDDCCYY?: string;
  /** Military time HHMM, 0001-2400. */
  timeHHMM?: string;
  /** FIRMS/facility/DUNS/port code (4AN). */
  locationCode?: string;
  location?: string;
}

/** One PG22 substantiating-document / conformance declaration. */
export interface PgaConformance {
  importersSubstantiatingDocument?: 'Y';
  documentIdentifier?: string;
  /** PGA form box number, e.g. 2B. */
  conformanceDeclaration?: string;
  /** Entity making the declaration (PG19 role codes). */
  entityRoleCode?: string;
  declarationCode?: string;
  declarationCertification?: 'Y';
  /** MMDDCCYY. */
  dateOfSignature?: string;
  invoiceNumber?: string;
  complianceDescription?: string;
}

/**
 * One PG14 license, permit, certificate or other (p.32). FDA's Prior Notice
 * confirmation number when PN was filed separately is
 * `{ transactionType: '1', typeCode: 'PNC', number: <12 digits> }` (SG 10.7).
 */
export interface PgaLpco {
  /** 1 = single use, 2 = continuous, 3 = general. */
  transactionType?: '1' | '2' | '3';
  /** Appendix PGA LPCO Type Code, e.g. PNC, POV. */
  typeCode?: string;
  number?: string;
  /** 1 = expiration, 2 = effective, 3 = issued or signed, 4 = application received. */
  dateQualifier?: '1' | '2' | '3' | '4';
  /** MMDDCCYY. */
  dateMMDDCCYY?: string;
  /** Integer quantity in ten-thousandths (four implied decimals): 15 → 150000. */
  quantityTenThousandths?: number;
  /** ACE Appendix B unit of measure. */
  uom?: string;
  /** Appendix PGA exemption code. */
  exemptionCode?: string;
}

/** One PG24 remark (p.40). FDA: type GEN with free text only, one per line. */
export interface PgaRemark {
  typeCode?: string;
  code?: string;
  text?: string;
}

/** One PG25 temperature / lot / value record (p.41). */
export interface PgaLot {
  /** A ambient, F frozen, R refrigerated, D dry ice, H fresh, U uncontrolled, P flashpoint. */
  temperatureQualifier?: string;
  degreeType?: 'F' | 'C' | 'K';
  /** Signed integer in hundredths of a degree: -18.5 → -1850. */
  temperatureHundredths?: number;
  /** A, B or C. */
  recordingLocation?: string;
  /** 1 manufacturer, 2 seller, 3 grower, 4 producer. */
  lotQualifier?: '1' | '2' | '3' | '4';
  lotNumber?: string;
  /** MMDDCCYY. */
  productionStartMMDDCCYY?: string;
  /** MMDDCCYY. */
  productionEndMMDDCCYY?: string;
  /** Whole dollars. */
  lineValueDollars?: number;
  /** Integer in cents (two implied decimals). */
  unitValueHundredths?: number;
}

/**
 * PG28 (p.44): container dimensions (FDA: acidified and low-acid canned
 * food only) and/or an express courier package tracking number.
 */
export interface PgaDimensionsAndTracking {
  /** Two or three 4-digit `IISS` values: whole inches then sixteenths (00-15). */
  containerDimensions?: string[];
  /** Carrier SCAC/IATA or ITN (4AN). FDA: leave blank when the courier has none. */
  trackingCode?: string;
  trackingNumber?: string;
}

/**
 * Data-bearing PGA line. Covers the FDA minimal sets: PG01, PG02 'P' with
 * an FDP product code, PG06 source country, PG10 product name, the
 * PG19/PG20/PG21 entity trios (MF/DEQ/FD1/DP), PG26 quantities and PG30
 * anticipated arrival — plus PG07/PG08 item identity and PG22 conformance
 * declarations for other agencies (DOT HS-7 style).
 */
export interface PgaDataSet {
  kind: 'data';
  /** Government agency code, e.g. FDA, EPA (Appendix V). */
  agencyCode: string;
  /** Government agency program code, e.g. FOO (Appendix PGA). */
  programCode: string;
  /** Government agency processing code, e.g. CCW (Appendix PGA). */
  processingCode?: string;
  // Remaining PG01 data elements.
  electronicImageSubmitted?: string;
  confidentialIndicator?: 'Y';
  /** PG01 globally unique product id (GTIN/UPC); non-global codes go on the PG02. */
  globallyUniqueProductId?: PgaProductCode;
  /** Appendix R intended use code, e.g. 081.006. */
  intendedUseCode?: string;
  /** Free-text description when the 980.000 "other use" code is used. */
  intendedUseDescription?: string;
  /**
   * PG02 'P' product codes — 1 to 3 pairs with DISTINCT qualifiers (same
   * qualifier twice at product level forces a new PGA line, p.21).
   * Component-level ('C') reporting is not yet modelled.
   */
  product?: { codes: PgaProductCode[] };
  /** PG06 records, one per source/country (repeat per Lacey country of harvest). */
  sources?: PgaSourceCountry[];
  /** PG07 (+PG08) trade name / model / serial-number data. */
  item?: PgaItemIdentity;
  /** PG10 commodity characteristic description (FDA: common/market product name). */
  productName?: string;
  /**
   * Full PG10 characteristic rows (NHTSA: category type/code + V-qualifier
   * rows, e.g. OFFTYP/OFF1 and V06 model-year CCYY — NHTSA guide Notes
   * 16-19). Emitted after `productName`'s PG10 when both are present.
   */
  characteristics?: {
    categoryTypeCode?: string;
    categoryCode?: string;
    commodityQualifierCode?: string;
    characteristicQualifier?: string;
    characteristicDescription?: string;
  }[];
  /**
   * PG14 LPCO records, emitted after the product detail and before the
   * entities (FDA guide order). FDA: at most one per line (PNC or POV).
   */
  lpcos?: PgaLpco[];
  /** PG19→PG20→PG21 trios, emitted in order, one trio per entity (p.63-64). */
  entities: PgaEntity[];
  /** PG22 conformance/substantiating-document declarations. */
  conformance?: PgaConformance[];
  /**
   * Shipment-level PG23 affirmations of compliance (e.g. FDA VES vessel
   * name, VFT voyage number for a prior-notice combined entry), emitted
   * after the entities/PG22 and before the PG26 packaging levels.
   */
  affirmations?: PgaAffirmation[];
  /** PG24 remarks, after the PG23s. FDA: one, type GEN. */
  remarks?: PgaRemark[];
  /** PG25 temperature / lot / value records, after PG24 and before PG26. */
  lots?: PgaLot[];
  /** PG26 packaging levels, outermost first, max 6; last is the base quantity (p.42). */
  quantities?: PgaQuantity[];
  /**
   * PG27 shipping container numbers, three per record (p.43); emitted
   * after PG26 and before PG30. Required for FDA PN containerized cargo.
   */
  containers?: string[];
  /** PG28 container dimensions and/or package tracking, after PG27. */
  dimensionsAndTracking?: PgaDimensionsAndTracking;
  /** PG30 inspection / anticipated arrival. */
  arrival?: PgaArrival;
}

export type PgaSet = PgaDisclaimerSet | PgaDataSet;

/** One CBP entry line's PGA Message Set: one OI + one or more PGA lines. */
export interface PgaLineInput {
  /** OI commercial description of the HTS line item (p.16). */
  commercialDescription: string;
  sets: PgaSet[];
}

// ── Helpers ────────────────────────────────────────────────

function fail(field: string, message: string): never {
  const issue: CodecIssue = { record: 'PgaMessageSet', field, message };
  throw new RecordCodecError([issue]);
}

/** Zero-fill a non-negative integer per the chapter's N formatting rule (p.14). */
function zeroFill(value: number, width: number, field: string): string {
  if (!Number.isInteger(value) || value < 0) {
    fail(field, `must be a non-negative integer, got ${value}`);
  }
  const s = String(value);
  if (s.length > width) fail(field, `value ${value} exceeds ${width} digits`);
  return s.padStart(width, '0');
}

/** Most text one PG60 Additional Information element carries (8-80, p.58). */
const PG60_WIDTH = 73;

/**
 * Split a value for a field of `width` characters: the head that goes in
 * the field and the tail (if any) that a PG60 continues. The cut is at the
 * last space within reach, and the space starts the tail; with no space in
 * reach the cut is at the field width.
 */
export function splitForContinuation(
  value: string | undefined,
  width: number,
  field: string
): [string | undefined, string | undefined] {
  if (value === undefined || value.length <= width) return [value, undefined];
  const space = value.lastIndexOf(' ', width);
  const cut = space > 0 ? space : width;
  const tail = value.slice(cut);
  if (tail.length > PG60_WIDTH) {
    fail(field, `value is ${value.length} characters; the field plus one PG60 continuation hold at most ${cut + PG60_WIDTH}`);
  }
  return [value.slice(0, cut), tail];
}

/** PG60 continuation records for the parts that overflowed, in the order given. */
function continuations(parts: [string, string | undefined][]): string[] {
  return parts
    .filter((p): p is [string, string] => p[1] !== undefined)
    .map(([qualifier, text]) =>
      writeRecord(INPUT_PG60, { additionalInformationQualifierCode: qualifier, additionalInformation: text })
    );
}

/** Validate one PG28 dimension: 4 digits, whole inches then sixteenths 00-15 (p.44). */
function dimension(value: string, field: string): string {
  if (!/^\d{4}$/.test(value)) fail(field, `must be 4 digits (inches then 16ths), got '${value}'`);
  if (Number(value.slice(2)) > 15) fail(field, `the last two digits are 16ths of an inch (00-15), got '${value}'`);
  return value;
}

// ── Builder ────────────────────────────────────────────────

/**
 * Build the PGA Message Set record lines for one CBP entry line: the OI
 * record followed by each set's PG01 + child records in the chapter's
 * parent-child order.
 */
export function buildPgaLine(input: PgaLineInput): string[] {
  if (input.sets.length === 0) fail('sets', 'at least one PGA data set is required per PGA-flagged line');

  const lines: string[] = [
    writeRecord(INPUT_OI, { commercialDescription: input.commercialDescription }),
  ];

  // PGA line numbering: 001 per agency, reset on agency change (p.13, p.65).
  let previousAgency: string | undefined;
  let lineNumber = 0;

  input.sets.forEach((set, si) => {
    lineNumber = set.agencyCode === previousAgency ? lineNumber + 1 : 1;
    previousAgency = set.agencyCode;
    const at = `sets[${si}]`;

    const pg01: Record<string, string | undefined> = {
      pgaLineNumber: zeroFill(lineNumber, 3, `${at}.pgaLineNumber`),
      governmentAgencyCode: set.agencyCode,
      governmentAgencyProgramCode: set.programCode,
      governmentAgencyProcessingCode: set.processingCode,
    };

    if (set.kind === 'disclaimer') {
      // p.21/p.63: only the OI and PG01 are submitted for a disclaimed line.
      pg01.disclaimer = set.disclaimerCode;
      lines.push(writeRecord(INPUT_PG01, pg01));
      return;
    }

    pg01.electronicImageSubmitted = set.electronicImageSubmitted;
    pg01.confidentialInformationIndicator = set.confidentialIndicator;
    pg01.globallyUniqueProductIdQualifier = set.globallyUniqueProductId?.qualifier;
    pg01.globallyUniqueProductIdCode = set.globallyUniqueProductId?.number;
    pg01.intendedUseCode = set.intendedUseCode;
    pg01.intendedUseDescription = set.intendedUseDescription;
    lines.push(writeRecord(INPUT_PG01, pg01));

    // PG02 'P' — required when no disclaimer is given (p.21, p.63). The
    // qualifier/number pairs are conditional: NHTSA's own OFF-vehicle sample
    // transmits a bare 'PG02P' (NHTSA guide p.65), so zero pairs is legal.
    if (!set.product) {
      fail(`${at}.product`, "a PG02 with item type 'P' is required when no disclaimer is provided (p.21)");
    }
    const codes = set.product.codes;
    if (codes.length > 3) {
      fail(`${at}.product.codes`, `a PG02 record carries at most 3 qualifier/number pairs, got ${codes.length}`);
    }
    const qualifiers = new Set(codes.map((c) => c.qualifier));
    if (qualifiers.size !== codes.length) {
      fail(
        `${at}.product.codes`,
        'multiple product codes of the same qualifier at product level require a new PGA line (p.21)'
      );
    }
    const pg02: Record<string, string | undefined> = { itemType: 'P' };
    codes.forEach((c, i) => {
      pg02[`productCodeQualifier${i + 1}`] = c.qualifier;
      pg02[`productCodeNumber${i + 1}`] = c.number;
    });
    lines.push(writeRecord(INPUT_PG02, pg02));

    // PG06 source/country records.
    for (const source of set.sources ?? []) {
      lines.push(
        writeRecord(INPUT_PG06, {
          sourceTypeCode: source.typeCode,
          countryCode: source.countryCode,
          geographicLocation: source.geographicLocation,
          processingStartDate: source.processingStartDate,
          processingEndDate: source.processingEndDate,
          processingTypeCode: source.processingTypeCode,
          processingDescription: source.processingDescription,
        })
      );
    }

    // PG07 (+ PG08 continuation records, 4 numbers each, p.29).
    if (set.item) {
      const item = set.item;
      const extra = item.additionalNumbers ?? [];
      if (extra.length > 0 && !item.numberQualifier) {
        fail(
          `${at}.item.additionalNumbers`,
          'PG08 identity numbers must be of the type designated by the PG07 Item Identity Number Qualifier (p.29)'
        );
      }
      const [tradeName, tradeNameRest] = splitForContinuation(item.tradeName, 35, `${at}.item.tradeName`);
      lines.push(
        writeRecord(INPUT_PG07, {
          tradeNameBrandName: tradeName,
          model: item.model,
          manufactureMonthYear: item.manufactureMonthYear,
          itemIdentityNumberQualifier: item.numberQualifier,
          itemIdentityNumber: item.number,
        })
      );
      // PG60 TBN must follow its PG07 immediately (SG Table 5-30 note).
      lines.push(...continuations([['TBN', tradeNameRest]]));
      for (let i = 0; i < extra.length; i += 4) {
        const chunk = extra.slice(i, i + 4);
        const pg08: Record<string, string | undefined> = {};
        chunk.forEach((n, j) => {
          pg08[`itemIdentityNumber${j + 1}`] = n;
        });
        lines.push(writeRecord(INPUT_PG08, pg08));
      }
    }

    // PG10 product name / characteristic description.
    if (set.productName !== undefined) {
      lines.push(writeRecord(INPUT_PG10, { commodityCharacteristicDescription: set.productName }));
    }
    for (const row of set.characteristics ?? []) {
      lines.push(
        writeRecord(INPUT_PG10, {
          categoryTypeCode: row.categoryTypeCode,
          categoryCode: row.categoryCode,
          commodityQualifierCode: row.commodityQualifierCode,
          commodityCharacteristicQualifier: row.characteristicQualifier,
          commodityCharacteristicDescription: row.characteristicDescription,
        })
      );
    }

    // PG14 LPCO records (FDA: PN confirmation number, SG 10.7).
    (set.lpcos ?? []).forEach((lpco, li) => {
      lines.push(
        writeRecord(INPUT_PG14, {
          lpcoTransactionType: lpco.transactionType,
          lpcoType: lpco.typeCode,
          lpcoNumber: lpco.number,
          lpcoDateQualifier: lpco.dateQualifier,
          lpcoDate: lpco.dateMMDDCCYY,
          lpcoQuantity:
            lpco.quantityTenThousandths === undefined
              ? undefined
              : zeroFill(lpco.quantityTenThousandths, 16, `${at}.lpcos[${li}].quantityTenThousandths`),
          lpcoUnitOfMeasure: lpco.uom,
          exemptionCode: lpco.exemptionCode,
        })
      );
    });

    // Entity trios PG19 → PG20 → PG21, kept together per entity (p.63-64).
    set.entities.forEach((entity, ei) => {
      const eAt = `${at}.entities[${ei}]`;
      if ((entity.identificationCode === undefined) !== (entity.number === undefined)) {
        fail(
          `${eAt}.identificationCode`,
          'entity identification code and entity number must be provided together (p.35)'
        );
      }
      const [name, nameRest] = splitForContinuation(entity.name, 32, `${eAt}.name`);
      const [address1, address1Rest] = splitForContinuation(entity.address1, 23, `${eAt}.address1`);
      lines.push(
        writeRecord(INPUT_PG19, {
          entityRoleCode: entity.roleCode,
          entityIdentificationCode: entity.identificationCode,
          entityNumber: entity.number,
          entityName: name,
          entityAddress1: address1,
        })
      );
      lines.push(...continuations([['ENA', nameRest], ['AD1', address1Rest]]));
      const hasAddress =
        entity.address2 !== undefined ||
        entity.aptSuite !== undefined ||
        entity.city !== undefined ||
        entity.stateProvince !== undefined ||
        entity.country !== undefined ||
        entity.zip !== undefined;
      if (hasAddress) {
        const [address2, address2Rest] = splitForContinuation(entity.address2, 32, `${eAt}.address2`);
        const [city, cityRest] = splitForContinuation(entity.city, 21, `${eAt}.city`);
        lines.push(
          writeRecord(INPUT_PG20, {
            entityAddress2: address2,
            entityApartmentSuiteNumber: entity.aptSuite,
            entityCity: city,
            entityStateProvince: entity.stateProvince,
            entityCountry: entity.country,
            entityZipPostalCode: entity.zip,
          })
        );
        lines.push(...continuations([['AD2', address2Rest], ['ECI', cityRest]]));
      }
      (entity.contacts ?? []).forEach((contact, ci) => {
        const cAt = `${eAt}.contacts[${ci}]`;
        const [contactName, contactNameRest] = splitForContinuation(contact.name, 23, `${cAt}.name`);
        const [email, emailRest] = splitForContinuation(contact.emailOrFax, 35, `${cAt}.emailOrFax`);
        lines.push(
          writeRecord(INPUT_PG21, {
            individualQualifier: contact.qualifier,
            individualName: contactName,
            individualTelephoneNumber: contact.telephone,
            individualEmailOrFax: email,
          })
        );
        lines.push(...continuations([['INA', contactNameRest], ['EMA', emailRest]]));
      });
      // Entity-scoped PG23 affirmations (e.g. PFR with the MF) — association
      // is positional, so they must ride inside the entity's record group.
      for (const aoc of entity.affirmations ?? []) {
        lines.push(
          writeRecord(INPUT_PG23, {
            affirmationOfComplianceCode: aoc.code,
            affirmationOfComplianceDescription: aoc.qualifier,
          })
        );
      }
    });

    // PG22 conformance declarations (after the entities they reference, p.70 example).
    for (const conf of set.conformance ?? []) {
      lines.push(
        writeRecord(INPUT_PG22, {
          importersSubstantiatingDocument: conf.importersSubstantiatingDocument,
          documentIdentifier: conf.documentIdentifier,
          conformanceDeclaration: conf.conformanceDeclaration,
          entityRoleCode: conf.entityRoleCode,
          declarationCode: conf.declarationCode,
          declarationCertification: conf.declarationCertification,
          dateOfSignature: conf.dateOfSignature,
          invoiceNumber: conf.invoiceNumber,
          complianceDescription: conf.complianceDescription,
        })
      );
    }

    // Shipment-level PG23 affirmations (VES/VFT/CAN…, FDA guide Table 9-21).
    for (const aoc of set.affirmations ?? []) {
      lines.push(
        writeRecord(INPUT_PG23, {
          affirmationOfComplianceCode: aoc.code,
          affirmationOfComplianceDescription: aoc.qualifier,
        })
      );
    }

    // PG24 remarks (p.40): a type code needs a remarks code or text.
    (set.remarks ?? []).forEach((remark, ri) => {
      if (remark.typeCode !== undefined && remark.code === undefined && remark.text === undefined) {
        fail(`${at}.remarks[${ri}]`, 'a PG24 Remarks Type Code needs a Remarks Code or Remarks Text (p.40)');
      }
      lines.push(
        writeRecord(INPUT_PG24, { remarksTypeCode: remark.typeCode, remarksCode: remark.code, remarksText: remark.text })
      );
    });

    // PG25 temperature / lot / value (p.41).
    (set.lots ?? []).forEach((lot, li) => {
      const lAt = `${at}.lots[${li}]`;
      const t = lot.temperatureHundredths;
      if (t !== undefined && lot.degreeType === undefined) {
        fail(`${lAt}.degreeType`, 'a PG25 actual temperature needs its degree type F, C or K (p.41)');
      }
      lines.push(
        writeRecord(INPUT_PG25, {
          temperatureQualifier: lot.temperatureQualifier,
          degreeType: lot.degreeType,
          negativeNumber: t !== undefined && t < 0 ? 'X' : undefined,
          actualTemperature: t === undefined ? undefined : zeroFill(Math.abs(t), 6, `${lAt}.temperatureHundredths`),
          temperatureRecordingLocation: lot.recordingLocation,
          lotNumberQualifier: lot.lotQualifier,
          lotNumber: lot.lotNumber,
          lotProductionStartDate: lot.productionStartMMDDCCYY,
          lotProductionEndDate: lot.productionEndMMDDCCYY,
          pgaLineValue:
            lot.lineValueDollars === undefined ? undefined : zeroFill(lot.lineValueDollars, 12, `${lAt}.lineValueDollars`),
          pgaUnitValue:
            lot.unitValueHundredths === undefined
              ? undefined
              : zeroFill(lot.unitValueHundredths, 12, `${lAt}.unitValueHundredths`),
        })
      );
    });

    // PG26 packaging levels — max six, outermost (1) to innermost (p.42).
    const quantities = set.quantities ?? [];
    if (quantities.length > 6) {
      fail(`${at}.quantities`, `PG26 can be repeated up to six times, got ${quantities.length} (p.42)`);
    }
    quantities.forEach((q, qi) => {
      // Levels run 1..n outermost to innermost; a level cannot appear
      // without the levels above it (p.42; FDA guide PG26 notes).
      if (q.qualifier !== qi + 1) {
        fail(
          `${at}.quantities[${qi}].qualifier`,
          `packaging levels must run 1..n outermost to innermost; expected ${qi + 1}, got ${q.qualifier} (p.42)`
        );
      }
      if (q.quantityHundredths <= 0) {
        fail(`${at}.quantities[${qi}].quantityHundredths`, 'quantity must be greater than zero');
      }
      lines.push(
        writeRecord(INPUT_PG26, {
          packagingQualifier: String(q.qualifier),
          quantity: zeroFill(q.quantityHundredths, 12, `${at}.quantities[${qi}].quantityHundredths`),
          unitOfMeasure: q.uom,
        })
      );
    });

    // PG27 shipping containers — three container numbers per record (p.43).
    const containers = set.containers ?? [];
    for (let i = 0; i < containers.length; i += 3) {
      const chunk = containers.slice(i, i + 3);
      const pg27: Record<string, string | undefined> = {};
      chunk.forEach((c, j) => {
        pg27[`containerNumber${j + 1}`] = c;
      });
      lines.push(writeRecord(INPUT_PG27, pg27));
    }

    // PG28 container dimensions / package tracking (p.44; FDA SG 9.18).
    if (set.dimensionsAndTracking) {
      const dt = set.dimensionsAndTracking;
      const dAt = `${at}.dimensionsAndTracking`;
      const dims = dt.containerDimensions ?? [];
      if (dims.length > 3) fail(`${dAt}.containerDimensions`, `PG28 holds at most 3 dimensions, got ${dims.length}`);
      if (dt.trackingCode !== undefined && dt.trackingNumber === undefined) {
        fail(`${dAt}.trackingNumber`, 'a PG28 package tracking code needs its tracking number');
      }
      const pg28: Record<string, string | undefined> = {
        trackingNumberCode: dt.trackingCode,
        trackingNumber: dt.trackingNumber,
      };
      dims.forEach((d, di) => {
        pg28[`containerDimension${di + 1}`] = dimension(d, `${dAt}.containerDimensions[${di}]`);
      });
      lines.push(writeRecord(INPUT_PG28, pg28));
    }

    // PG30 inspection / anticipated arrival.
    if (set.arrival) {
      lines.push(
        writeRecord(INPUT_PG30, {
          inspectionLaboratoryTestingStatus: set.arrival.status,
          inspectionOrArrivalDate: set.arrival.dateMMDDCCYY,
          inspectionOrArrivalTime: set.arrival.timeHHMM,
          inspectionOrArrivalLocationCode: set.arrival.locationCode,
          inspectionOrArrivalLocation: set.arrival.location,
        })
      );
    }
  });

  return lines;
}
