import { describe, expect, it } from 'vitest';
import type { ABIDocumentDraft } from '@/api/client';
import type { FdaChoice, FdaProduct, Firm, PgaDeclaration } from '@/types/pga';
import { choiceFor, clockOf, copyTo, firmsOnEntry, fromProduct, hhmmOf, kinds, leftToDo, linesOf, newDeclaration, refOf, stillStands, toProduct, withKind } from '../lineData';

const role = (code: string, need: 'required' | 'conditional' = 'required') => ({ code, description: code, need });
const usage = (processing: string[], code: string) => ({ processing, required: false, unkAllowed: true, codes: [{ code, description: code }] });
const CHOICES: FdaChoice[] = [
  { id: 'COS', program: 'COS', processing: [], intendedUse: [usage([], '980.000')], roles: [role('MF'), role('FD1')], affirmations: [{ code: 'ERR', description: 'Entry Review Requested', takesValue: false }] },
  { id: 'FOO_PN', program: 'FOO', processing: [{ code: 'PRO', description: 'x' }, { code: 'CCW', description: 'x' }], intendedUse: [], roles: [role('PNS')], affirmations: [] },
  { id: 'FOO_NON_PN', program: 'FOO', processing: [{ code: 'PRO', description: 'x' }, { code: 'CCW', description: 'x' }], intendedUse: [usage(['PRO'], '260.000'), usage(['CCW'], '980.000')], roles: [role('MF'), role('FD1'), role('FSV', 'conditional')], affirmations: [{ code: 'FSX', description: 'x', takesValue: false }] },
];
const FIRM: Firm = {
  id: 'f1', version: 3, name: 'Importer LLC', address1: '100 Market St', address2: null, aptSuite: null, city: 'Los Angeles', stateProvince: 'CA', zip: '90001', country: 'US',
  identifiers: [{ type: 'DUNS', value: '123456789' }], contact: { name: 'A Person', phone: '2135550100', email: null },
};
const food = (over: object = {}): PgaDeclaration => ({ agency: 'FDA', program: 'FOO', processing: 'PRO', data: { productCode: '37KGT05', countryOfProduction: 'KR', parties: [], ...over } });
const draft = (items: object[], over: object = {}) => ({ manifest: [{ invoices: [{ items: items.slice(0, 1) }, { items: items.slice(1) }] }], ...over }) as unknown as ABIDocumentDraft;

it('numbers the lines through every invoice, as CBP does', () => {
  expect(linesOf(draft([{ sku: 'a' }, { sku: 'b' }, { sku: 'c' }])).map((l) => [l.line, l.invoice, l.item.sku])).toEqual([[0, 0, 'a'], [1, 1, 'b'], [2, 1, 'c']]);
});

it('offers food once, though it has two chapters', () => {
  expect(kinds(CHOICES).map((k) => k.value)).toEqual(['COS', 'FOO/PRO', 'FOO/CCW']);
  expect(choiceFor(CHOICES, food())?.id).toBe('FOO_NON_PN');
  expect(choiceFor(CHOICES, food({ priorNotice: { kind: 'inEntry' } }))?.id).toBe('FOO_PN');
});

describe('a firm on a line', () => {
  it('carries what is filled in, and where it came from', () => {
    expect(refOf('MF', FIRM, food())).toEqual({ role: 'MF', partyId: 'f1', party: { name: 'Importer LLC', address1: '100 Market St', city: 'Los Angeles', stateProvince: 'CA', zip: '90001', country: 'US', identifiers: FIRM.identifiers } });
  });
  it('carries its contact only in the roles FDA takes one for', () => {
    const contact = (r: string, d: PgaDeclaration, firm = FIRM) => refOf(r, firm, d).contact;
    const cosmetic = { agency: 'FDA', program: 'COS' };
    expect(contact('FD1', cosmetic)).toEqual({ name: 'A Person', phone: '2135550100' });
    expect(contact('MF', cosmetic)).toBeUndefined();
    const emailOnly = { ...FIRM, contact: { name: null, phone: null, email: 'a@example.test' } };
    expect(contact('FSV', food(), emailOnly)).toEqual({ email: 'a@example.test' });
    expect(contact('FD1', food(), emailOnly)).toBeUndefined();
    expect(contact('FD1', { ...food(), processing: 'CCW' }, emailOnly)).toEqual({ email: 'a@example.test' });
  });
});

it('drops what FDA does not take when the kind of product changes, and keeps the rest', () => {
  const was = food({ commonName: 'Snack', intendedUseCode: '260.000', priorNotice: { kind: 'filed', confirmationNumber: '1' }, parties: [refOf('MF', FIRM, food()), refOf('FSV', FIRM, food())], affirmations: [{ code: 'FSX' }] });
  expect(withKind(was, 'COS', CHOICES)).toEqual({ agency: 'FDA', program: 'COS', data: { productCode: '37KGT05', countryOfProduction: 'KR', commonName: 'Snack', parties: [refOf('MF', FIRM, food())], affirmations: [] } });
  expect(withKind(was, 'FOO/PRO', CHOICES)).toEqual(was);
  expect(withKind(food({ intendedUseCode: 'UNK' }), 'COS', CHOICES).data?.intendedUseCode).toBe('UNK');
});

