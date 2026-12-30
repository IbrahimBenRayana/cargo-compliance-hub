/**
 * FDA adapter for the shared PGA engine: FDA's flags and disclaimers
 * (spec R-7), the version 1 scope check, and the mapping of `FdaLineData`
 * to engine sets per the FDA Supplemental Guide v2.6.
 *
 * The pre-filing checks are in check.ts.
 */
import type { PgaAffirmation, PgaDataSet, PgaEntity, PgaSourceCountry } from '../../../abi-engine/pga/builder.js';
import type { PgaAdapter, PgaDeclaration, PgaEntryContext } from '../types.js';
import type { FdaPartyRef } from './types.js';
import { arrivalTimeOf, checkFda, FDA_IDENTIFICATION_CODES, isFdaLineData, sentIdentifier } from './check.js';
import { MOT } from './food.js';

function entityFor(ref: FdaPartyRef): PgaEntity {
  const { party } = ref;
  const id = sentIdentifier(ref);
  return {
    roleCode: ref.role,
    identificationCode: id ? FDA_IDENTIFICATION_CODES[id.type] : undefined,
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
    if (MOT.water.has(mot) && vessel) lineAffirmations.push({ code: 'VES', qualifier: vessel });
    if (voyage) lineAffirmations.push({ code: 'VFT', qualifier: voyage });
    if (MOT.rail.has(mot)) for (const car of inEntry.railCars ?? ctx.railCars ?? []) lineAffirmations.push({ code: 'RNO', qualifier: car });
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
      // Who gave the lot its number goes on the first record only (SG Table 9-24).
      lots: data.lotNumbers?.length
        ? data.lotNumbers.map((lotNumber, i) => (i === 0 ? { lotQualifier: decl.processing === 'NSF' ? '3' as const : '1' as const, lotNumber } : { lotNumber }))
        : undefined,
      containers: containers && containers.length > 0 ? containers : undefined,
      dimensionsAndTracking: data.containerDimensions?.length ? { containerDimensions: data.containerDimensions } : undefined,
      // PG30: arrival from the entry; PN adds the Schedule D port, location code 2 (SG Table 9-30).
      arrival: ctx.arrival
        ? {
            status: 'A',
            dateMMDDCCYY: ctx.arrival.dateMMDDCCYY,
            timeHHMM: arrivalTimeOf(data, ctx),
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
  check: checkFda,
  toSets,
};
