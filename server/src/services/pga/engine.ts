/**
 * Shared PGA engine: adapter registry, flag decision table, check runner
 * and mapping to the engine's `PgaLineInput` (FDA PGA spec R-7 and the
 * shared-engine table). Agency-neutral: every agency rule sits in its
 * adapter.
 */
import type { PgaLineInput, PgaSet } from '../../abi-engine/pga/builder.js';
import { wireText } from '../../abi-engine/payload/wireText.js';
import type { PgaAdapter, PgaDeclaration, PgaEntryContext, PgaIssue, PgaRequirement } from './types.js';

export interface PgaLineDeclarations {
  /** CBP PGA flags on the line's tariff, e.g. ['FD2', 'EP1']. Omit when unknown. */
  flags?: string[];
  declarations: PgaDeclaration[];
}

export interface PgaEngine {
  adapter(agency: string): PgaAdapter | undefined;
  /** What the line's flags ask of one registered agency. */
  requirement(agency: string, flags: readonly string[]): PgaRequirement;
  /** Shared checks, the flag decision table, then each adapter's own checks. */
  check(line: PgaLineDeclarations, ctx: PgaEntryContext): PgaIssue[];
  /**
   * The line's OI and PGA sets for `buildPgaLine`, or undefined when the
   * line has no declaration. Throws when a declaration cannot be mapped:
   * run `check` first and transmit only when it found no error.
   */
  toLineInput(
    line: { commercialDescription: string; declarations: PgaDeclaration[] },
    ctx: PgaEntryContext
  ): PgaLineInput | undefined;
}

const LEVEL_RANK = { none: 0, may: 1, required: 2 } as const;

/** Every text in the letters CBP reads: capitals, no accents. One with no plain form is left, and the codec refuses it. */
function onWire<T>(v: T): T {
  if (typeof v === 'string') return wireText(v) as T;
  if (Array.isArray(v)) return v.map(onWire) as T;
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, onWire(x)])) as T;
  return v;
}

