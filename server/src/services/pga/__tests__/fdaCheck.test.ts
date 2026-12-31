/**
 * FDA pre-filing checks (spec "Pre-filing checks", task 4). Each version 1
 * chapter has a valid baseline that passes with no error; each test breaks
 * one thing. Every CERT error in the scenario notes has a test showing the
 * check catches it first: FPS1, FPE5, FPDL, FPDM, FPN9, FPW5, FPF6, FPI9,
 * FPT7 (FP00 is the engine's P00; FP93 is the mapper's numeric code 47).
 */
import { describe, it, expect } from 'vitest';
import { checkFda } from '../fda/check.js';
import { fdaAdapter } from '../fda/adapter.js';
import type { FdaLineData, FdaPartyRef } from '../fda/types.js';
import type { PgaDeclaration, PgaEntryContext, PgaIssue, PgaPartyData } from '../types.js';

const maker: PgaPartyData = { name: 'MAKER LTD', address1: '1 MILL RD', city: 'LEEDS', country: 'GB' };
const importer: PgaPartyData = { name: 'IMPORTER LLC', address1: '100 MARKET ST', city: 'LOS ANGELES', stateProvince: 'CA', zip: '90001', country: 'US' };
const full = { name: 'A PERSON', phone: '2135550100', email: 'A@EXAMPLE.COM' };
const fsv = (): FdaPartyRef => ({ role: 'FSV', party: { ...importer, identifiers: [{ type: 'DUNS', value: '123456789' }] }, contact: { name: 'A PERSON', email: 'A@EXAMPLE.COM' } });

const ctx: PgaEntryContext = {
  entryType: '01',
  modeOfTransport: '11',
  carrierCode: 'MAEU',
  portOfUnlading: '3001',
  arrival: { dateMMDDCCYY: '08202026', timeHHMM: '0900' },
  now: new Date('2026-08-19T09:00:00Z'),
};

type Base = { decl: PgaDeclaration; data: FdaLineData };
const nonFoodParties = (extra: FdaPartyRef[] = []): FdaPartyRef[] => [
  { role: 'MF', party: maker },
  { role: 'DEQ', party: maker },
  { role: 'FD1', party: importer, contact: full },
  ...extra,
  { role: 'DP', party: importer },
];

const BASES: Record<string, () => Base> = {
  COS: () => {
    const data: FdaLineData = { productCode: '53GK-05', intendedUseCode: '980.000', commonName: 'LIPSTICK', countryOfProduction: 'GB', parties: nonFoodParties() };
    return { data, decl: { agency: 'FDA', program: 'COS', data } };
  },
  DEV: () => {
    const data: FdaLineData = {
      productCode: '74D--PS',
      intendedUseCode: '140.000',
      commonName: 'CATHETER',
      countryOfProduction: 'GB',
      parties: nonFoodParties([{ role: 'DII', party: importer }]),
    };
    return { data, decl: { agency: 'FDA', program: 'DEV', processing: 'NED', data } };
  },
  RAD: () => {
    const data: FdaLineData = { productCode: '95R--ES', intendedUseCode: '980.000', commonName: 'LASER POINTER', countryOfProduction: 'GB', parties: nonFoodParties() };
    return { data, decl: { agency: 'FDA', program: 'RAD', processing: 'REP', data } };
  },
  CCW: () => {
    const data: FdaLineData = { productCode: '52AOJ51', intendedUseCode: '130.029', commonName: 'COFFEE MAKER', countryOfProduction: 'GB', parties: nonFoodParties() };
    return { data, decl: { agency: 'FDA', program: 'FOO', processing: 'CCW', data } };
  },
  FOO_FILED_PN: () => {
    const data: FdaLineData = {
      productCode: '33LGT07',
      commonName: 'CHOCOLATE CANDY',
      countryOfProduction: 'GB',
      parties: [...nonFoodParties(), fsv()],
      priorNotice: { kind: 'filed', confirmationNumber: '123456789012' },
    };
    return { data, decl: { agency: 'FDA', program: 'FOO', processing: 'PRO', data } };
  },
  FOO_PN: () => {
    const data: FdaLineData = {
      productCode: '33LGT07',
      commonName: 'CHOCOLATE CANDY',
      countryOfProduction: 'GB',
      countryOfShipment: 'GB',
      parties: [
        { role: 'MF', party: maker },
        { role: 'DEQ', party: maker },
        { role: 'FD1', party: importer, contact: full },
        { role: 'DFP', party: importer },
        { role: 'UC', party: importer },
        { role: 'PNS', party: importer, contact: full },
        { role: 'PNT', party: importer, contact: full },
        fsv(),
      ],
      affirmations: [{ code: 'PFR', value: '12345678901', role: 'MF' }],
      packaging: [{ quantityHundredths: 500, uom: 'KG' }],
      priorNotice: { kind: 'inEntry', vesselName: 'EVER GIVEN', voyageNumber: '0823E', containers: ['MAEU1234567'] },
    };
    return { data, decl: { agency: 'FDA', program: 'FOO', processing: 'PRO', data } };
  },
};

