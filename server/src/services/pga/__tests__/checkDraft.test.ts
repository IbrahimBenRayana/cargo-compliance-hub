/** What the wizard's FDA panel offers, and what it is told about a draft (docs/specs/fda-pga.md, task 7). */
import { describe, expect, it } from 'vitest';
import type { AbiDocumentBody } from '../../abi/types.js';
import { FDA_CHOICES } from '../fda/choices.js';
import { checkDraftPga } from '../index.js';
import type { PgaDeclaration } from '../types.js';

const maker = { name: 'Maker Ltd', address1: '1 Mill Rd', city: 'Leeds', country: 'GB' };
const importer = { name: 'Importer LLC', address1: '100 Market St', city: 'Los Angeles', stateProvince: 'CA', zip: '90001', country: 'US' };
const lipstick = (over: object = {}): PgaDeclaration => ({
  agency: 'FDA', program: 'COS',
  data: {
    productCode: '53A--01', intendedUseCode: '980.000', commonName: 'Lipstick', countryOfProduction: 'GB', arrivalTime: '0900',
    parties: [{ role: 'MF', party: maker }, { role: 'DEQ', party: maker }, { role: 'FD1', party: importer, contact: { name: 'A Person', phone: '2135550100', email: 'a@example.test' } }, { role: 'DP', party: importer }],
    ...over,
  },
});
const blank: PgaDeclaration = { agency: 'FDA', program: 'COS', data: { productCode: '', countryOfProduction: '', parties: [] } };
const entry = (lines: (PgaDeclaration[] | undefined)[], over: object = {}) =>
  ({ entryType: '01', modeOfTransport: '11', dates: { arrivalDate: '20270120' }, manifest: [{ invoices: lines.map((pga) => ({ items: [{ pga }] })) }], ...over }) as unknown as AbiDocumentBody;
const fields = (body: AbiDocumentBody) => checkDraftPga(body).map((i) => `${i.line}/${i.declaration} ${i.field}`);

describe('checkDraftPga', () => {
  it('names every field still blank, each where it is', () => {
    expect(fields(entry([undefined, [blank]]))).toEqual(expect.arrayContaining([
      '1/0 data.productCode', '1/0 data.intendedUseCode', '1/0 data.commonName', '1/0 data.countryOfProduction', '1/0 data.arrivalTime',
      '1/0 data.parties.MF', '1/0 data.parties.DEQ', '1/0 data.parties.FD1', '1/0 data.parties.DP',
    ]));
  });

  it('has nothing to say about a finished line, whatever the others look like', () => {
    expect(checkDraftPga(entry([[lipstick()]]))).toEqual([]);
    expect(checkDraftPga(entry([[lipstick()], [blank]])).every((i) => i.line === 1)).toBe(true);
    expect(checkDraftPga(entry([[{ agency: 'FDA', disclaimer: 'A' }]]))).toEqual([]);
  });

  it('says what is missing on the entry once, not once a line', () => {
    expect(fields(entry([[lipstick()], [lipstick()]], { dates: undefined }))).toEqual(['null/null entry.dates.arrivalDate']);
    // What the entry lacks does not hide what is wrong with a line.
    expect(fields(entry([[lipstick({ commonName: '口红' })]], { dates: undefined }))).toEqual(['null/null entry.dates.arrivalDate', '0/0 data.commonName']);
  });

  it('is quick with a long run of spaces', () => {
    const from = performance.now();
    checkDraftPga(entry([[lipstick({ affirmations: [{ code: `Z${' '.repeat(100_000)}Z` }] })]]));
    expect(performance.now() - from).toBeLessThan(1000);
  });

  it('finds what only the records refuse: a text too long, and letters CBP does not read', () => {
    expect(checkDraftPga(entry([[lipstick({ commonName: 'x'.repeat(58) })]]))).toMatchObject([{ line: 0, declaration: 0, field: 'data.commonName', message: expect.stringMatching(/too long/) }]);
    expect(checkDraftPga(entry([[lipstick({ commonName: '口红' })]]))).toMatchObject([{ field: 'data.commonName', code: 'PGA_TEXT' }]);
  });

  it('leaves the table references out of what it says', () => {
    const said = checkDraftPga(entry([[blank], [{ ...blank, program: 'FOO', processing: 'PRO', data: { productCode: '37KGT05', countryOfProduction: 'KR', parties: [{ role: 'MF', party: { name: 'X', country: 'CA' } }] } }], [lipstick({ intendedUseCode: '1' })]])).map((i) => i.message);
    expect(said.length).toBeGreaterThan(15);
    expect(said.filter((m) => /\bSG\b|PG\d\d|CFR|\bAoC\b|\(\)| \./.test(m))).toEqual([]);
  });

  it('reads a draft with nothing in it', () => {
    expect(checkDraftPga({} as AbiDocumentBody)).toEqual([]);
    expect(checkDraftPga({ manifest: [null, { invoices: [null, { items: [null] }] }] } as unknown as AbiDocumentBody)).toEqual([]);
  });
});

describe('FDA_CHOICES', () => {
  it('offers each program its own codes and roles', () => {
    const cos = FDA_CHOICES.find((c) => c.id === 'COS')!;
    expect(cos.processing).toEqual([]);
    expect(cos.roles.filter((r) => r.need === 'required').map((r) => r.code)).toEqual(['MF', 'DEQ', 'FD1', 'DP']);
    expect(cos.affirmations).toContainEqual({ code: 'ERR', description: 'Entry Review Requested', takesValue: false });
    expect(FDA_CHOICES.find((c) => c.id === 'FOO_PN')!.roles.filter((r) => r.need === 'oneOf').map((r) => r.code)).toEqual(expect.arrayContaining(['MF', 'FDC', 'DFI']));
  });
});