export function createPgaEngine(adapters: readonly PgaAdapter[]): PgaEngine {
  const registry = new Map<string, PgaAdapter>();
  for (const a of adapters) {
    if (registry.has(a.agency)) throw new Error(`PGA adapter registered twice: ${a.agency}`);
    registry.set(a.agency, a);
  }

  function requirement(agency: string, flags: readonly string[]): PgaRequirement {
    const adapter = registry.get(agency);
    const own = adapter ? flags.filter((f) => f in adapter.flags) : [];
    let level: PgaRequirement['level'] = 'none';
    for (const f of own) {
      const l = adapter!.flags[f];
      if (LEVEL_RANK[l] > LEVEL_RANK[level]) level = l;
    }
    return { agency, flags: own, level };
  }

  function check(line: PgaLineDeclarations, ctx: PgaEntryContext): PgaIssue[] {
    const issues: PgaIssue[] = [];
    const flagsKnown = line.flags !== undefined;
    const flags = line.flags ?? [];

    line.declarations.forEach((decl, i) => {
      const path = `pga[${i}]`;
      const adapter = registry.get(decl.agency);
      if (!adapter) {
        issues.push({ severity: 'error', code: 'PGA_AGENCY_UNSUPPORTED', agency: decl.agency, path: `${path}.agency`, message: `PGA data for agency ${decl.agency} is not supported.` });
        return;
      }
      const hasData = decl.data !== undefined;
      const hasDisclaimer = decl.disclaimer !== undefined;
      if (hasData && hasDisclaimer) {
        issues.push({ severity: 'error', code: 'PGA_DATA_AND_DISCLAIMER', agency: decl.agency, path, cbpCode: 'PCF', message: 'A PGA line is either disclaimed or carries data, not both.' });
        return;
      }
      if (!hasData && !hasDisclaimer) {
        issues.push({ severity: 'error', code: 'PGA_EMPTY_DECLARATION', agency: decl.agency, path, message: 'Add the agency data or a disclaimer.' });
        return;
      }

      if (hasDisclaimer) {
        const code = decl.disclaimer!;
        if (!adapter.disclaimer.codes.includes(code)) {
          issues.push({ severity: 'error', code: 'PGA_DISCLAIMER_CODE', agency: decl.agency, path: `${path}.disclaimer`, message: `${decl.agency} accepts disclaimer ${adapter.disclaimer.codes.join(' or ')} only, not ${code}.` });
          return;
        }
        if (flagsKnown) {
          const req = requirement(decl.agency, flags);
          if (req.level === 'required') {
            issues.push({ severity: 'error', code: 'PGA_DISCLAIMER_NOT_ALLOWED', agency: decl.agency, path: `${path}.disclaimer`, cbpCode: 'PL1', message: `CBP flags this tariff ${req.flags.join(', ')}: ${decl.agency} data is required and a disclaimer is not allowed.` });
          } else if (req.level === 'none') {
            issues.push({ severity: 'error', code: 'PGA_DISCLAIMER_UNFLAGGED', agency: decl.agency, path: `${path}.disclaimer`, cbpCode: 'PU9', message: `This tariff has no ${decl.agency} flag, so a ${decl.agency} disclaimer is rejected. Remove it, or add data if the goods are regulated.` });
          } else if (!adapter.disclaimer.onMayFlag.includes(code)) {
            issues.push({ severity: 'error', code: 'PGA_DISCLAIMER_CODE', agency: decl.agency, path: `${path}.disclaimer`, cbpCode: 'PR9', message: `On a ${req.flags.join(', ')} line the only ${decl.agency} disclaimer allowed is ${adapter.disclaimer.onMayFlag.join(' or ')}.` });
          }
        }
      }

      issues.push(...adapter.check(decl, ctx, path));
    });

    // Each declaration is one thing or the other; so is the whole line, per agency.
    line.declarations.forEach((decl, i) => {
      if (decl.disclaimer === undefined || !line.declarations.some((d) => d.agency === decl.agency && d.data !== undefined && d.disclaimer === undefined)) return;
      issues.push({ severity: 'error', code: 'PGA_DATA_AND_DISCLAIMER', agency: decl.agency, path: `pga[${i}].disclaimer`, cbpCode: '597', message: `This line has ${decl.agency} data and a ${decl.agency} disclaimer. CBP takes one or the other on a line.` });
    });

    // Flagged agencies with nothing declared (CBP P00).
    if (flagsKnown) {
      for (const adapter of registry.values()) {
        const req = requirement(adapter.agency, flags);
        if (req.level === 'none') continue;
        if (line.declarations.some((d) => d.agency === adapter.agency)) continue;
        const enforced = ctx.flagsEnforced !== false;
        issues.push({
          severity: enforced ? 'error' : 'warning',
          code: 'PGA_DATA_MISSING',
          agency: adapter.agency,
          path: 'pga',
          cbpCode: 'P00',
          message:
            req.level === 'required'
              ? `CBP flags this tariff ${req.flags.join(', ')}: ${adapter.agency} data is required.`
              : `CBP flags this tariff ${req.flags.join(', ')}: add ${adapter.agency} data or a disclaimer.`,
        });
      }
    }
    return issues;
  }

  function toLineInput(
    line: { commercialDescription: string; declarations: PgaDeclaration[] },
    ctx: PgaEntryContext
  ): PgaLineInput | undefined {
    if (line.declarations.length === 0) return undefined;
    const sets: PgaSet[] = [];
    for (const decl of line.declarations) {
      const adapter = registry.get(decl.agency);
      if (!adapter) throw new Error(`No PGA adapter for agency ${decl.agency}`);
      if (decl.disclaimer !== undefined) {
        sets.push({
          kind: 'disclaimer',
          agencyCode: adapter.agency,
          programCode: adapter.disclaimer.programCode ?? decl.program ?? '',
          processingCode: adapter.disclaimer.processingCode ?? decl.processing,
          disclaimerCode: decl.disclaimer,
        });
      } else {
        sets.push(...adapter.toSets(decl, ctx));
      }
    }
    // PGA line numbers restart per agency (builder), so keep each agency's sets together.
    const order = [...new Set(sets.map((s) => s.agencyCode))];
    sets.sort((a, b) => order.indexOf(a.agencyCode) - order.indexOf(b.agencyCode));
    return { commercialDescription: wireText(line.commercialDescription), sets: sets.map((set) => ({ ...onWire(set), kind: set.kind }) as PgaSet) };
  }

  return { adapter: (agency) => registry.get(agency), requirement, check, toLineInput };
}
