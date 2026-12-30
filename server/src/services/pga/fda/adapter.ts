/**
 * FDA adapter for the shared PGA engine: FDA's flags and disclaimers
 * (spec R-7), the version 1 scope check, and the mapping of `FdaLineData`
 * to engine sets per the FDA Supplemental Guide v2.6.
 *
 * The full pre-filing checks (roles, intended use, AoCs, Prior Notice
 * facts) are task 4; here `check` covers only what the mapping relies on.
 */
import type { PgaAffirmation, PgaDataSet, PgaEntity, PgaSourceCountry } from '../../../abi-engine/pga/builder.js';
import { scenarioFor } from '../../../data/fda/index.js';
import type { PgaAdapter, PgaDeclaration, PgaEntryContext, PgaIdentifierType, PgaIssue } from '../types.js';
import type { FdaLineData, FdaPartyRef } from './types.js';

/** Appendix PGA entity identification codes FDA uses in PG19 (SG Tables 9-15, 10-13). */
const IDENTIFICATION_CODES: Partial<Record<PgaIdentifierType, string>> = { DUNS: '16', FEI: '47' };

/** CBP modes of transportation: vessel, containerized vessel; rail, containerized rail. */
const OCEAN = new Set(['10', '11']);
const RAIL = new Set(['20', '21']);

function isFdaLineData(data: unknown): data is FdaLineData {
  if (typeof data !== 'object' || data === null) return false;
  const d = data as Partial<FdaLineData>;
  return typeof d.productCode === 'string' && typeof d.countryOfProduction === 'string' && Array.isArray(d.parties);
}

function priorNoticeInEntry(data: FdaLineData): boolean {
  return data.priorNotice?.kind === 'inEntry';
}

function entityFor(ref: FdaPartyRef): PgaEntity {
  const { party } = ref;
  const sendable = (party.identifiers ?? []).filter((id) => IDENTIFICATION_CODES[id.type]);
  const id = ref.identifier ? sendable.find((i) => i.type === ref.identifier) : sendable[0];
  return {
    roleCode: ref.role,
    identificationCode: id ? IDENTIFICATION_CODES[id.type] : undefined,
    number: id?.value,
    name: party.name,
    address1: party.address1,
    address2: party.address2,
    aptSuite: party.aptSuite,
    city: party.city,
    stateProvince: party.stateProvince,
    country: party.country,
    zip: party.zip,
    contacts: ref.contact
      ? [{ qualifier: ref.role, name: ref.contact.name, telephone: ref.contact.phone, emailOrFax: ref.contact.email }]
      : undefined,
  };
}

function check(decl: PgaDeclaration, ctx: PgaEntryContext, path: string): PgaIssue[] {
  const issue = (code: string, at: string, message: string, cbpCode?: string): PgaIssue => ({
    severity: 'error',
    code,
    agency: 'FDA',
    path: at,
    message,
    cbpCode,
  });

  if (decl.disclaimer !== undefined) {
    // SG Table 5-3: F is for US goods admitted to an FTZ, entry type 21 only.
    if (decl.disclaimer === 'F' && ctx.entryType !== undefined && ctx.entryType !== '21') {
      return [issue('FDA_DISCLAIMER_F_ENTRY_TYPE', `${path}.disclaimer`, 'FDA disclaimer F is for US goods to a foreign-trade zone, entry type 21 only.')];
    }
    return [];
  }

  if (!isFdaLineData(decl.data)) {
    return [issue('FDA_DATA_INVALID', `${path}.data`, 'FDA data needs a product code, a country of production and its parties.')];
  }
  const data = decl.data;
  const scenario = decl.program ? scenarioFor(decl.program, { priorNoticeInEntry: priorNoticeInEntry(data) }) : undefined;
  if (!scenario) {
    return [issue('FDA_PROGRAM_UNSUPPORTED', `${path}.program`, `FDA program ${decl.program ?? '(none)'} is not supported yet: food, cosmetics, devices and radiation-emitting products are.`)];
  }
  const issues: PgaIssue[] = [];
  const processing = scenario.processingCodes.map((p) => p.code);
  if (processing.length === 0 ? decl.processing !== undefined : !processing.includes(decl.processing ?? '')) {
    issues.push(
      issue(
        'FDA_PROCESSING_CODE',
        `${path}.processing`,
        processing.length === 0
          ? `FDA program ${scenario.program} takes no processing code.`
          : `FDA program ${scenario.program} takes processing code ${processing.join(', ')} (SG ch. ${scenario.sgChapter}).`
      )
    );
  }
  const roles = new Set(data.parties.map((p) => p.role));
  (data.affirmations ?? []).forEach((a, i) => {
    if (a.role !== undefined && !roles.has(a.role)) {
      issues.push(issue('FDA_AFFIRMATION_ROLE', `${path}.data.affirmations[${i}].role`, `Affirmation ${a.code} belongs to role ${a.role}, which is not on this line.`));
    }
  });
  return issues;
}