function run(base: Base, mutate: (d: FdaLineData, decl: PgaDeclaration) => void = () => {}, c: PgaEntryContext = ctx): PgaIssue[] {
  mutate(base.data, base.decl);
  return checkFda(base.decl, c, 'pga[0]');
}
const errors = (issues: PgaIssue[]) => issues.filter((i) => i.severity === 'error');
const codes = (issues: PgaIssue[]) => errors(issues).map((i) => i.code);
const warnings = (issues: PgaIssue[]) => issues.filter((i) => i.severity === 'warning').map((i) => i.code);
const role = (d: FdaLineData, r: string) => d.parties.find((p) => p.role === r)!;

describe('valid baselines pass', () => {
  it.each(Object.keys(BASES))('%s has no error and no warning', (name) => {
    expect(run(BASES[name]())).toEqual([]);
  });
});

describe('CERT errors are caught before transmission', () => {
  it('FPS1: food subject to PN with no PN', () => {
    const issues = run(BASES.FOO_FILED_PN(), (d) => delete d.priorNotice);
    expect(errors(issues).map((i) => i.cbpCode)).toEqual(['FPS1']);
  });
  it('FPE5: PN in the entry without country of shipment', () => {
    expect(errors(run(BASES.FOO_PN(), (d) => delete d.countryOfShipment)).map((i) => i.cbpCode)).toEqual(['FPE5']);
  });
  it('FPDL: a mandatory PN role is missing', () => {
    const issues = run(BASES.FOO_PN(), (d) => (d.parties = d.parties.filter((p) => p.role !== 'PNT')));
    expect(errors(issues).map((i) => [i.code, i.cbpCode])).toEqual([['FDA_ROLE_MISSING', 'FPDL']]);
  });
  it('FPDM: DP on a chapter 9 PN line', () => {
    const issues = run(BASES.FOO_PN(), (d) => d.parties.push({ role: 'DP', party: importer }));
    expect(errors(issues).map((i) => i.cbpCode)).toEqual(['FPDM']);
  });
  it('FPN9: no PFR or FME with the manufacturer', () => {
    expect(errors(run(BASES.FOO_PN(), (d) => (d.affirmations = []))).map((i) => i.cbpCode)).toEqual(['FPN9']);
    expect(codes(run(BASES.FOO_PN(), (d) => (d.affirmations = [{ code: 'FME', value: 'K', role: 'MF' }])))).toEqual([]);
  });
  it('FPW5: containerized water PN without containers', () => {
    const issues = run(BASES.FOO_PN(), (d) => (d.priorNotice = { kind: 'inEntry', vesselName: 'V' }));
    expect(errors(issues).map((i) => i.cbpCode)).toEqual(['FPW5']);
  });
  it('FPF6: an identifier FDA does not take', () => {
    const issues = run(BASES.COS(), (d) => (role(d, 'MF').identifier = 'EIN'));
    expect(errors(issues).map((i) => i.cbpCode)).toEqual(['FPF6']);
  });
  it('FPI9: a contact without a phone', () => {
    const issues = run(BASES.CCW(), (d) => (role(d, 'FD1').contact = { name: 'A PERSON', email: 'A@EXAMPLE.COM' }));
    expect(errors(issues).map((i) => i.cbpCode)).toEqual(['FPI9', 'FPI9']);
  });
  it('FPT7: PN with no port of arrival', () => {
    expect(errors(run(BASES.FOO_PN(), undefined, { ...ctx, portOfUnlading: undefined })).map((i) => i.cbpCode)).toEqual(['FPT7']);
  });
});

describe('product code (SG Table 9-7, Table 4-1)', () => {
  it("warns when FDA's own list does not have the code, and says which part is wrong", () => {
    const said = (code: string) => run(BASES.COS(), (d) => (d.productCode = code)).map((i) => [i.severity, i.code, i.message]);
    expect(said('53GK-05')).toEqual([]);
    expect(said('53G--05')).toEqual([['warning', 'FDA_PRODUCT_NOT_LISTED', expect.stringContaining('characters 4 and 5')]]);
    expect(said('53GK-00')).toEqual([['warning', 'FDA_PRODUCT_NOT_LISTED', expect.stringContaining('no product code 53GK-00')]]);
  });

  it.each(['33LGT0', '33LGT071', '3XLGT07', '33L1T07', '33lgt07'])('rejects the structure of %s', (code) => {
    expect(codes(run(BASES.COS(), (d) => (d.productCode = code)))).toContain('FDA_PRODUCT_CODE');
  });
  it('rejects an industry outside the program', () => {
    expect(codes(run(BASES.COS(), (d) => (d.productCode = '33LGT07')))).toEqual(['FDA_PRODUCT_INDUSTRY']);
  });
});

