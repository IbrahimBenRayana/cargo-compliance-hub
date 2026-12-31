/**
 * FDA pre-filing checks (FDA PGA spec, "Pre-filing checks"; task 4).
 * Code only, never a model. Each rule cites the SG v2.6 table it comes from
 * or the CERT error it pre-empts. Errors block transmission; warnings do not.
 *
 * The flag rules (P00, PL1, PR9, PU9, PCF) are agency-neutral and live in
 * the shared engine; this file holds what is FDA's own.
 */
import { z } from 'zod';
import {
  allowedIndustryCodes,
  FDA_AOC_CODES,
  isPriorNoticeProduct,
  parseFdaProductCode,
  scenarioFor,
  type FdaProductCodeParts,
  type FdaScenarioRules,
} from '../../../data/fda/index.js';
import { describeProductCode, PRODUCT_LIST_READ_AT } from '../../../data/fda/productCodeList.js';
import type { PgaDeclaration, PgaEntryContext, PgaIssue } from '../types.js';
import { checkCanned, checkFoodUnits, misformed, MOT, NATURAL_STATE_MAKERS, tripOf } from './food.js';
import type { FdaAffirmationData, FdaLineData, FdaPartyRef } from './types.js';

/** Appendix PGA entity identification codes FDA takes in PG19 (SG Tables 5-14, 9-17). */
export const FDA_IDENTIFICATION_CODES: Readonly<Record<string, string>> = { DUNS: '16', FEI: '47' };

/** AoCs the mapper builds from the entry's facts on a PN line (SG Table 9-21). */
export const PN_CONVEYANCE_AOCS = new Set(['VES', 'VFT', 'CAN', 'RNO']);

/** Food processing codes that need an FSVP importer (SG Tables 9-15, 10-13). */
const FSVP_PROCESSING = new Set(['ADD', 'DSU', 'FEE', 'NSF', 'PRO']);
/** Industries exempt from FSVP (SG Table 9-15). */
const FSVP_EXEMPT_INDUSTRIES = new Set(['16', '32']);
/** FSVP importer state: the 50 states, DC or PR (SG Table 9-15, PG20 notes 3-4). */
const FSVP_STATES = new Set(
  'AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC PR'.split(' ')
);
/** Roles FDA allows a PG21 on outside food (SG 5.10, 13.9). */
const NON_FOOD_CONTACT_ROLES = new Set(['FD1', 'PK']);
/** Device intended uses that need the DEV, DFE and LST affirmations (SG Table 11-18). */
const DEVICE_LISTING_IUCS = new Set(['081.001', '081.002']);

const AOC_BY_CODE = new Map(FDA_AOC_CODES.map((a) => [a.code, a]));
export const EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
/** PG21 holds 15 characters; FDA's own examples are (713)555-8765 and (+65)9052-3529 (SG Table 6-15). */
export const PHONE = /^[0-9()+][0-9 ()+-]{6,14}$/;
/** Prior Notice parties whose registration number stands in for the street address (SG Tables 9-13, 9-14). */
const PN_REGISTRATION_FOR_ADDRESS: Readonly<Record<string, string>> = { MF: 'PFR', FDC: 'CFR', PNS: 'SRN', PNT: 'TFR' };

const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

const text = z.string().optional();
const texts = z.array(z.string()).optional();
const lineDataSchema = z.object({
  // May be blank on a draft: checkFda names each field that is.
  productCode: z.string(),
  intendedUseCode: text,
  intendedUseDescription: text,
  tradeName: text,
  commonName: text,
  countryOfProduction: z.string(),
  countryOfShipment: text,
  arrivalTime: text,
  refusedBy: texts,
  parties: z.array(z.object({
    role: z.string().min(1),
    party: z.object({
      name: z.string().min(1), country: z.string().min(1),
      address1: text, address2: text, aptSuite: text, city: text, stateProvince: text, zip: text,
      identifiers: z.array(z.object({ type: z.string(), value: z.string() })).optional(),
    }),
    contact: z.object({ name: text, phone: text, email: text }).optional(),
    identifier: text,
  })),
  affirmations: z.array(z.object({ code: z.string().min(1), value: text, role: text })).optional(),
  packaging: z.array(z.object({ quantityHundredths: z.number().int().nonnegative(), uom: z.string() })).optional(),
  lotNumbers: texts,
  containerDimensions: texts,
  priorNotice: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('filed'), confirmationNumber: text }),
    z.object({ kind: z.literal('inEntry'), vesselName: text, voyageNumber: text, carrierName: text, arrivalTime: text, railCars: texts, containers: texts }),
  ]).optional(),
});

