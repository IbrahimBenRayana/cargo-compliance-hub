/**
 * Cross-checks for the transcribed FDA scenario tables. Two kinds:
 *  - pins: values read independently from the SG v2.6 tables named in each
 *    test, so a transcription slip in the data files fails here;
 *  - consistency: every table agrees with Table 4-1 and FDA's master AoC
 *    list, and no code is listed twice or in two buckets.
 */
import { describe, it, expect } from 'vitest';
import { FDA_SCENARIOS, scenarioFor } from '../index.js';
import { FDA_AOC_CODES, isKnownAocCode } from '../aocCodes.js';
import { allowedIndustryCodes } from '../commodities.js';
import type { FdaScenarioRules, RoleEntry } from '../types.js';

const byId = (id: string): FdaScenarioRules => {
  const s = FDA_SCENARIOS.find((x) => x.id === id);
  if (!s) throw new Error(`no scenario ${id}`);
  return s;
};
const codes = (entries: { code: string }[]) => entries.map((e) => e.code);
const roles = (s: FdaScenarioRules, bucket: 'mandatory' | 'conditional' | 'optional') =>
  codes(s.entityRoles[bucket] as RoleEntry[]);

describe('pins read from the SG tables', () => {
  it('cosmetics mandatory roles are MF, DEQ, FD1, DP (Table 6-11)', () => {
    expect(new Set(roles(byId('COS'), 'mandatory'))).toEqual(new Set(['MF', 'DEQ', 'FD1', 'DP']));
  });

  it('devices mandatory roles add DII, the device initial importer (Table 11-11)', () => {
    expect(new Set(roles(byId('DEV'), 'mandatory'))).toEqual(new Set(['MF', 'DEQ', 'FD1', 'DII', 'DP']));
  });

  it('non-PN food mandatory roles are MF, DEQ, FD1, DP (Table 10-12)', () => {
    expect(new Set(roles(byId('FOO_NON_PN'), 'mandatory'))).toEqual(new Set(['MF', 'DEQ', 'FD1', 'DP']));
  });

  it('in-entry PN food needs PNS, PNT, DEQ, FD1, DFP, UC and exactly one of MF, FDC, DFI; no DP (Table 9-14)', () => {
    const s = byId('FOO_PN');
    expect(new Set(roles(s, 'mandatory'))).toEqual(new Set(['PNS', 'PNT', 'DEQ', 'FD1', 'DFP', 'UC']));
    expect(s.entityRoles.exactlyOneOf.map((g) => new Set(codes(g)))).toEqual([new Set(['MF', 'FDC', 'DFI'])]);
    const all = [...roles(s, 'mandatory'), ...roles(s, 'conditional'), ...roles(s, 'optional')];
    expect(all).not.toContain('DP');
  });

  it('the FSVP importer FSV is conditional for food (Tables 9-15, 10-13)', () => {
    expect(roles(byId('FOO_PN'), 'conditional')).toContain('FSV');
    expect(roles(byId('FOO_NON_PN'), 'conditional')).toContain('FSV');
  });

  it('non-PN food intended use: optional 260.000/015.000/210.000; CCW required 130.029/970.000/980.000 (Tables 10-4, 10-5, note 5)', () => {
    const s = byId('FOO_NON_PN');
    const ccw = s.intendedUse.find((r) => r.processing.includes('CCW'));
    expect(ccw?.required).toBe(true);
    expect(new Set(codes(ccw!.codes))).toEqual(new Set(['130.029', '970.000', '980.000']));
    const nsf = s.intendedUse.find((r) => r.processing.includes('NSF'));
    expect(nsf?.required).toBe(false);
    expect(new Set(nsf!.processing)).toEqual(new Set(['NSF', 'PRO', 'FEE', 'ADD', 'DSU']));
    for (const c of ['260.000', '015.000', '210.000']) expect(codes(nsf!.codes)).toContain(c);
  });

  it('entity identification codes include 16 DUNS and 47 FEI in every scenario (e.g. Table 9-17)', () => {
    for (const s of FDA_SCENARIOS) {
      expect(codes(s.entityRoles.identificationCodes), s.id).toEqual(expect.arrayContaining(['16', '47']));
    }
  });

  it('CCW is a non-PN processing code only (Table 10-1; Table 9-1 has none)', () => {
    expect(codes(byId('FOO_NON_PN').processingCodes)).toContain('CCW');
    expect(codes(byId('FOO_PN').processingCodes)).not.toContain('CCW');
  });
});