describe('intended use (spec R-4)', () => {
  it('is required for COS, DEV, RAD and CCW', () => {
    for (const name of ['COS', 'DEV', 'RAD', 'CCW']) expect(codes(run(BASES[name](), (d) => delete d.intendedUseCode))).toEqual(['FDA_INTENDED_USE']);
  });
  it('is optional for other food, but must be one of its codes', () => {
    expect(codes(run(BASES.FOO_PN(), (d) => delete d.intendedUseCode))).toEqual([]);
    expect(codes(run(BASES.FOO_PN(), (d) => (d.intendedUseCode = '260.000')))).toEqual([]);
    expect(codes(run(BASES.FOO_PN(), (d) => (d.intendedUseCode = '130.029')))).toEqual(['FDA_INTENDED_USE']);
  });
  it('accepts UNK with a manual-review warning', () => {
    const issues = run(BASES.DEV(), (d) => (d.intendedUseCode = 'UNK'));
    expect(codes(issues)).toEqual([]);
    expect(warnings(issues)).toEqual(['FDA_INTENDED_USE_UNKNOWN']);
  });
});

describe('roles (spec R-5)', () => {
  it('DEV needs the device initial importer', () => {
    expect(codes(run(BASES.DEV(), (d) => (d.parties = d.parties.filter((p) => p.role !== 'DII'))))).toEqual(['FDA_ROLE_MISSING']);
  });
  it('sends each role once', () => {
    expect(codes(run(BASES.COS(), (d) => d.parties.push({ role: 'DEQ', party: maker })))).toEqual(['FDA_ROLE_DUPLICATE']);
  });
  it('PN lines take exactly one of MF, DFI, FDC; grower only for natural state', () => {
    expect(codes(run(BASES.FOO_PN(), (d) => d.parties.push({ role: 'DFI', party: maker })))).toEqual(['FDA_ROLE_ONE_OF', 'FDA_ROLE_NATURAL_STATE']);
    const grower = run(BASES.FOO_PN(), (d, decl) => {
      decl.processing = 'NSF';
      d.productCode = '20AGT07';
      role(d, 'MF').role = 'DFI';
      d.affirmations = [];
    });
    expect(codes(grower)).toEqual([]);
  });
});

describe('parties, identifiers and contacts', () => {
  it('checks DUNS and FEI formats', () => {
    expect(codes(run(BASES.COS(), (d) => (role(d, 'MF').party = { ...maker, identifiers: [{ type: 'DUNS', value: '12345678' }] })))).toEqual(['FDA_PARTY_IDENTIFIER']);
    expect(codes(run(BASES.COS(), (d) => (role(d, 'MF').party = { ...maker, identifiers: [{ type: 'FEI', value: '12345678901' }] })))).toEqual(['FDA_PARTY_IDENTIFIER']);
    expect(codes(run(BASES.COS(), (d) => (role(d, 'MF').party = { ...maker, identifiers: [{ type: 'FEI', value: '3004567891' }] })))).toEqual([]);
  });
  it('a chosen identifier must be on file', () => {
    expect(codes(run(BASES.COS(), (d) => (role(d, 'MF').identifier = 'FEI')))).toEqual(['FDA_PARTY_IDENTIFIER']);
  });
  it('a US address needs state and postal code', () => {
    expect(codes(run(BASES.COS(), (d) => (role(d, 'DP').party = { ...importer, zip: undefined })))).toEqual(['FDA_PARTY_ADDRESS']);
  });
  it('non-food lines need a full FD1 contact and take contacts on FD1 and PK only', () => {
    expect(codes(run(BASES.RAD(), (d) => delete role(d, 'FD1').contact))).toEqual(['FDA_CONTACT_MISSING']);
    expect(codes(run(BASES.COS(), (d) => (role(d, 'DP').contact = full)))).toEqual(['FDA_CONTACT_ROLE']);
  });
  it('one plain email address per contact', () => {
    expect(codes(run(BASES.COS(), (d) => (role(d, 'FD1').contact = { ...full, email: 'A@EXAMPLE.COM; B@EXAMPLE.COM' })))).toEqual(['FDA_CONTACT']);
  });
});