/** Shape check for data that arrives as JSON in the payload: what passes here is safe to read below. */
export function isFdaLineData(data: unknown): data is FdaLineData {
  return lineDataSchema.safeParse(data).success;
}

export function priorNoticeInEntry(data: FdaLineData): boolean {
  return data.priorNotice?.kind === 'inEntry';
}

/** The identifier the mapper will send for a party in a role, if any. */
export function sentIdentifier(ref: FdaPartyRef): { type: string; value: string } | undefined {
  const sendable = (ref.party.identifiers ?? []).filter((id) => FDA_IDENTIFICATION_CODES[id.type]);
  return ref.identifier ? sendable.find((i) => i.type === ref.identifier) : sendable[0];
}

/** The arrival time a line sends in its PG30. */
export function arrivalTimeOf(data: FdaLineData, ctx: PgaEntryContext): string | undefined {
  return (data.priorNotice?.kind === 'inEntry' ? data.priorNotice.arrivalTime : undefined) ?? data.arrivalTime ?? ctx.arrival?.timeHHMM;
}
/** HHMM; midnight is 2400 and 0000 is invalid (SG Table 6-22). */
const ARRIVAL_TIME = /^(?!0000)([01]\d|2[0-3])[0-5]\d$|^2400$/;

/** Arrival as a UTC instant from MMDDCCYY and optional HHMM (start of day without a time). */
function arrivalInstant(date: string, time?: string): number | undefined {
  if (!/^\d{8}$/.test(date)) return undefined;
  const hhmm = time && /^\d{4}$/.test(time) ? time : '0000';
  return Date.UTC(Number(date.slice(4, 8)), Number(date.slice(0, 2)) - 1, Number(date.slice(2, 4)), Number(hhmm.slice(0, 2)), Number(hhmm.slice(2, 4)));
}

/** Hours before arrival a Prior Notice must be confirmed, by mode (21 CFR 1.279(a)). */
function pnLeadHours(mot: string): number | undefined {
  if (MOT.road.has(mot)) return 2;
  if (MOT.rail.has(mot) || MOT.air.has(mot)) return 4;
  if (MOT.water.has(mot)) return 8;
  return undefined;
}

