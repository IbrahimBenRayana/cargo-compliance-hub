/**
 * What the FDA panel in the entry wizard offers, read from the FDA rule
 * tables so the browser holds no copy of them. What was chosen is checked
 * here, on the server (check.ts).
 */
import { FDA_AOC_CODES, FDA_FOOD_BASE_UNITS, FDA_FOOD_CONTAINER_UNITS, FDA_SCENARIOS, type CodeEntry, type FdaScenarioId, type RoleEntry } from '../../../data/fda/index.js';
import { PN_CONVEYANCE_AOCS } from './check.js';
import { AOC_ROLE, NATURAL_STATE_MAKERS, NO_REGISTRATION_REASONS, PN_FACTS } from './food.js';

export interface FdaChoice {
  id: FdaScenarioId;
  program: string;
  processing: { code: string; description: string }[];
  intendedUse: { processing: string[]; required: boolean; unkAllowed: boolean; codes: { code: string; description: string }[] }[];
  /** oneOf: exactly one of the roles marked so. processing: only for these. */
  roles: { code: string; description: string; need: 'required' | 'oneOf' | 'conditional' | 'optional'; processing?: string[] }[];
  /** role: the firm it is about. values: the only ones it takes. */
  affirmations: { code: string; description: string; takesValue: boolean; role?: string; values?: readonly CodeEntry[] }[];
  /** How food is packed: containers, and the amount in the smallest one. */
  units?: { containers: readonly CodeEntry[]; base: readonly CodeEntry[] };
  /** What a Prior Notice in the entry needs of the trip, by CBP mode of transport. */
  facts?: typeof PN_FACTS;
}

const NEEDS_VALUE = new Set(FDA_AOC_CODES.filter((a) => a.qualifierRequired).map((a) => a.code));

export const FDA_CHOICES: readonly FdaChoice[] = FDA_SCENARIOS.map((s) => {
  const roles = (list: RoleEntry[], need: FdaChoice['roles'][number]['need']) =>
    list.map(({ code, description }) => ({ code, description, need, ...madeBy(code) }));
  // Food in its natural state has a grower or a consolidator; a manufacturer only once its Prior Notice was filed (SG Tables 9-14, 10-12).
  const madeBy = (code: string) =>
    s.program === 'FOO' && NATURAL_STATE_MAKERS.has(code) ? { processing: ['NSF'] }
      : s.id === 'FOO_PN' && code === 'MF' ? { processing: s.processingCodes.map((p) => p.code).filter((p) => p !== 'NSF') } : {};
  const { mandatory, exactlyOneOf, conditional, optional } = s.entityRoles;
  const held = new Set([...mandatory, ...exactlyOneOf.flat(), ...conditional, ...optional].map((r) => r.code));
  return {
    id: s.id,
    program: s.program,
    processing: s.processingCodes.map(({ code, description }) => ({ code, description })),
    intendedUse: s.intendedUse.map(({ processing, required, unkAllowed, codes }) => ({ processing, required, unkAllowed, codes })),
    roles: [...roles(mandatory, 'required'), ...roles(exactlyOneOf.flat(), 'oneOf'), ...roles(conditional, 'conditional'), ...roles(optional, 'optional')],
    // What rides on the Prior Notice's own fields is not offered to type.
    affirmations: [...s.aoc.conditional, ...s.aoc.optional].filter(({ code }) => !PN_CONVEYANCE_AOCS.has(code)).map(({ code, description }) => ({
      code, description, takesValue: NEEDS_VALUE.has(code),
      ...(held.has(AOC_ROLE[code]) && { role: AOC_ROLE[code] }), ...(code === 'FME' && { values: NO_REGISTRATION_REASONS }),
    })),
    ...(s.program === 'FOO' && { units: { containers: FDA_FOOD_CONTAINER_UNITS, base: FDA_FOOD_BASE_UNITS } }),
    ...(s.id === 'FOO_PN' && { facts: PN_FACTS }),
  };
});