describe('FSVP importer (spec R-9)', () => {
  it('is required for processed food unless exempt', () => {
    const noFsv = (d: FdaLineData) => (d.parties = d.parties.filter((p) => p.role !== 'FSV'));
    expect(codes(run(BASES.FOO_FILED_PN(), noFsv))).toEqual(['FDA_FSVP_MISSING']);
    expect(codes(run(BASES.FOO_FILED_PN(), (d) => (noFsv(d), (d.affirmations = [{ code: 'FSX' }]))))).toEqual([]);
    expect(codes(run(BASES.FOO_FILED_PN(), (d) => (noFsv(d), (d.productCode = '16AGT07'))))).toEqual([]);
    expect(codes(run(BASES.CCW()))).toEqual([]);
  });
  it('needs DUNS, a US address in a state, DC or PR, and an email', () => {
    expect(codes(run(BASES.FOO_FILED_PN(), (d) => (role(d, 'FSV').party = { ...importer, identifiers: [{ type: 'FEI', value: '1' }] })))).toEqual(['FDA_FSVP_DUNS']);
    expect(codes(run(BASES.FOO_FILED_PN(), (d) => (role(d, 'FSV').party = { ...role(d, 'FSV').party, stateProvince: 'ON', country: 'CA' })))).toEqual(['FDA_FSVP_ADDRESS']);
    expect(codes(run(BASES.FOO_FILED_PN(), (d) => (role(d, 'FSV').contact = { name: 'A PERSON' })))).toEqual(['FDA_FSVP_EMAIL']);
  });
});

describe('affirmations (spec R-6)', () => {
  it('rejects codes off FDA list, missing values and duplicates', () => {
    expect(codes(run(BASES.COS(), (d) => (d.affirmations = [{ code: 'PND' }])))).toEqual(['FDA_AOC_UNKNOWN']);
    expect(codes(run(BASES.COS(), (d) => (d.affirmations = [{ code: 'COS' }])))).toEqual(['FDA_AOC_QUALIFIER']);
    expect(codes(run(BASES.FOO_PN(), (d) => d.affirmations!.push({ code: 'PFR', value: '12345678901', role: 'MF' })))).toEqual(['FDA_AOC_DUPLICATE']);
  });
  it('warns on a listed code outside the chapter table', () => {
    const issues = run(BASES.COS(), (d) => (d.affirmations = [{ code: 'VES', value: 'V' }]));
    expect(codes(issues)).toEqual([]);
    expect(warnings(issues)).toEqual(['FDA_AOC_CHAPTER']);
  });
  it('PN conveyance codes come from the entry, not typed on the line', () => {
    expect(codes(run(BASES.FOO_PN(), (d) => d.affirmations!.push({ code: 'VES', value: 'V' })))).toEqual(['FDA_AOC_FROM_ENTRY']);
  });
  it('low-acid canned food needs FCE, SID, and VOL or the size of the container (SG 9.13 Note 3)', () => {
    const lacf = run(BASES.FOO_FILED_PN(), (d) => (d.productCode = '33LGF07'));
    expect(codes(lacf)).toEqual(['FDA_AOC_LACF', 'FDA_AOC_LACF', 'FDA_AOC_LACF']);
    const numbers = [{ code: 'FCE', value: '12345' }, { code: 'SID', value: '20260101001' }];
    const canned = (over: Partial<FdaLineData>) => codes(run(BASES.FOO_FILED_PN(), (d) => Object.assign(d, { productCode: '33LGF07' }, over)));
    expect(canned({ affirmations: [...numbers, { code: 'VOL', value: '12 OZ' }] })).toEqual([]);
    expect(canned({ affirmations: numbers, containerDimensions: ['0307', '0409'] })).toEqual([]);
    expect(canned({ affirmations: numbers, containerDimensions: ['0307'] })).toEqual(['FDA_CONTAINER_SIZE']);
    expect(canned({ affirmations: numbers, containerDimensions: ['0307', '0416'] })).toEqual(['FDA_CONTAINER_SIZE']);
    expect(canned({ affirmations: numbers, containerDimensions: ['0307', '0000'] })).toEqual(['FDA_CONTAINER_SIZE']);
  });
  it('takes the size of the container for canned food only (SG Table 9-29)', () => {
    expect(codes(run(BASES.FOO_FILED_PN(), (d) => (d.containerDimensions = ['0307', '0409'])))).toEqual(['FDA_CONTAINER_SIZE']);
  });
  it.each([
    ['PFR', '1234567890'], ['PFR', '1234567890A'], ['FME', 'Z'], ['FCE', '1234'], ['SID', '20261301001'], ['SID', '2026010101'],
  ])('refuses %s written as %s (SG Tables 9-21, 9-22)', (code, value) => {
    const role = ['PFR', 'FME'].includes(code) ? 'MF' : undefined;
    const issues = run(BASES.FOO_PN(), (d) => (d.affirmations = [...(role ? [] : d.affirmations!), { code, value, role }]));
    expect(errors(issues).map((i) => [i.code, i.path])).toEqual([['FDA_AOC_FORM', `pga[0].data.affirmations[${role ? 0 : 1}].value`]]);
  });
  it('takes each reason a maker has no registration (SG Appendix B)', () => {
    for (const value of ['A', 'B', 'C', 'D', 'E', 'F', 'K']) expect(codes(run(BASES.FOO_PN(), (d) => (d.affirmations = [{ code: 'FME', value, role: 'MF' }])))).toEqual([]);
  });
  it('devices for human use need DEV, DFE and LST', () => {
    expect(codes(run(BASES.DEV(), (d) => (d.intendedUseCode = '081.001')))).toEqual(['FDA_AOC_DEVICE', 'FDA_AOC_DEVICE', 'FDA_AOC_DEVICE']);
  });
  it('an affirmation tied to a role must have that role', () => {
    expect(codes(run(BASES.COS(), (d) => (d.affirmations = [{ code: 'ERR', value: 'X', role: 'PNS' }])))).toEqual(['FDA_AFFIRMATION_ROLE']);
  });
});