export function checkFda(decl: PgaDeclaration, ctx: PgaEntryContext, path: string): PgaIssue[] {
  const issues: PgaIssue[] = [];
  const add = (severity: PgaIssue['severity'], code: string, at: string, message: string, cbpCode?: string) =>
    issues.push({ severity, code, agency: 'FDA', path: at, message, cbpCode });
  const error = (code: string, at: string, message: string, cbpCode?: string) => add('error', code, at, message, cbpCode);
  const warn = (code: string, at: string, message: string, cbpCode?: string) => add('warning', code, at, message, cbpCode);

  if (decl.disclaimer !== undefined) {
    // SG Table 5-3: F is for US goods admitted to an FTZ, entry type 21 only.
    if (decl.disclaimer === 'F' && ctx.entryType !== undefined && ctx.entryType !== '21') {
      error('FDA_DISCLAIMER_F_ENTRY_TYPE', `${path}.disclaimer`, 'FDA disclaimer F is for US goods to a foreign-trade zone, entry type 21 only.');
    }
    return issues;
  }

  if (!isFdaLineData(decl.data)) {
    error('FDA_DATA_INVALID', `${path}.data`, 'FDA data needs a product code, a country of production and its parties, each with a role, name and country.');
    return issues;
  }
  const data = decl.data;
  const at = `${path}.data`;
  const scenario = decl.program ? scenarioFor(decl.program, { priorNoticeInEntry: priorNoticeInEntry(data) }) : undefined;
  if (!scenario) {
    error('FDA_PROGRAM_UNSUPPORTED', `${path}.program`, `FDA program ${decl.program ?? '(none)'} is not supported yet: food, cosmetics, devices and radiation-emitting products are.`);
    return issues;
  }
  const processingCodes = scenario.processingCodes.map((p) => p.code);
  const processingOk = processingCodes.length === 0 ? decl.processing === undefined : processingCodes.includes(decl.processing ?? '');
  if (!processingOk) {
    error(
      'FDA_PROCESSING_CODE',
      `${path}.processing`,
      processingCodes.length === 0
        ? `FDA program ${scenario.program} takes no processing code.`
        : `FDA program ${scenario.program} takes processing code ${processingCodes.join(', ')} (SG ch. ${scenario.sgChapter}).`
    );
    return issues;
  }

  const product = checkProductCode(data, decl, scenario, at, error, warn);
  checkIntendedUse(data, decl, scenario, at, error, warn);
  checkPriorNotice(data, decl, scenario, ctx, at, product?.industry, error, warn);
  checkRoles(data, decl, scenario, at, error);
  checkParties(data, scenario, decl.processing, at, error);
  checkFsvp(data, decl, at, product?.industry, error);
  checkAffirmations(data, decl, scenario, at, error, warn);
  if (scenario.program === 'FOO') checkCanned(data, product, priorNoticeInEntry(data), at, error);

  if (!str(data.countryOfProduction)) error('FDA_COUNTRY', `${at}.countryOfProduction`, 'Choose the country the goods were produced in (PG06).');
  if (!str(data.commonName)) error('FDA_COMMON_NAME', `${at}.commonName`, 'Add the common or usual name of the product (PG10).');
  if (scenario.records.mandatory.includes('PG26') && (data.packaging ?? []).length === 0) {
    error('FDA_PACKAGING', `${at}.packaging`, 'Prior Notice needs the quantity from the largest container to the smallest package (PG26, 21 CFR 1.281(a)).');
  }
  const levels = data.packaging ?? [];
  levels.forEach((p, i) => {
    if (p.quantityHundredths === 0) error('FDA_PACKAGING', `${at}.packaging[${i}].quantityHundredths`, 'Every packaging quantity must be more than zero (SG Table 6-20).');
    if (p.uom === '') error('FDA_PACKAGING', `${at}.packaging[${i}].uom`, 'Choose the unit.');
  });
  if (scenario.program === 'FOO') checkFoodUnits(levels, at, error);
  const units = levels.map((p) => p.uom).filter(Boolean);
  if (new Set(units).size < units.length) error('FDA_PACKAGING', `${at}.packaging`, 'Each packaging level needs its own unit; FDA takes a unit once per line (SG Table 6-20).');
  if (levels.length > 6) error('FDA_PACKAGING', `${at}.packaging`, 'FDA takes at most six packaging levels.');
  // In-entry Prior Notice reports its own missing time (checkPriorNotice).
  if (!ctx.arrival) error('FDA_ARRIVAL', 'entry.dates.arrivalDate', 'FDA needs the arrival date on the entry (PG30).');
  else if (!priorNoticeInEntry(data) && !ARRIVAL_TIME.test(arrivalTimeOf(data, ctx) ?? '')) {
    error('FDA_ARRIVAL_TIME', `${at}.arrivalTime`, 'FDA needs the anticipated arrival time, HHMM, with midnight as 2400 (PG30).');
  }
  return issues;
}

type Report = (code: string, at: string, message: string, cbpCode?: string) => void;

