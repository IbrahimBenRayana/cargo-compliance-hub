/**
 * What FDA asks of food beyond the other programs (SG v2.6 chapters 9 and
 * 10): how it is packed, lot numbers, the size of a can, how its numbers are
 * written, and the trip facts a Prior Notice needs. check.ts applies it;
 * choices.ts offers it.
 */
import { FDA_FOOD_BASE_UNITS, FDA_FOOD_CONTAINER_UNITS, type FdaProductCodeParts } from '../../../data/fda/index.js';
import type { PgaEntryContext } from '../types.js';
import type { FdaLineData } from './types.js';

/** CBP modes of transportation, grouped for the Prior Notice rules. */
export const MOT = {
  water: new Set(['10', '11', '12']),
  containerized: new Set(['11', '21', '31', '41']),
  rail: new Set(['20', '21']),
  road: new Set(['30', '31', '32', '33', '34']),
  air: new Set(['40', '41']),
};

/** Trip facts the entry has no field for, by mode (SG Tables 9-3, 9-21, 9-28). */
export const PN_FACTS: readonly { fact: 'vesselName' | 'voyageNumber' | 'railCars' | 'containers'; label: string; modes: string[]; optional?: true }[] = [
  // CBP takes the vessel of an entry for the other two water modes.
  { fact: 'vesselName', label: 'Vessel name', modes: ['12'] },
  { fact: 'voyageNumber', label: 'Voyage number', modes: [...MOT.water], optional: true },
  { fact: 'voyageNumber', label: 'Flight number', modes: [...MOT.air] },
  { fact: 'voyageNumber', label: 'Trip number', modes: [...MOT.rail, ...MOT.road] },
  { fact: 'railCars', label: 'Rail car numbers', modes: [...MOT.rail] },
  { fact: 'containers', label: 'Container numbers', modes: [...MOT.containerized] },
];

export const given = (list: string[] | undefined) => (list?.some((x) => x.trim()) ? list.filter((x) => x.trim()) : undefined);
/**
 * What a Prior Notice in the entry says of the trip. A fact its mode of
 * transport does not ask for can be left over from another mode, where the
 * form no longer shows it: it is neither checked nor sent.
 */
export function tripOf(data: FdaLineData, ctx: PgaEntryContext) {
  const pn = data.priorNotice?.kind === 'inEntry' ? data.priorNotice : undefined;
  const mot = ctx.modeOfTransport ?? '';
  const [mine, entrys] = [pn?.vesselName?.trim(), ctx.vesselName?.trim()];
  return {
    // The entry has a vessel of its own for the other water modes.
    vesselName: (MOT.water.has(mot) && (mot === '12' ? mine || entrys : entrys || mine)) || undefined,
    voyageNumber: pn?.voyageNumber?.trim() || ctx.voyageNumber?.trim() || undefined,
    railCars: MOT.rail.has(mot) ? given(pn?.railCars) ?? given(ctx.railCars) : undefined,
    containers: MOT.containerized.has(mot) ? given(pn?.containers) ?? given(ctx.containers) : undefined,
    carrierName: ctx.carrierCode ? undefined : pn?.carrierName?.trim() || ctx.carrierName?.trim() || undefined,
  };
}

/** Stand in for the manufacturer of food in its natural state only (SG Table 9-14). */
export const NATURAL_STATE_MAKERS: ReadonlySet<string> = new Set(['DFI', 'FDC']);

/** Why a maker has no food facility registration (AoC FME, SG Appendix B). */
export const NO_REGISTRATION_REASONS = [
  { code: 'A', description: 'Facility is out of business' },
  { code: 'B', description: 'Not a facility' },
  { code: 'C', description: 'Facility is a restaurant' },
  { code: 'D', description: 'Facility is a retail food establishment' },
  { code: 'E', description: 'Facility is a non-processing fishing vessel' },
  { code: 'F', description: 'Facility collects and distributes drinking water that is not bottled' },
  { code: 'K', description: 'Unable to determine the registration number of the manufacturer' },
];

/** The role whose number or exemption an affirmation is (SG Tables 9-14, 9-21, 9-22). */
export const AOC_ROLE: Readonly<Record<string, string>> = {
  PFR: 'MF', FME: 'MF', GFR: 'DFI', CFR: 'FDC', SFR: 'DEQ', IFR: 'FD1', ORN: 'DFP', UFR: 'UC', SRN: 'PNS', TFR: 'PNT', LFR: 'LG',
};