it('starts from the line, with the arrival time another line has', () => {
  const d = draft([{ pga: [food({ arrivalTime: '0900' })] }, {}]);
  expect(newDeclaration(d, { origin: { country: 'KR' } })).toEqual({ agency: 'FDA', data: { productCode: '', countryOfProduction: 'KR', arrivalTime: '0900', parties: [] } });
});

it('fills from a saved product, without a firm removed since, and saves back what it can', () => {
  const saved = {
    id: 'p', version: 1, description: 'Seaweed', sku: 'S', htsNumber: '2008996100', program: 'FOO', processing: 'PRO', productCode: '37KGT05', intendedUseCode: null, tradeName: null, commonName: 'Snack', countryOfProduction: null, affirmations: [],
    parties: [{ role: 'MF', partyId: 'f1', removed: false, party: FIRM }, { role: 'FD1', partyId: 'f2', removed: true, party: { ...FIRM, id: 'f2' } }],
  } as FdaProduct;
  const got = fromProduct(saved, food({ countryOfProduction: 'JP', arrivalTime: '0900', priorNotice: { kind: 'filed', confirmationNumber: '1' } }));
  expect(got).toMatchObject({ program: 'FOO', processing: 'PRO', data: { countryOfProduction: 'JP', arrivalTime: '0900', commonName: 'Snack', priorNotice: { confirmationNumber: '1' } } });
  expect(got.data?.parties.map((p) => p.role)).toEqual(['MF']);
  expect(toProduct({ ...got, data: { ...got.data!, intendedUseCode: 'UNK' } }, { description: 'Seaweed', sku: 'S', htsNumber: '2008996100' })).toMatchObject({ description: 'Seaweed', intendedUseCode: null, parties: [{ role: 'MF', partyId: 'f1' }] });
});

it('copies to another line, whose goods keep their own country and other agencies their data', () => {
  const nht = { agency: 'NHT', disclaimer: 'A' };
  const from = { origin: { country: 'KR' }, pga: [food()] };
  const copied = copyTo(from, { origin: { country: 'VN' }, pga: [nht, { agency: 'FDA', disclaimer: 'A' }] });
  expect(copied).toEqual([nht, food({ countryOfProduction: 'VN' })]);
  expect(copied[1].data).not.toBe(from.pga[0].data);
  expect(copyTo({ ...from, origin: { country: 'CN' } }, { origin: { country: 'VN' } })[0].data?.countryOfProduction).toBe('KR');
});

it('finds the firms the entry names, each once, with the fullest address', () => {
  const d = draft([], { ior: { name: 'Importer LLC' }, entryConsignee: { name: 'IMPORTER LLC', address: '100 Market St', city: 'Los Angeles', country: 'US' } });
  expect(firmsOnEntry(d, { parties: [{ type: 'manufacturer', name: 'Maker' }, { type: 'seller', name: 'Maker' }, { type: 'buyer', name: '' }] }).map((f) => [f.as, f.firm.name])).toEqual([['consignee', 'IMPORTER LLC'], ['manufacturer on this line', 'Maker']]);
});

it('writes midnight as 2400', () => {
  expect([hhmmOf('00:00'), hhmmOf('09:05'), hhmmOf('')]).toEqual(['2400', '0905', undefined]);
  expect([clockOf('2400'), clockOf('0905'), clockOf(undefined)]).toEqual(['00:00', '09:05', '']);
});

it('counts a firm with two gaps once', () => {
  const issue = (field: string, severity: 'error' | 'warning' = 'error') => ({ line: 0, declaration: 0, field, severity, code: '', message: '' });
  expect(leftToDo([issue('data.parties[0].party.city'), issue('data.parties[0].party.zip'), issue('data.parties.DP'), issue('data.x', 'warning')])).toBe(2);
});

it('drops what a check said once the thing it was about changed', () => {
  const then = food({ parties: [refOf('MF', FIRM, food())] });
  const now = (over: object) => ({ ...then, data: { ...then.data!, ...over } });
  expect(stillStands('data.commonName', then, now({ productCode: '1' }))).toBe(true);
  expect(stillStands('data.commonName', then, now({ commonName: 'x' }))).toBe(false);
  expect(stillStands('data.parties.DP', then, now({}))).toBe(true);
  expect(stillStands('data.parties.DP', then, now({ parties: [...then.data!.parties, refOf('DP', FIRM, food())] }))).toBe(false);
  expect(stillStands('data.parties[0].party.city', then, now({ parties: [...then.data!.parties, refOf('DP', FIRM, food())] }))).toBe(true);
  expect(stillStands('data.parties[0].party.city', then, now({ parties: [] }))).toBe(false);
  expect(stillStands('program', then, { ...then, program: 'COS' })).toBe(false);
  expect(stillStands('data.commonName', then, undefined)).toBe(false);
});

it('leaves the Prior Notice out of a copy: it was filed for the other goods', () => {
  const from = food({ priorNotice: { kind: 'filed', confirmationNumber: '123456789012' } });
  expect(copyTo({ pga: [from] }, {})[0].data).not.toHaveProperty('priorNotice');
  expect(from.data?.priorNotice).toBeTruthy();
});