function checkProductCode(data: FdaLineData, decl: PgaDeclaration, scenario: FdaScenarioRules, at: string, error: Report, warn: Report) {
  if (!str(data.productCode)) {
    error('FDA_PRODUCT_CODE', `${at}.productCode`, 'Choose the FDA product code (PG02).');
    return undefined;
  }
  const parts = parseFdaProductCode(data.productCode);
  if (!parts || data.productCode !== data.productCode.toUpperCase()) {
    error('FDA_PRODUCT_CODE', `${at}.productCode`, 'An FDA product code is exactly 7 characters: 2-digit industry, class, subclass (letter or -), process indicator (letter or -), 2-character product (SG Table 9-7).');
    return undefined;
  }
  const industries = allowedIndustryCodes(scenario.program, decl.processing) ?? [];
  if (!industries.includes(parts.industry)) {
    error('FDA_PRODUCT_INDUSTRY', `${at}.productCode`, `Industry ${parts.industry} does not belong to FDA program ${scenario.program}${decl.processing ? `/${decl.processing}` : ''} (SG Table 4-1).`);
  } else {
    // Warnings: FDA may have changed its list since we read it.
    const listed = describeProductCode(data.productCode);
    if (!listed) warn('FDA_PRODUCT_NOT_LISTED', `${at}.productCode`, `FDA's list has no product code ${data.productCode} (read ${PRODUCT_LIST_READ_AT}). Search for the product to choose its code.`);
    else if (!listed.listed) warn('FDA_PRODUCT_NOT_LISTED', `${at}.productCode`, `FDA lists this product (${listed.names[0]}), but not with "${data.productCode.slice(3, 5)}" as characters 4 and 5 (read ${PRODUCT_LIST_READ_AT}). Open the product code to choose them.`);
  }
  return parts;
}

function checkIntendedUse(data: FdaLineData, decl: PgaDeclaration, scenario: FdaScenarioRules, at: string, error: Report, warn: Report) {
  const rule = scenario.intendedUse.find((r) => r.processing.length === 0 || r.processing.includes(decl.processing ?? ''));
  const code = data.intendedUseCode;
  if (!rule) {
    if (code) error('FDA_INTENDED_USE', `${at}.intendedUseCode`, `FDA takes no intended use code for ${scenario.program}/${decl.processing}.`);
    return;
  }
  if (!code) {
    if (rule.required) error('FDA_INTENDED_USE', `${at}.intendedUseCode`, `Choose the intended use: FDA requires it for these goods (${rule.source}).`);
    return;
  }
  if (code === 'UNK') {
    if (rule.unkAllowed) warn('FDA_INTENDED_USE_UNKNOWN', `${at}.intendedUseCode`, 'Intended use UNK is accepted, but FDA usually sends the line to manual review. Confirm the intended use with the importer if you can.');
    else error('FDA_INTENDED_USE', `${at}.intendedUseCode`, 'UNK is not accepted here.');
    return;
  }
  if (!rule.codes.some((c) => c.code === code)) {
    error('FDA_INTENDED_USE', `${at}.intendedUseCode`, `Intended use ${code} is not allowed for ${scenario.program}${decl.processing ? `/${decl.processing}` : ''}: use ${rule.codes.map((c) => c.code).join(', ')} (${rule.source}).`);
  }
}