const REGISTRATION = { form: /^\d{11}$/, says: 'A food facility registration number has 11 digits.' };
/** How a value is written, where SG Tables 9-21 and 9-22 give a syntax we can hold it to. */
const FORMS: Readonly<Record<string, { form: RegExp; says: string }>> = {
  ...Object.fromEntries(Object.keys(AOC_ROLE).map((code) => [code, REGISTRATION])),
  FME: { form: /^[A-FK]$/, says: 'Choose the reason the maker has no registration.' },
  FCE: { form: /^\d{5}$/, says: 'A food canning establishment number has 5 digits.' },
  SID: { form: /^(19|20)\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])\d{3}$/, says: 'A submission identifier has 11 digits: a date, then 3 digits, such as 20260131001.' },
};
/** What is wrong with how a food affirmation's value is written, if anything. */
export const misformed = (code: string, value: string) => (FORMS[code] && !FORMS[code].form.test(value) ? FORMS[code].says : undefined);

/** Aseptic (F), commercially sterile (E) and acidified (I): low-acid canned or acidified food in the industries FDA lists. */
const CANNED = new Set(['E', 'F', 'I']);
/** SG 9.13 Note 3 and 10.11 Note 2: 02-05, 07, 09, 12-18, 20-39, 41, 71, 72. */
export const isCanned = (p: FdaProductCodeParts | undefined) => !!p && CANNED.has(p.processIndicator) && /^(0[234579]|1[2-8]|[23]\d|41|7[12])$/.test(p.industry);
/** SG Table 9-24 Note 1: canned and acidified food, there with industry 40 as well, and infant formula. */
const needsLots = (p: FdaProductCodeParts | undefined) =>
  isCanned(p) || (p?.industry === '40' && (CANNED.has(p.processIndicator) || ['C', 'N', 'O', 'P', 'R'].includes(p.classCode)));

type Report = (code: string, at: string, message: string, cbpCode?: string) => void;
const CONTAINERS = new Set(FDA_FOOD_CONTAINER_UNITS.map((u) => u.code));
const AMOUNTS = new Set(FDA_FOOD_BASE_UNITS.map((u) => u.code));

/** Packaging levels: each a container but the last, which is an amount (SG Tables 9-25 to 9-27). */
export function checkFoodUnits(levels: NonNullable<FdaLineData['packaging']>, at: string, error: Report) {
  levels.forEach(({ uom }, i) => {
    if (uom === '') return; // said for every program
    const last = i === levels.length - 1;
    if (last && !AMOUNTS.has(uom)) error('FDA_PACKAGING_UNIT', `${at}.packaging[${i}].uom`, 'The last level says how much is in the smallest package, in a unit such as kilograms or fluid ounces.');
    else if (!last && !CONTAINERS.has(uom)) error('FDA_PACKAGING_UNIT', `${at}.packaging[${i}].uom`, 'Every level but the last is a kind of container, such as a case or a bottle.');
  });
}

/** Lot numbers, and the size of a can when its volume is not given. */
export function checkCanned(data: FdaLineData, product: FdaProductCodeParts | undefined, pnInEntry: boolean, at: string, error: Report) {
  if (pnInEntry && needsLots(product) && !given(data.lotNumbers)) {
    error('FDA_LOTS', `${at}.lotNumbers`, 'Prior Notice needs the lot numbers of infant formula, and of low-acid canned and acidified food (SG Table 9-24).');
  }
  const canned = isCanned(product);
  const size = data.containerDimensions;
  if (size !== undefined) {
    if (!canned) error('FDA_CONTAINER_SIZE', `${at}.containerDimensions`, 'FDA takes the size of the container only for low-acid canned and acidified food (SG Table 9-29).');
    else if (size.length < 2 || size.length > 3 || size.some((d) => !/^\d{2}(0\d|1[0-5])$/.test(d) || d === '0000')) {
      error('FDA_CONTAINER_SIZE', `${at}.containerDimensions`, 'Give the diameter and height of a round container, or the width, height and length of a rectangular one, in inches and sixteenths (SG Table 9-29).');
    }
  }
  if (!canned) return;
  const has = (code: string) => (data.affirmations ?? []).some((a) => a.code === code);
  const ask = (code: string, message: string) => { if (!has(code)) error('FDA_AOC_LACF', `${at}.affirmations.${code}`, message); };
  ask('FCE', 'Low-acid canned or acidified food needs the food canning establishment number (FCE, SG Table 10-20).');
  ask('SID', 'Low-acid canned or acidified food needs the submission identifier of its process (SID, SG Table 10-20).');
  if (size === undefined) ask('VOL', 'Low-acid canned or acidified food needs the volume of its container (VOL), or its size (SG Table 10-20).');
}
