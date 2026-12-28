/**
 * CTPAT pre-send rules (docs/specs/foreign-ior-rule.md §4), phased by
 * CSMS #70738275: ACE warns through May 5, 2027 and rejects from May 6;
 * CTPAT certified counts like validated through July 5, 2028.
 */
import { describe, it, expect } from 'vitest';
import { ctpatChecks, declarationChange, type CtpatCheckInput } from '../ctpatRules.js';

const WARNING_PERIOD = new Date('2027-01-05T15:00:00Z');
const LAST_WARNING_MINUTE = new Date('2027-05-06T03:59:59Z'); // 11:59 PM EDT, May 5
const REJECTS = new Date('2027-05-06T04:00:00Z');
const LAST_CERTIFIED_MINUTE = new Date('2028-07-06T03:59:59Z');
const VALIDATED_ONLY = new Date('2028-07-06T04:00:00Z');

const foreign = { usImporterOfRecord: false, brokerActingAsIor: false };
const brokerIor = { usImporterOfRecord: false, brokerActingAsIor: true, principalOnPoa: '12-3456789' };
const usBrokerIor = { usImporterOfRecord: true, brokerActingAsIor: true };

const check = (input: Omit<CtpatCheckInput, 'now'>, now = WARNING_PERIOD) => {
  const r = ctpatChecks({ ...input, now });
  return { blocks: r.blocks.map((b) => b.field), warnings: r.warnings.map((w) => w.code), messages: r.warnings.map((w) => w.message) };
};

describe('ctpatChecks', () => {
  it('has nothing to say without a declaration, or for a U.S. importer filing for itself', () => {
    expect(check({ filerCtpat: 'NONE' })).toMatchObject({ blocks: [], warnings: [] });
    expect(check({ declaration: { usImporterOfRecord: true, brokerActingAsIor: false }, filerCtpat: 'NONE', iorCtpat: 'NONE' }))
      .toMatchObject({ blocks: [], warnings: [] });
  });

  it('warns when neither the foreign importer nor the filer is in CTPAT, and not when either is', () => {
    expect(check({ declaration: foreign, filerCtpat: 'NONE', iorCtpat: 'UNKNOWN' }).warnings).toEqual(['CTPAT_FOREIGN_IOR']);
    for (const status of ['VALIDATED', 'CERTIFIED']) {
      expect(check({ declaration: foreign, filerCtpat: status, iorCtpat: 'NONE' }).warnings).toEqual([]);
      expect(check({ declaration: foreign, filerCtpat: 'NONE', iorCtpat: status }).warnings).toEqual([]);
    }
  });

  it('warns about the principal when the broker is the importer of record', () => {
    expect(check({ declaration: brokerIor, filerCtpat: 'NONE', iorCtpat: 'NONE' }).warnings).toEqual(['CTPAT_PRINCIPAL']);
    expect(check({ declaration: brokerIor, filerCtpat: 'NONE', iorCtpat: 'CERTIFIED' }).warnings).toEqual([]);
  });

  it('says CBP accepts with a warning through May 5, 2027, and rejects from May 6', () => {
    const before = check({ declaration: foreign, filerCtpat: 'NONE' }, LAST_WARNING_MINUTE).messages[0];
    expect(before).toMatch(/accept.*with a warning/i);
    expect(before).toMatch(/from May 6, 2027/i);
    const after = check({ declaration: foreign, filerCtpat: 'NONE' }, REJECTS).messages[0];
    expect(after).toMatch(/will likely reject/i);
    expect(after).not.toMatch(/with a warning/i);
  });

  it('a missing principal is a warning until May 6, 2027, then blocks the send (892, SE 338)', () => {
    expect(check({ declaration: usBrokerIor, filerCtpat: 'NONE' }, LAST_WARNING_MINUTE)).toMatchObject({ blocks: [], warnings: ['PRINCIPAL_MISSING'] });
    expect(check({ declaration: usBrokerIor, filerCtpat: 'NONE' }, REJECTS)).toMatchObject({ blocks: ['ior.principalOnPoa'], warnings: [] });
    expect(check({ declaration: usBrokerIor, filerCtpat: 'VALIDATED' }, REJECTS)).toMatchObject({ blocks: [], warnings: [] });
  });

  it('stops counting CTPAT certified as enough on July 6, 2028', () => {
    const certified = { declaration: foreign, filerCtpat: 'CERTIFIED', iorCtpat: 'CERTIFIED' };
    expect(check(certified, LAST_CERTIFIED_MINUTE).warnings).toEqual([]);
    expect(check(certified, VALIDATED_ONLY).warnings).toEqual(['CTPAT_FOREIGN_IOR']);
    expect(check({ ...certified, filerCtpat: 'VALIDATED' }, VALIDATED_ONLY).warnings).toEqual([]);
  });
});

describe('declarationChange (ES 896: no changes once the summary is in CBP control)', () => {
  const us = { usImporterOfRecord: true, brokerActingAsIor: false };

  it('warns when a replacement changes what CBP was told', () => {
    expect(declarationChange(us, foreign)?.code).toBe('IOR_DECLARATION_CHANGED');
    expect(declarationChange(us, { ...us, brokerActingAsIor: true })?.code).toBe('IOR_DECLARATION_CHANGED');
    expect(declarationChange(brokerIor, { ...brokerIor, principalOnPoa: '98-7654321' })?.code).toBe('IOR_DECLARATION_CHANGED');
  });

  it('is quiet when nothing changed, or CBP was never told', () => {
    expect(declarationChange(us, { ...us, principalOnPoa: undefined })).toBeNull();
    expect(declarationChange(undefined, us)).toBeNull();
    expect(declarationChange(us, undefined)).toBeNull();
  });
});