function checkPriorNotice(
  data: FdaLineData,
  decl: PgaDeclaration,
  scenario: FdaScenarioRules,
  ctx: PgaEntryContext,
  at: string,
  industry: string | undefined,
  error: Report,
  warn: Report
) {
  const pn = data.priorNotice;
  const foodForPn = scenario.program === 'FOO' && decl.processing !== 'CCW';
  if (pn && !foodForPn) {
    error('FDA_PN_NOT_APPLICABLE', `${at}.priorNotice`, scenario.program === 'FOO' ? 'Food contact articles (CCW) never need Prior Notice (21 CFR 1.276(b)(5)(i)).' : 'Prior Notice applies to food only.');
    return;
  }
  if (!foodForPn) return;
  if (!pn) {
    if (industry && isPriorNoticeProduct(data.productCode)) {
      error('FDA_PN_REQUIRED', `${at}.priorNotice`, 'This product needs a Prior Notice (SG 9.4): file it with this entry, or give the confirmation number FDA gave for it.', 'FPS1');
    }
    return;
  }
  if (pn.kind === 'filed') {
    if (!/^\d{12}$/.test(pn.confirmationNumber ?? '')) {
      error('FDA_PN_CONFIRMATION', `${at}.priorNotice.confirmationNumber`, 'A Prior Notice confirmation number is 12 digits (SG Table 10-10).');
    }
    return;
  }

  // PN in the entry (SG ch. 9, 21 CFR 1.281(a)).
  if (industry && !isPriorNoticeProduct(data.productCode)) warn('FDA_PN_NOT_NEEDED', `${at}.priorNotice`, 'FDA does not ask for a Prior Notice for this product code (SG 9.4). Check the code, or leave the Prior Notice out.');
  const mot = ctx.modeOfTransport ?? '';
  const trip = tripOf(data, ctx);
  if (!str(data.countryOfShipment)) error('FDA_PN_COUNTRY_OF_SHIPMENT', `${at}.countryOfShipment`, 'Prior Notice needs the country of shipment (PG06 CSH, SG 9.5 Note 1).', 'FPE5');
  if (MOT.water.has(mot) && !trip.vesselName) error('FDA_PN_VESSEL', `${at}.priorNotice.vesselName`, 'Prior Notice by water needs the vessel name (AoC VES, SG Table 9-21).', 'FPN9');
  if (MOT.rail.has(mot) && !trip.railCars) {
    error('FDA_PN_RAIL_CAR', `${at}.priorNotice.railCars`, "Prior Notice by rail needs the rail car numbers (AoC RNO); enter 'DOES NOT EXIST' if there is none (SG Table 9-21).");
  }
  if (!trip.voyageNumber) {
    const ask = "Prior Notice needs the voyage, flight or trip number (AoC VFT); enter 'DOES NOT EXIST' if there is none (SG Table 9-21).";
    if (MOT.air.has(mot) || MOT.road.has(mot) || MOT.rail.has(mot)) error('FDA_PN_VOYAGE', `${at}.priorNotice.voyageNumber`, ask);
    else if (MOT.water.has(mot)) warn('FDA_PN_VOYAGE', `${at}.priorNotice.voyageNumber`, 'Add the voyage number if the vessel has one (AoC VFT, SG Table 9-21).');
  }
  if (!ctx.carrierCode && !trip.carrierName) {
    error('FDA_PN_CARRIER', `${at}.priorNotice.carrierName`, 'Prior Notice needs the carrier name when no SCAC or IATA code is on the entry (AoC CAN, SG Table 9-21).');
  }
  if (MOT.containerized.has(mot) && !trip.containers) {
    error('FDA_PN_CONTAINERS', `${at}.priorNotice.containers`, 'Containerized food needs its container numbers, as on the bill (PG27, SG Table 9-28).', 'FPW5');
  }
  if (!str(ctx.portOfUnlading)) error('FDA_PN_ARRIVAL_PORT', 'entry.portOfUnlading', 'Prior Notice needs the port of arrival (PG30, SG Table 9-30).', 'FPT7');
  const time = arrivalTimeOf(data, ctx);
  if (!time || !ARRIVAL_TIME.test(time)) {
    error('FDA_PN_ARRIVAL_TIME', `${at}.${pn.arrivalTime ? 'priorNotice.' : ''}arrivalTime`, 'Prior Notice needs the anticipated arrival time, HHMM, with midnight as 2400 (21 CFR 1.281(a)).');
  }

  // SG Table 9-8: it "must match" the country of the maker (39), or of the grower or consolidator (262).
  const maker = data.parties.find((p) => (decl.processing === 'NSF' ? NATURAL_STATE_MAKERS.has(p.role) : p.role === 'MF'));
  if (maker?.party.country && str(data.countryOfProduction) && maker.party.country !== data.countryOfProduction) {
    error('FDA_MAKER_COUNTRY', `${at}.countryOfProduction`, `The food was ${decl.processing === 'NSF' ? 'grown' : 'made'} by a firm in another country (${maker.party.country}). For a Prior Notice the two must be the same: correct the country, or choose the firm that ${decl.processing === 'NSF' ? 'grew' : 'made'} it (SG Table 9-8).`);
  }

  // Timing (21 CFR 1.279(a)-(b)): a warning, never a block (spec Q7).
  const lead = pnLeadHours(mot);
  const arrival = ctx.arrival ? arrivalInstant(ctx.arrival.dateMMDDCCYY, time) : undefined;
  if (arrival !== undefined) {
    const hoursLeft = (arrival - (ctx.now ?? new Date()).getTime()) / 3_600_000;
    if (lead !== undefined && hoursLeft < lead) {
      warn('FDA_PN_TIMING', `${at}.priorNotice`, `Prior Notice must be confirmed by FDA at least ${lead} hours before arrival for this mode; arrival is ${hoursLeft < 0 ? 'already past' : `in ${Math.floor(hoursLeft)} hours`}.`);
    } else if (hoursLeft > 30 * 24) {
      warn('FDA_PN_TIMING', `${at}.priorNotice`, 'Prior Notice through ACE may be sent no earlier than 30 days before arrival (21 CFR 1.279(b)).');
    }
  }
}