describe('Prior Notice (spec R-8)', () => {
  it('a filed PN needs a 12-digit confirmation', () => {
    expect(codes(run(BASES.FOO_FILED_PN(), (d) => (d.priorNotice = { kind: 'filed', confirmationNumber: '12345678901' })))).toEqual(['FDA_PN_CONFIRMATION']);
  });
  it('never applies to CCW or non-food', () => {
    expect(codes(run(BASES.CCW(), (d) => (d.priorNotice = { kind: 'filed', confirmationNumber: '123456789012' })))).toEqual(['FDA_PN_NOT_APPLICABLE']);
    expect(codes(run(BASES.COS(), (d) => (d.priorNotice = { kind: 'filed', confirmationNumber: '123456789012' })))).toEqual(['FDA_PN_NOT_APPLICABLE']);
  });
  it('needs packaging, vessel by water, carrier name without a SCAC, and arrival time', () => {
    expect(codes(run(BASES.FOO_PN(), (d) => (d.packaging = [])))).toEqual(['FDA_PACKAGING']);
    expect(codes(run(BASES.FOO_PN(), (d) => (d.priorNotice = { kind: 'inEntry', containers: ['C'] })))).toEqual(['FDA_PN_VESSEL']);
    expect(codes(run(BASES.FOO_PN(), undefined, { ...ctx, carrierCode: undefined }))).toEqual(['FDA_PN_CARRIER']);
    const noTime = run(BASES.FOO_PN(), undefined, { ...ctx, arrival: { dateMMDDCCYY: '08202026' } });
    expect(errors(noTime).map((i) => [i.code, i.path])).toEqual([['FDA_PN_ARRIVAL_TIME', 'pga[0].data.arrivalTime']]);
  });
  it.each(['11', '21', '31', '41'])('needs the container numbers by containerized mode %s (SG Table 9-28)', (modeOfTransport) => {
    const issues = run(BASES.FOO_PN(), (d) => (d.priorNotice = { kind: 'inEntry', vesselName: 'V', voyageNumber: '1', railCars: ['TTGX1'] }), { ...ctx, modeOfTransport });
    expect(errors(issues).map((i) => [i.code, i.path])).toEqual([['FDA_PN_CONTAINERS', 'pga[0].data.priorNotice.containers']]);
  });
  it('says when FDA does not ask for one (SG 9.4), without blocking', () => {
    const issues = run(BASES.FOO_PN(), (d, decl) => { decl.processing = 'DSU'; d.productCode = '54YGT07'; });
    expect(codes(issues)).toEqual([]);
    expect(warnings(issues)).toEqual(['FDA_PN_NOT_NEEDED']);
  });
  it.each([['33LGF07', true], ['40CGT07', true], ['40PGT07', true], ['40AGT01', false], ['33LGT07', false]])('lot numbers for %s: needed %s (SG Table 9-24 Note 1)', (productCode, needed) => {
    const canned = [{ code: 'FCE', value: '12345' }, { code: 'SID', value: '20260101001' }, { code: 'VOL', value: '12 OZ' }];
    const line = (lotNumbers?: string[]) => codes(run(BASES.FOO_PN(), (d) => { d.productCode = productCode; d.lotNumbers = lotNumbers; if (productCode === '33LGF07') d.affirmations!.push(...canned); }));
    expect(line()).toEqual(needed ? ['FDA_LOTS'] : []);
    expect(line(['L-1'])).toEqual([]);
    expect(line([' '])).toEqual(needed ? ['FDA_LOTS'] : []);
  });
  it('asks who made processed food by name, and offers the three for food in its natural state', () => {
    const without = (processing: string, productCode: string) => errors(run(BASES.FOO_PN(), (d, decl) => { decl.processing = processing; d.productCode = productCode; d.parties = d.parties.filter((p) => p.role !== 'MF'); d.affirmations = []; })).map((i) => [i.code, i.path]);
    expect(without('PRO', '33LGT07')).toEqual([['FDA_ROLE_MISSING', 'pga[0].data.parties.MF']]);
    expect(without('NSF', '20AGT07')).toEqual([['FDA_ROLE_ONE_OF', 'pga[0].data.parties']]);
  });
  it('takes a manufacturer for food in its natural state only when its Prior Notice was filed before (SG Table 9-14 Note 2)', () => {
    const natural = (base: () => Base) => errors(run(base(), (d, decl) => { decl.processing = 'NSF'; d.productCode = '20AGT07'; })).map((i) => [i.code, i.path]);
    expect(natural(BASES.FOO_PN)).toEqual([['FDA_ROLE_NATURAL_STATE', 'pga[0].data.parties']]);
    expect(natural(BASES.FOO_FILED_PN)).toEqual([]);
  });
  it('needs the country of production to be the country of whoever made or grew the food (SG Table 9-8)', () => {
    const issues = run(BASES.FOO_PN(), (d) => (d.countryOfProduction = 'VN'));
    expect(errors(issues).map((i) => [i.code, i.path])).toEqual([['FDA_MAKER_COUNTRY', 'pga[0].data.countryOfProduction']]);
    // The guide says so of a Prior Notice in the entry only.
    expect(codes(run(BASES.FOO_FILED_PN(), (d) => (d.countryOfProduction = 'VN')))).toEqual([]);
  });
  it('sends of the trip only what the mode of transport asks for', () => {
    const sent = (modeOfTransport: string, over: object = {}) => {
      const { decl, data } = BASES.FOO_PN();
      data.priorNotice = { kind: 'inEntry', vesselName: 'LEFT OVER', voyageNumber: '82E', railCars: ['TTGX1'], containers: ['MAEU1234567'] };
      const set = fdaAdapter.toSets(decl, { ...ctx, vesselName: 'MANIFEST SHIP', modeOfTransport, ...over })[0] as { containers?: string[]; affirmations?: { code: string; qualifier?: string }[] };
      return [set.containers, set.affirmations?.filter((a) => ['VES', 'RNO'].includes(a.code)).map((a) => a.qualifier)];
    };
    expect(sent('11')).toEqual([['MAEU1234567'], ['MANIFEST SHIP']]);
    expect(sent('10')).toEqual([undefined, ['MANIFEST SHIP']]);
    expect(sent('12')).toEqual([undefined, ['LEFT OVER']]);
    expect(sent('30')).toEqual([undefined, []]);
    expect(sent('21')).toEqual([['MAEU1234567'], ['TTGX1']]);
  });
  it('by rail needs rail car numbers', () => {
    expect(codes(run(BASES.FOO_PN(), undefined, { ...ctx, modeOfTransport: '20' }))).toEqual(['FDA_PN_RAIL_CAR']);
    expect(codes(run(BASES.FOO_PN(), undefined, { ...ctx, modeOfTransport: '20', railCars: ['TTGX1'] }))).toEqual([]);
  });
  it('warns, never blocks, on timing: 8 hours by water, 30 days at most', () => {
    const late = run(BASES.FOO_PN(), undefined, { ...ctx, now: new Date('2026-08-20T03:00:00Z') });
    expect(codes(late)).toEqual([]);
    expect(warnings(late)).toEqual(['FDA_PN_TIMING']);
    expect(warnings(run(BASES.FOO_PN(), undefined, { ...ctx, now: new Date('2026-07-01T00:00:00Z') }))).toEqual(['FDA_PN_TIMING']);
    expect(warnings(run(BASES.FOO_PN(), undefined, { ...ctx, modeOfTransport: '31', now: new Date('2026-08-20T03:00:00Z') }))).toEqual([]);
  });
});

