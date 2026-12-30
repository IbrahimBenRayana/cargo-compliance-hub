import { describe, it, expect } from 'vitest';
import { createPgaEngine } from '../engine.js';
import { fdaAdapter } from '../fda/adapter.js';
import type { FdaLineData } from '../fda/types.js';
import type { PgaDeclaration, PgaEntryContext } from '../types.js';
import type { PgaDataSet } from '../../../abi-engine/pga/builder.js';
import { nhtsaStubAdapter } from './nhtsaStub.js';

const engine = createPgaEngine([fdaAdapter, nhtsaStubAdapter]);
const ctx: PgaEntryContext = { entryType: '01', modeOfTransport: '11', arrival: { dateMMDDCCYY: '08202026' } };

const maker = { name: 'MAKER', address1: '8 INDUSTRIAL RD', city: 'SHENZHEN', country: 'CN' };
const importer = { name: 'IMPORTER', address1: '1 MAIN ST', city: 'LOS ANGELES', stateProvince: 'CA', zip: '90001', country: 'US' };
/** A cosmetic line that passes every FDA check. */
function fdaData(over: Partial<FdaLineData> = {}): FdaLineData {
  return {
    productCode: '53A--01',
    intendedUseCode: '980.000',
    commonName: 'LIPSTICK',
    countryOfProduction: 'CN',
    parties: [
      { role: 'MF', party: maker },
      { role: 'DEQ', party: maker },
      { role: 'FD1', party: importer, contact: { name: 'A PERSON', phone: '2135550100', email: 'A@EXAMPLE.COM' } },
      { role: 'DP', party: importer },
    ],
    ...over,
  };
}
const cosmetic: PgaDeclaration = { agency: 'FDA', program: 'COS', data: fdaData() };
const disclaimA: PgaDeclaration = { agency: 'FDA', disclaimer: 'A' };

const codes = (issues: { code: string }[]) => issues.map((i) => i.code);
const cbp = (issues: { cbpCode?: string }[]) => issues.map((i) => i.cbpCode).filter(Boolean);

function onlySet(decl: PgaDeclaration, c: PgaEntryContext = ctx): PgaDataSet {
  const input = engine.toLineInput({ commercialDescription: 'X', declarations: [decl] }, c)!;
  expect(input.sets).toHaveLength(1);
  return input.sets[0] as PgaDataSet;
}

describe('shared engine: registry and envelope', () => {
  it('refuses an adapter registered twice', () => {
    expect(() => createPgaEngine([fdaAdapter, fdaAdapter])).toThrow(/twice/);
  });

  it('reports an agency with no adapter', () => {
    expect(codes(engine.check({ declarations: [{ agency: 'EPA', program: 'TSC', data: {} }] }, ctx))).toEqual(['PGA_AGENCY_UNSUPPORTED']);
  });

  it('rejects data and a disclaimer together (PCF), and an empty declaration', () => {
    const both = engine.check({ declarations: [{ ...cosmetic, disclaimer: 'A' }] }, ctx);
    expect(cbp(both)).toEqual(['PCF']);
    expect(codes(engine.check({ declarations: [{ agency: 'FDA', program: 'COS' }] }, ctx))).toEqual(['PGA_EMPTY_DECLARATION']);
  });

  it('rejects a disclaimer code the agency does not accept', () => {
    expect(codes(engine.check({ declarations: [{ agency: 'FDA', disclaimer: 'B' }] }, ctx))).toEqual(['PGA_DISCLAIMER_CODE']);
  });

  it('returns undefined for a line with no declarations', () => {
    expect(engine.toLineInput({ commercialDescription: 'X', declarations: [] }, ctx)).toBeUndefined();
  });

  it('keeps each agency together so PGA line numbers restart per agency', () => {
    const nht: PgaDeclaration = { agency: 'NHT', program: 'OFF', data: { importer, importerContact: {}, certifier: { name: 'C' } } };
    const input = engine.toLineInput({ commercialDescription: 'X', declarations: [cosmetic, nht, disclaimA] }, ctx)!;
    expect(input.sets.map((s) => s.agencyCode)).toEqual(['FDA', 'FDA', 'NHT']);
  });
});