function checkRoles(data: FdaLineData, decl: PgaDeclaration, scenario: FdaScenarioRules, at: string, error: Report) {
  const r = scenario.entityRoles;
  const roles = data.parties.map((p) => p.role);
  const seen = new Set<string>();
  roles.forEach((role, i) => {
    if (seen.has(role)) error('FDA_ROLE_DUPLICATE', `${at}.parties[${i}].role`, `Role ${role} is sent once per FDA line.`);
    seen.add(role);
  });
  const allowed = new Set([...r.mandatory, ...r.exactlyOneOf.flat(), ...r.conditional, ...r.optional].map((x) => x.code));
  roles.forEach((role, i) => {
    if (!allowed.has(role)) error('FDA_ROLE_NOT_ALLOWED', `${at}.parties[${i}].role`, `Role ${role} is not allowed for this FDA line (${r.source}).`, 'FPDM');
  });
  for (const m of r.mandatory) {
    if (!seen.has(m.code)) error('FDA_ROLE_MISSING', `${at}.parties.${m.code}`, `Add the ${m.description} (role ${m.code}, ${r.source}).`, 'FPDL');
  }
  for (const group of r.exactlyOneOf) {
    const present = group.filter((g) => seen.has(g.code));
    // Food in its natural state has a grower or a consolidator; other food has only its maker.
    if (present.length === 0 && decl.processing !== 'NSF') error('FDA_ROLE_MISSING', `${at}.parties.MF`, 'Add the manufacturer (role MF, SG Table 9-14).', 'FPDL');
    else if (present.length === 0) error('FDA_ROLE_ONE_OF', `${at}.parties`, 'Name the grower, or the consolidator when the grower is not known (SG Table 9-14).', 'FPDL');
    else if (present.length > 1) error('FDA_ROLE_ONE_OF', `${at}.parties`, `Name only one of ${group.map((g) => `${g.code} (${g.description})`).join(', ')} (SG Table 9-14).`, 'FPDM');
  }
  if (scenario.id === 'FOO_PN' && decl.processing === 'NSF' && seen.has('MF')) error('FDA_ROLE_NATURAL_STATE', `${at}.parties`, 'Food in its natural state has a grower, or a consolidator when the grower is not known, in place of a manufacturer (SG Table 9-14).');
  for (const role of NATURAL_STATE_MAKERS) {
    if (seen.has(role) && decl.processing !== 'NSF') error('FDA_ROLE_NATURAL_STATE', `${at}.parties`, `Role ${role} is only for natural state food (NSF); send the manufacturer (MF).`);
  }
}