describe('contacts', () => {
  it('needs an email on every contact it sends (SG Tables 9-19 and 10-17)', () => {
    for (const base of [BASES.FOO_PN, BASES.FOO_FILED_PN]) {
      const issues = run(base(), (d) => { d.parties.find((p) => p.role === 'FD1')!.contact = { name: 'A PERSON', phone: '2135550100' }; });
      expect(errors(issues).map((i) => i.code)).toEqual(['FDA_CONTACT']);
      expect(errors(issues)[0].path).toMatch(/contact\.email$/);
    }
  });
});

describe('line facts', () => {
  it('needs the common name and the arrival date', () => {
    expect(codes(run(BASES.COS(), (d) => delete d.commonName))).toEqual(['FDA_COMMON_NAME']);
    expect(codes(run(BASES.COS(), undefined, { ...ctx, arrival: undefined }))).toEqual(['FDA_ARRIVAL']);
  });
  it('reports malformed JSON data once', () => {
    const issues = checkFda({ agency: 'FDA', program: 'COS', data: { productCode: '53GK-05', countryOfProduction: 'GB', parties: [{ role: 'MF' }] } }, ctx, 'pga[0]');
    expect(codes(issues)).toEqual(['FDA_DATA_INVALID']);
  });
});

describe('parties, against the PG19 and PG21 tables', () => {
  it.each(['COS', 'DEV', 'RAD', 'CCW', 'FOO_FILED_PN'])('%s: every party needs its street address (SG Tables 6-10, 10-11, 11-10, 13-11)', (name) => {
    const issues = run(BASES[name](), (d) => (role(d, 'MF').party = { ...maker, address1: undefined }));
    expect(errors(issues).map((i) => [i.code, i.path])).toEqual([['FDA_PARTY_ADDRESS', 'pga[0].data.parties[0].party.address1']]);
  });
  it('Prior Notice: a registration number stands in for the address of the maker, submitter and transmitter only (SG Tables 9-13, 9-14)', () => {
    const without = (r: string) => (d: FdaLineData) => (role(d, r).party = { ...role(d, r).party, address1: undefined });
    expect(codes(run(BASES.FOO_PN(), without('MF')))).toEqual([]); // PFR is on the baseline
    expect(codes(run(BASES.FOO_PN(), without('DEQ')))).toEqual(['FDA_PARTY_ADDRESS']);
    expect(codes(run(BASES.FOO_PN(), without('PNS')))).toEqual(['FDA_PARTY_ADDRESS']);
    expect(codes(run(BASES.FOO_PN(), (d) => {
      without('PNS')(d);
      d.affirmations!.push({ code: 'SRN', value: '12345678901', role: 'PNS' });
    }))).toEqual([]);
  });
  it.each(['(713)555-8765', '(+65)9052-3529', '2135550100'])("accepts the phone number %s, FDA's own examples included (SG Table 6-15)", (phone) => {
    expect(codes(run(BASES.COS(), (d) => (role(d, 'FD1').contact = { ...full, phone })))).toEqual([]);
  });
  it('refuses a phone number longer than its 15 characters', () => {
    expect(codes(run(BASES.COS(), (d) => (role(d, 'FD1').contact = { ...full, phone: '+1 (213) 555-0100' })))).toEqual(['FDA_CONTACT']);
  });
});