describe('consistency with Table 4-1 and the master AoC list', () => {
  it('covers exactly the version 1 scenarios', () => {
    expect(new Set(FDA_SCENARIOS.map((s) => s.id))).toEqual(new Set(['COS', 'FOO_PN', 'FOO_NON_PN', 'DEV', 'RAD']));
  });

  it.each(['COS', 'FOO_PN', 'FOO_NON_PN', 'DEV', 'RAD'])('%s processing codes all exist in Table 4-1', (id) => {
    const s = byId(id);
    if (s.processingCodes.length === 0) {
      expect(allowedIndustryCodes(s.program, undefined)).toBeDefined();
    }
    for (const p of s.processingCodes) {
      expect(allowedIndustryCodes(s.program, p.code), `${id} ${p.code}`).toBeDefined();
    }
  });

  it.each(['COS', 'FOO_PN', 'FOO_NON_PN', 'DEV', 'RAD'])('%s: PG01 and PG02 mandatory; no record in two buckets', (id) => {
    const r = byId(id).records;
    expect(r.mandatory).toEqual(expect.arrayContaining(['PG01', 'PG02']));
    const all = [...r.mandatory, ...r.conditional, ...r.optional];
    expect(new Set(all).size).toBe(all.length);
  });

  it.each(['COS', 'FOO_PN', 'FOO_NON_PN', 'DEV', 'RAD'])('%s: no role in two buckets', (id) => {
    const s = byId(id);
    const all = [
      ...roles(s, 'mandatory'),
      ...roles(s, 'conditional'),
      ...roles(s, 'optional'),
      ...s.entityRoles.exactlyOneOf.flatMap((g) => codes(g)),
    ];
    expect(new Set(all).size).toBe(all.length);
  });

  it.each(['COS', 'FOO_PN', 'FOO_NON_PN', 'DEV', 'RAD'])('%s: intended use codes are Appendix R shaped', (id) => {
    for (const rule of byId(id).intendedUse) {
      for (const c of rule.codes) expect(c.code, `${id} ${c.code}`).toMatch(/^\d{3}\.\d{3}$/);
    }
  });

  it.each(['COS', 'FOO_PN', 'FOO_NON_PN', 'DEV', 'RAD'])(
    '%s: every AoC code is on FDA’s Oct 14 2026 master list (unlisted codes are rejected)',
    (id) => {
      const s = byId(id);
      for (const a of [...s.aoc.conditional, ...s.aoc.optional]) {
        expect(isKnownAocCode(a.code), `${id} ${a.code}`).toBe(true);
      }
    }
  );

  it('the master AoC list has unique codes and reads the qualifier column (ACC Y, CMT N; FDA AoC Oct 14 2026)', () => {
    const list = FDA_AOC_CODES.map((a) => a.code);
    expect(new Set(list).size).toBe(list.length);
    expect(FDA_AOC_CODES.find((a) => a.code === 'ACC')?.qualifierRequired).toBe(true);
    expect(FDA_AOC_CODES.find((a) => a.code === 'CMT')?.qualifierRequired).toBe(false);
    expect(FDA_AOC_CODES.find((a) => a.code === 'DA')?.qualifierRequired).toBe(true);
    expect(isKnownAocCode('ZZZ')).toBe(false);
  });

  it.each(['COS', 'FOO_PN', 'FOO_NON_PN', 'DEV', 'RAD'])(
    '%s: PG55 is in no bucket ("Not supported by FDA at this time") and UNK is a flag, never a listed code',
    (id) => {
      const s = byId(id);
      const r = s.records;
      expect([...r.mandatory, ...r.conditional, ...r.optional]).not.toContain('PG55');
      for (const rule of s.intendedUse) {
        expect(rule.unkAllowed).toBe(true);
        expect(codes(rule.codes)).not.toContain('UNK');
      }
    }
  );

  it('scenarioFor picks chapter 9 for PN-in-entry food and chapter 10 otherwise', () => {
    expect(scenarioFor('FOO', { priorNoticeInEntry: true })?.id).toBe('FOO_PN');
    expect(scenarioFor('FOO', { priorNoticeInEntry: false })?.id).toBe('FOO_NON_PN');
    expect(scenarioFor('COS', { priorNoticeInEntry: false })?.id).toBe('COS');
    expect(scenarioFor('DRU', { priorNoticeInEntry: false })).toBeUndefined();
  });
});