function checkParties(data: FdaLineData, scenario: FdaScenarioRules, processing: string | undefined, at: string, error: Report) {
  const food = scenario.program === 'FOO';
  // Who must carry a full contact (name, phone, email).
  const needsContact: string[] = [];
  if (!food) needsContact.push('FD1'); // SG 5.10, 6.10, 11.10, 13.9
  if (scenario.id === 'FOO_PN') needsContact.push('PNS', 'PNT'); // SG 9.12
  if (scenario.id === 'FOO_NON_PN' && processing === 'CCW') needsContact.push('FD1'); // SG 10.10
  data.parties.forEach((ref, i) => {
    const pat = `${at}.parties[${i}]`;
    const { party } = ref;
    const registration = scenario.id === 'FOO_PN' ? PN_REGISTRATION_FOR_ADDRESS[ref.role] : undefined;
    const registered = registration !== undefined && (data.affirmations ?? []).some((a) => a.code === registration && a.role === ref.role);
    // The FSVP importer's address has its own rule (checkFsvp).
    if (!str(party.address1) && !registered && ref.role !== 'FSV') {
      error('FDA_PARTY_ADDRESS', `${pat}.party.address1`, `${ref.role}: FDA needs the street address (PG19).`);
    }
    if (!str(party.city)) error('FDA_PARTY_ADDRESS', `${pat}.party.city`, `${ref.role}: FDA needs the city (PG20).`);
    if ((party.country === 'US' || party.country === 'CA') && (!str(party.stateProvince) || !str(party.zip))) {
      error('FDA_PARTY_ADDRESS', `${pat}.party`, `${ref.role}: a US or Canadian address needs the state or province and the postal code (SG Table 5-15).`);
    }
    if (ref.identifier && !FDA_IDENTIFICATION_CODES[ref.identifier]) {
      error('FDA_PARTY_IDENTIFIER', `${pat}.identifier`, `${ref.role}: FDA takes an FEI or a DUNS number, not ${ref.identifier}.`, 'FPF6');
    }
    const id = sentIdentifier(ref);
    if (ref.identifier && FDA_IDENTIFICATION_CODES[ref.identifier] && !id) {
      error('FDA_PARTY_IDENTIFIER', `${pat}.identifier`, `${ref.role}: the party has no ${ref.identifier} on file.`);
    }
    if (id?.type === 'DUNS' && !/^\d{9}$/.test(id.value)) error('FDA_PARTY_IDENTIFIER', `${pat}.party.identifiers`, `${ref.role}: a DUNS number is 9 digits.`);
    if (id?.type === 'FEI' && !/^\d{1,10}$/.test(id.value)) error('FDA_PARTY_IDENTIFIER', `${pat}.party.identifiers`, `${ref.role}: an FEI is 1 to 10 digits.`);

    const c = ref.contact;
    if (!c) return;
    if (!food && !NON_FOOD_CONTACT_ROLES.has(ref.role)) {
      error('FDA_CONTACT_ROLE', `${pat}.contact`, `FDA takes a contact (PG21) only for FD1 and PK on ${scenario.program} lines (SG 5.10).`);
    }
    if (ref.role !== 'FSV') {
      if (!str(c.name)) error('FDA_CONTACT', `${pat}.contact.name`, `${ref.role} contact: add the name (SG 9.12).`);
      if (!str(c.phone) || !PHONE.test(c.phone)) error('FDA_CONTACT', `${pat}.contact.phone`, `${ref.role} contact: add a phone number of 7 to 15 characters (SG 9.12).`, 'FPI9');
    }
    // Those that must have a contact are asked for all of it below.
    if (!str(c.email) && ref.role !== 'FSV' && !needsContact.includes(ref.role)) error('FDA_CONTACT', `${pat}.contact.email`, `${ref.role} contact: add an email address, or leave the contact out (SG Table 9-19).`);
    else if (c.email !== undefined && !EMAIL.test(c.email)) error('FDA_CONTACT', `${pat}.contact.email`, `${ref.role} contact: one plain email address, like NAME@EXAMPLE.COM.`);
  });

  for (const role of needsContact) {
    const i = data.parties.findIndex((p) => p.role === role);
    if (i < 0) continue; // the missing role is reported by checkRoles
    const c = data.parties[i].contact;
    if (!c || !str(c.name) || !str(c.phone) || !str(c.email)) {
      error('FDA_CONTACT_MISSING', `${at}.parties[${i}].contact`, `${role}: add a contact person with name, phone and email (PG21).`, 'FPI9');
    }
  }
}

function checkFsvp(data: FdaLineData, decl: PgaDeclaration, at: string, industry: string | undefined, error: Report) {
  if (decl.program !== 'FOO' || !FSVP_PROCESSING.has(decl.processing ?? '')) return;
  const exempt =
    (industry !== undefined && FSVP_EXEMPT_INDUSTRIES.has(industry)) ||
    (data.affirmations ?? []).some((a) => a.code === 'FSX' || a.code === 'RNE');
  const i = data.parties.findIndex((p) => p.role === 'FSV');
  if (i < 0) {
    if (!exempt) error('FDA_FSVP_MISSING', `${at}.parties.FSV`, 'Name the FSVP importer, or say that the FSVP rule does not apply (FSX or RNE, SG Table 9-15, 21 CFR 1.509).');
    return;
  }
  const ref = data.parties[i];
  const pat = `${at}.parties[${i}]`;
  if (sentIdentifier(ref)?.type !== 'DUNS') error('FDA_FSVP_DUNS', `${pat}.party.identifiers`, 'The FSVP importer is identified by its DUNS number; FDA accepts no other identifier (21 CFR 1.509(a)).');
  if (!str(ref.party.address1)) error('FDA_FSVP_ADDRESS', `${pat}.party.address1`, 'The FSVP importer needs its street address (PG19).');
  if (ref.party.country !== 'US' || !FSVP_STATES.has(ref.party.stateProvince ?? '')) {
    error('FDA_FSVP_ADDRESS', `${pat}.party`, 'The FSVP importer needs a US address in one of the 50 states, DC or Puerto Rico (SG Table 9-15).');
  }
  if (!ref.contact || !str(ref.contact.email)) error('FDA_FSVP_EMAIL', `${pat}.contact.email`, 'The FSVP importer needs an email address (PG21, 21 CFR 1.509(a)).');
}