describe('low-acid canned and acidified food', () => {
  it('asks for FCE, SID and VOL only in the industries FDA lists (SG 10.11 Note 2)', () => {
    expect(codes(run(BASES.FOO_FILED_PN(), (d) => (d.productCode = '33LGE07')))).toEqual(['FDA_AOC_LACF', 'FDA_AOC_LACF', 'FDA_AOC_LACF']);
    expect(codes(run(BASES.FOO_FILED_PN(), (d) => (d.productCode = '40LGE07')))).not.toContain('FDA_AOC_LACF');
  });
});

describe('voyage, flight or trip number (AoC VFT, SG Table 9-21)', () => {
  const without = (d: FdaLineData) => (d.priorNotice = { kind: 'inEntry', vesselName: 'V', containers: ['MAEU1234567'], railCars: ['TTGX1'] });
  it.each(['40', '30', '20'])('is needed by mode %s', (modeOfTransport) => {
    expect(codes(run(BASES.FOO_PN(), without, { ...ctx, modeOfTransport, now: new Date('2026-08-19T00:00:00Z') }))).toEqual(['FDA_PN_VOYAGE']);
  });
  it('is asked for by water, where not every voyage has one', () => {
    const issues = run(BASES.FOO_PN(), without);
    expect(codes(issues)).toEqual([]);
    expect(warnings(issues)).toEqual(['FDA_PN_VOYAGE']);
  });
});