function toSets(decl: PgaDeclaration, ctx: PgaEntryContext): PgaDataSet[] {
  if (!isFdaLineData(decl.data) || !decl.program) throw new Error('FDA declaration has no valid data: run check first');
  const data = decl.data;
  const pn = data.priorNotice;
  const inEntry = pn?.kind === 'inEntry' ? pn : undefined;

  // PG06 (SG 9.5): growth (262) for natural state food, else production (39);
  // then country of shipment (CSH); then each refusing country (294).
  const sources: PgaSourceCountry[] = [
    { typeCode: decl.program === 'FOO' && decl.processing === 'NSF' ? '262' : '39', countryCode: data.countryOfProduction },
  ];
  if (data.countryOfShipment) sources.push({ typeCode: 'CSH', countryCode: data.countryOfShipment });
  for (const c of data.refusedBy ?? []) sources.push({ typeCode: '294', countryCode: c });

  // PG19-PG21 in the order given; entity-scoped AoCs (PG23) ride their entity.
  const entities = data.parties.map(entityFor);
  const lineAffirmations: PgaAffirmation[] = [];

  // Prior Notice in the entry: conveyance AoCs from the entry's facts (SG Table 9-21).
  if (inEntry) {
    const mot = ctx.modeOfTransport ?? '';
    const vessel = inEntry.vesselName ?? ctx.vesselName;
    const voyage = inEntry.voyageNumber ?? ctx.voyageNumber;
    const carrierName = inEntry.carrierName ?? ctx.carrierName;
    if (OCEAN.has(mot) && vessel) lineAffirmations.push({ code: 'VES', qualifier: vessel });
    if (voyage) lineAffirmations.push({ code: 'VFT', qualifier: voyage });
    if (RAIL.has(mot)) for (const car of inEntry.railCars ?? ctx.railCars ?? []) lineAffirmations.push({ code: 'RNO', qualifier: car });
    if (carrierName && !ctx.carrierCode) lineAffirmations.push({ code: 'CAN', qualifier: carrierName });
  }
  for (const a of data.affirmations ?? []) {
    const aff: PgaAffirmation = { code: a.code, qualifier: a.value };
    if (a.role === undefined) {
      lineAffirmations.push(aff);
      continue;
    }
    const entity = entities.find((e) => e.roleCode === a.role);
    if (!entity) throw new Error(`FDA affirmation ${a.code} names role ${a.role}, which is not on the line`);
    (entity.affirmations ??= []).push(aff);
  }

  const containers = inEntry ? (inEntry.containers ?? ctx.containers) : undefined;

  return [
    {
      kind: 'data',
      agencyCode: 'FDA',
      programCode: decl.program,
      processingCode: decl.processing,
      intendedUseCode: data.intendedUseCode,
      intendedUseDescription: data.intendedUseDescription,
      product: { codes: [{ qualifier: 'FDP', number: data.productCode }] },
      sources,
      item: data.tradeName ? { tradeName: data.tradeName } : undefined,
      productName: data.commonName,
      lpcos: pn?.kind === 'filed' ? [{ transactionType: '1', typeCode: 'PNC', number: pn.confirmationNumber }] : undefined,
      entities,
      affirmations: lineAffirmations.length > 0 ? lineAffirmations : undefined,
      quantities: data.packaging?.map((p, i) => ({
        qualifier: (i + 1) as 1 | 2 | 3 | 4 | 5 | 6,
        quantityHundredths: p.quantityHundredths,
        uom: p.uom,
      })),
      containers: containers && containers.length > 0 ? containers : undefined,
      // PG30: arrival from the entry; PN adds the Schedule D port, location code 2 (SG Table 9-30).
      arrival: ctx.arrival
        ? {
            status: 'A',
            dateMMDDCCYY: ctx.arrival.dateMMDDCCYY,
            timeHHMM: ctx.arrival.timeHHMM,
            locationCode: inEntry && ctx.portOfUnlading ? '2' : undefined,
            location: inEntry ? ctx.portOfUnlading : undefined,
          }
        : undefined,
    },
  ];
}

export const fdaAdapter: PgaAdapter = {
  agency: 'FDA',
  // CBP ATC, Oct 14 2026: FD1/FD3 "may", FD2/FD4 "required". FD0 is obsolete.
  flags: { FD1: 'may', FD2: 'required', FD3: 'may', FD4: 'required' },
  disclaimer: {
    // SG Table 5-3: "No other codes are accepted"; PR9: only A on a may flag.
    codes: ['A', 'F'],
    onMayFlag: ['A'],
    programCode: 'FDA',
    processingCode: 'FDA',
  },
  check,
  toSets,
};