function checkAffirmations(
  data: FdaLineData,
  decl: PgaDeclaration,
  scenario: FdaScenarioRules,
  at: string,
  error: Report,
  warn: Report
) {
  const affs: FdaAffirmationData[] = data.affirmations ?? [];
  const inChapter = new Set([...scenario.aoc.conditional, ...scenario.aoc.optional].map((a) => a.code));
  const pnInEntry = priorNoticeInEntry(data);
  const counts = new Map<string, number>();
  affs.forEach((a, i) => {
    const aat = `${at}.affirmations[${i}]`;
    const def = AOC_BY_CODE.get(a.code);
    if (!def) {
      error('FDA_AOC_UNKNOWN', `${aat}.code`, `${a.code} is not on FDA's list of affirmations of compliance (Oct 14 2026); FDA rejects unlisted codes.`);
      return;
    }
    if (def.qualifierRequired && !str(a.value)) error('FDA_AOC_QUALIFIER', `${aat}.value`, `Affirmation ${a.code} (${def.description}) needs its value.`);
    if ((a.value ?? '').length > 30) error('FDA_AOC_QUALIFIER', `${aat}.value`, `Affirmation ${a.code} takes at most 30 characters (SG Table 6-16).`);
    else if (scenario.program === 'FOO' && str(a.value) && misformed(a.code, a.value)) error('FDA_AOC_FORM', `${aat}.value`, misformed(a.code, a.value)!);
    if (!inChapter.has(a.code)) warn('FDA_AOC_CHAPTER', `${aat}.code`, `Affirmation ${a.code} is not in the SG table for this line (${scenario.aoc.source}).`);
    if (pnInEntry && PN_CONVEYANCE_AOCS.has(a.code)) {
      error('FDA_AOC_FROM_ENTRY', `${aat}.code`, `${a.code} is built from the entry and the Prior Notice fields; set it there instead.`);
    }
    if (a.role !== undefined && !data.parties.some((p) => p.role === a.role)) {
      error('FDA_AFFIRMATION_ROLE', `${aat}.role`, `Affirmation ${a.code} belongs to role ${a.role}, which is not on this line.`);
    }
    counts.set(a.code, (counts.get(a.code) ?? 0) + 1);
  });
  for (const [code, n] of counts) {
    if (n > 1 && code !== 'RNO') error('FDA_AOC_DUPLICATE', `${at}.affirmations`, `Affirmation ${code} is sent once per FDA line (SG 9.13).`);
  }
  const has = (code: string, role?: string) => affs.some((a) => a.code === code && (role === undefined || a.role === role));

  // PN in the entry: the manufacturer's food facility registration or its exemption (SG Table 9-21).
  if (pnInEntry && data.parties.some((p) => p.role === 'MF') && !has('PFR', 'MF') && !has('FME', 'MF')) {
    error('FDA_AOC_PFR', `${at}.affirmations.PFR`, "Add the manufacturer's food facility registration number, or the reason it has none (PFR or FME, tied to role MF, SG Table 9-21).", 'FPN9');
  }
  // Devices by intended use (SG Table 11-18; 21 CFR 1.76).
  if (decl.program === 'DEV' && DEVICE_LISTING_IUCS.has(data.intendedUseCode ?? '')) {
    for (const code of ['DEV', 'DFE', 'LST']) {
      if (!has(code)) error('FDA_AOC_DEVICE', `${at}.affirmations.${code}`, `Intended use ${data.intendedUseCode} needs affirmation ${code} (SG Table 11-18).`);
    }
  }
}