describe('packaging and affirmation limits', () => {
  it('needs quantities above zero and each unit once (SG Table 6-20)', () => {
    expect(codes(run(BASES.COS(), (d) => (d.packaging = [{ quantityHundredths: 0, uom: 'CS' }])))).toEqual(['FDA_PACKAGING']);
    expect(codes(run(BASES.COS(), (d) => (d.packaging = [{ quantityHundredths: 100, uom: 'PCS' }, { quantityHundredths: 200, uom: 'PCS' }])))).toEqual(['FDA_PACKAGING']);
  });
  it('food is packed in FDA units, down to an amount (SG Tables 9-26, 9-27)', () => {
    const packed = (...packaging: FdaLineData['packaging'] & object) => errors(run(BASES.FOO_PN(), (d) => (d.packaging = packaging))).map((i) => i.path.replace('pga[0].data.', ''));
    const q = (uom: string, quantityHundredths = 100) => ({ uom, quantityHundredths });
    expect(packed(q('CS', 100000), q('BO', 2400), q('FOZ', 1200))).toEqual([]);
    expect(packed(q('CS'), q('BO'))).toEqual(['packaging[1].uom']);
    expect(packed(q('KG'), q('CS'), q('KG'))).toContain('packaging[0].uom');
    expect(packed(q('XX'), q('KG'))).toEqual(['packaging[0].uom']);
    // Half filled in: each box says what it needs, and the rest of the line is still checked.
    expect(packed(q('', 0), q('KG'))).toEqual(['packaging[0].quantityHundredths', 'packaging[0].uom']);
  });
  it('an affirmation value holds 30 characters (SG Table 6-16)', () => {
    expect(codes(run(BASES.FOO_FILED_PN(), (d) => (d.affirmations = [{ code: 'IBP', value: 'X'.repeat(31) }])))).toEqual(['FDA_AOC_QUALIFIER']);
  });
});

describe('data of the wrong shape', () => {
  it.each([
    ['identifiers', (d: any) => (d.parties[0].party = { ...maker, identifiers: 'DUNS' })],
    ['refusedBy', (d: any) => (d.refusedBy = 'CA')],
    ['a number as text', (d: any) => (d.tradeName = 7)],
    ['contact email', (d: any) => (d.parties[2].contact = { ...full, email: 5 })],
    ['Prior Notice', (d: any) => (d.priorNotice = { kind: 'inEntry', containers: 'X' })],
  ])('is refused, not a crash: %s', (_what, mutate) => {
    expect(codes(run(BASES.COS(), mutate))).toEqual(['FDA_DATA_INVALID']);
  });
});

describe('lots and container size in the records', () => {
  const sent = (processing: string) => {
    const { decl, data } = BASES.FOO_PN();
    Object.assign(data, { lotNumbers: ['L-1', 'L-2'], containerDimensions: ['0307', '0409'] });
    return fdaAdapter.toSets({ ...decl, processing }, ctx)[0];
  };
  it('names who gave the lot its number on the first one only (SG Table 9-24)', () => {
    expect(sent('PRO').lots).toEqual([{ lotQualifier: '1', lotNumber: 'L-1' }, { lotNumber: 'L-2' }]);
    expect(sent('NSF').lots).toEqual([{ lotQualifier: '3', lotNumber: 'L-1' }, { lotNumber: 'L-2' }]);
  });
  it('sends the size in inches and sixteenths (SG Table 9-29)', () => {
    expect(sent('PRO').dimensionsAndTracking).toEqual({ containerDimensions: ['0307', '0409'] });
    expect(fdaAdapter.toSets(BASES.FOO_PN().decl, ctx)[0]).toMatchObject({ lots: undefined, dimensionsAndTracking: undefined });
  });
});

describe('arrival time (PG30: mandatory on every FDA line, SG Tables 6-22, 10-29)', () => {
  const dateOnly: PgaEntryContext = { ...ctx, arrival: { dateMMDDCCYY: '08202026' } };
  it.each(['COS', 'DEV', 'RAD', 'CCW', 'FOO_FILED_PN'])('%s needs it when the entry has only the date', (name) => {
    const issues = run(BASES[name](), () => {}, dateOnly);
    expect(errors(issues).map((i) => [i.code, i.path])).toEqual([['FDA_ARRIVAL_TIME', 'pga[0].data.arrivalTime']]);
    expect(codes(run(BASES[name](), (d) => (d.arrivalTime = '1015'), dateOnly))).toEqual([]);
  });
  it.each([['2400', []], ['0000', ['FDA_ARRIVAL_TIME']], ['2460', ['FDA_ARRIVAL_TIME']], ['915', ['FDA_ARRIVAL_TIME']]])('midnight is 2400, never 0000: %s', (time, expected) => {
    expect(codes(run(BASES.COS(), (d) => (d.arrivalTime = time), dateOnly))).toEqual(expected);
  });
  it('sends it', () => {
    const { decl } = BASES.COS();
    (decl.data as FdaLineData).arrivalTime = '1015';
    expect(fdaAdapter.toSets(decl, dateOnly)[0].arrival).toMatchObject({ status: 'A', dateMMDDCCYY: '08202026', timeHHMM: '1015' });
  });
});