describe('shared engine: flag decision table (spec R-7)', () => {
  it('derives the strongest level from the agency own flags only', () => {
    expect(engine.requirement('FDA', ['FD1', 'FD4', 'NH1', 'FD0'])).toEqual({ agency: 'FDA', flags: ['FD1', 'FD4'], level: 'required' });
    expect(engine.requirement('FDA', ['FD3']).level).toBe('may');
    expect(engine.requirement('FDA', ['NH1']).level).toBe('none');
  });

  it.each([
    ['FD1', 'data', []],
    ['FD1', 'disclaimer A', []],
    ['FD1', 'nothing', ['P00']],
    ['FD2', 'data', []],
    ['FD2', 'disclaimer A', ['PL1']],
    ['FD2', 'nothing', ['P00']],
    ['FD3', 'data', []],
    ['FD3', 'disclaimer A', []],
    ['FD3', 'nothing', ['P00']],
    ['FD4', 'disclaimer A', ['PL1']],
    ['FD4', 'nothing', ['P00']],
    [undefined, 'data', []],
    [undefined, 'disclaimer A', ['PU9']],
    [undefined, 'nothing', []],
  ] as const)('flag %s with %s gives %j', (flag, what, expected) => {
    const declarations = what === 'data' ? [cosmetic] : what === 'disclaimer A' ? [disclaimA] : [];
    const issues = engine.check({ flags: flag ? [flag] : [], declarations }, ctx);
    expect(cbp(issues)).toEqual(expected);
  });

  it('refuses a disclaimer beside data from the same agency on one line (AE error 597)', () => {
    expect(engine.check({ declarations: [cosmetic, disclaimA] }, { ...ctx, arrival: { ...ctx.arrival!, timeHHMM: '0900' } })).toMatchObject([
      { severity: 'error', code: 'PGA_DATA_AND_DISCLAIMER', agency: 'FDA', path: 'pga[1].disclaimer', cbpCode: '597' },
    ]);
  });

  it('allows only A on a may flag (PR9)', () => {
    const issues = engine.check({ flags: ['FD1'], declarations: [{ agency: 'FDA', disclaimer: 'F' }] }, { ...ctx, entryType: '21' });
    expect(cbp(issues)).toEqual(['PR9']);
  });

  it('skips the flag table when the flags are unknown', () => {
    expect(engine.check({ declarations: [disclaimA] }, ctx)).toEqual([]);
  });

  it('turns missing data into a warning where the flags are not enforced', () => {
    const [issue] = engine.check({ flags: ['FD2'], declarations: [] }, { ...ctx, flagsEnforced: false });
    expect(issue).toMatchObject({ severity: 'warning', cbpCode: 'P00', agency: 'FDA' });
  });
});

describe('FDA adapter: checks the mapping relies on', () => {
  it('accepts disclaimer F on entry type 21 only (SG Table 5-3)', () => {
    const f: PgaDeclaration = { agency: 'FDA', disclaimer: 'F' };
    expect(codes(engine.check({ declarations: [f] }, ctx))).toEqual(['FDA_DISCLAIMER_F_ENTRY_TYPE']);
    expect(engine.check({ declarations: [f] }, { ...ctx, entryType: '21' })).toEqual([]);
  });

  it('rejects malformed data and programs outside version 1', () => {
    expect(codes(engine.check({ declarations: [{ agency: 'FDA', program: 'COS', data: { productCode: 1 } }] }, ctx))).toEqual(['FDA_DATA_INVALID']);
    expect(codes(engine.check({ declarations: [{ ...cosmetic, program: 'DRU' }] }, ctx))).toEqual(['FDA_PROGRAM_UNSUPPORTED']);
  });

  it('checks the processing code against the chapter', () => {
    expect(codes(engine.check({ declarations: [{ ...cosmetic, processing: 'PRO' }] }, ctx))).toEqual(['FDA_PROCESSING_CODE']);
    expect(codes(engine.check({ declarations: [{ ...cosmetic, program: 'FOO' }] }, ctx))).toEqual(['FDA_PROCESSING_CODE']);
    expect(codes(engine.check({ declarations: [{ ...cosmetic, program: 'FOO', processing: 'CCW' }] }, ctx))).not.toContain('FDA_PROCESSING_CODE');
    expect(codes(engine.check({ declarations: [{ ...cosmetic, program: 'DEV', processing: 'XXX' }] }, ctx))).toEqual(['FDA_PROCESSING_CODE']);
  });

  it('rejects an affirmation tied to a role the line does not have', () => {
    const decl = { ...cosmetic, data: fdaData({ affirmations: [{ code: 'PFR', value: '1', role: 'PNS' }] }) };
    expect(codes(engine.check({ declarations: [decl] }, ctx))).toContain('FDA_AFFIRMATION_ROLE');
  });
});

