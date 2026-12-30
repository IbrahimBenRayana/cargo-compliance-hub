/**
 * What the FDA panel in the entry wizard offers, read from the FDA rule
 * tables so the browser holds no copy of them. What was chosen is checked
 * here, on the server (check.ts).
 */
import { FDA_AOC_CODES, FDA_SCENARIOS, type FdaScenarioId, type RoleEntry } from '../../../data/fda/index.js';

export interface FdaChoice {
  id: FdaScenarioId;
  program: string;
  processing: { code: string; description: string }[];
  intendedUse: { processing: string[]; required: boolean; unkAllowed: boolean; codes: { code: string; description: string }[] }[];
  /** oneOf: exactly one of the roles marked so. */
  roles: { code: string; description: string; need: 'required' | 'oneOf' | 'conditional' | 'optional' }[];
  affirmations: { code: string; description: string; takesValue: boolean }[];
}

const NEEDS_VALUE = new Set(FDA_AOC_CODES.filter((a) => a.qualifierRequired).map((a) => a.code));

export const FDA_CHOICES: readonly FdaChoice[] = FDA_SCENARIOS.map((s) => {
  const roles = (list: RoleEntry[], need: FdaChoice['roles'][number]['need']) => list.map(({ code, description }) => ({ code, description, need }));
  const { mandatory, exactlyOneOf, conditional, optional } = s.entityRoles;
  return {
    id: s.id,
    program: s.program,
    processing: s.processingCodes.map(({ code, description }) => ({ code, description })),
    intendedUse: s.intendedUse.map(({ processing, required, unkAllowed, codes }) => ({ processing, required, unkAllowed, codes })),
    roles: [...roles(mandatory, 'required'), ...roles(exactlyOneOf.flat(), 'oneOf'), ...roles(conditional, 'conditional'), ...roles(optional, 'optional')],
    affirmations: [...s.aoc.conditional, ...s.aoc.optional].map(({ code, description }) => ({ code, description, takesValue: NEEDS_VALUE.has(code) })),
  };
});