describe('FDA adapter: mapping', () => {
  it('sends what was typed in the letters CBP reads', () => {
    const typed = { ...maker, name: 'Café São Paulo Ltda', city: 'São Paulo' };
    const set = onlySet({ ...cosmetic, data: fdaData({ commonName: 'Lipstick “Rouge”', parties: [{ role: 'MF', party: typed }, ...fdaData().parties.slice(1)] }) });
    expect(set.productName).toBe('LIPSTICK "ROUGE"');
    expect(set.entities?.[0]).toMatchObject({ name: 'CAFE SAO PAULO LTDA', city: 'SAO PAULO' });
    expect(engine.toLineInput({ commercialDescription: 'Crème', declarations: [cosmetic] }, ctx)?.commercialDescription).toBe('CREME');
  });

  it('uses growth (262) for natural state food, then shipment and refusals', () => {
    const set = onlySet({ agency: 'FDA', program: 'FOO', processing: 'NSF', data: fdaData({ countryOfShipment: 'MX', refusedBy: ['CA', 'JP'] }) });
    expect(set.sources).toEqual([
      { typeCode: '262', countryCode: 'CN' },
      { typeCode: 'CSH', countryCode: 'MX' },
      { typeCode: '294', countryCode: 'CA' },
      { typeCode: '294', countryCode: 'JP' },
    ]);
  });

  it('sends a separately filed PN confirmation as PG14 PNC, with no PN conveyance data', () => {
    const set = onlySet({
      agency: 'FDA',
      program: 'FOO',
      processing: 'PRO',
      data: fdaData({ priorNotice: { kind: 'filed', confirmationNumber: '123456789012' } }),
    }, { ...ctx, vesselName: 'V', containers: ['C1'], portOfUnlading: '3001' });
    expect(set.lpcos).toEqual([{ transactionType: '1', typeCode: 'PNC', number: '123456789012' }]);
    expect(set.affirmations).toBeUndefined();
    expect(set.containers).toBeUndefined();
    expect(set.arrival).toEqual({ status: 'A', dateMMDDCCYY: '08202026', timeHHMM: undefined, locationCode: undefined, location: undefined });
  });

  it('PN in the entry by rail: rail cars, and carrier name only without a SCAC', () => {
    const decl: PgaDeclaration = { agency: 'FDA', program: 'FOO', processing: 'PRO', data: fdaData({ priorNotice: { kind: 'inEntry', carrierName: 'CN RAIL' } }) };
    const rail = { ...ctx, modeOfTransport: '20', railCars: ['TTGX123', 'TTGX456'], vesselName: 'IGNORED' };
    expect(onlySet(decl, rail).affirmations).toEqual([
      { code: 'RNO', qualifier: 'TTGX123' },
      { code: 'RNO', qualifier: 'TTGX456' },
      { code: 'CAN', qualifier: 'CN RAIL' },
    ]);
    expect(onlySet(decl, { ...rail, carrierCode: 'CNRU' }).affirmations?.map((a) => a.code)).toEqual(['RNO', 'RNO']);
  });

  it('PN fields on the line override the entry facts, but for the vessel the entry itself names', () => {
    const decl: PgaDeclaration = { agency: 'FDA', program: 'FOO', processing: 'PRO', data: fdaData({ priorNotice: { kind: 'inEntry', vesselName: 'LINE VESSEL', containers: ['LINE1'] } }) };
    const set = onlySet(decl, { ...ctx, vesselName: 'ENTRY VESSEL', containers: ['ENTRY1'] });
    expect(set.affirmations).toEqual([{ code: 'VES', qualifier: 'ENTRY VESSEL' }]);
    expect(set.containers).toEqual(['LINE1']);
  });

  it('sends the chosen identifier, else the first one FDA can carry', () => {
    const party = { ...maker, identifiers: [{ type: 'FFR' as const, value: '11111111111' }, { type: 'DUNS' as const, value: '123456789' }, { type: 'FEI' as const, value: '3000000001' }] };
    const set = onlySet({ ...cosmetic, data: fdaData({ parties: [{ role: 'MF', party }, { role: 'DEQ', party, identifier: 'FEI' }] }) });
    expect(set.entities.map((e) => [e.roleCode, e.identificationCode, e.number])).toEqual([
      ['MF', '16', '123456789'],
      ['DEQ', '47', '3000000001'],
    ]);
  });

  it('sends a disclaimer with program and processing FDA', () => {
    const input = engine.toLineInput({ commercialDescription: 'X', declarations: [disclaimA] }, ctx)!;
    expect(input.sets).toEqual([{ kind: 'disclaimer', agencyCode: 'FDA', programCode: 'FDA', processingCode: 'FDA', disclaimerCode: 'A' }]);
  });
});
