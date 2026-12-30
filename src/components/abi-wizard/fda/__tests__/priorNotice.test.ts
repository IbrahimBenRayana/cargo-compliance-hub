/** Prior Notice, packaging and the firms' own numbers, as the FDA form keeps them (docs/specs/fda-pga.md, task 8). */
import { describe, expect, it } from 'vitest';
import type { ABIDocumentDraft } from '@/api/client';
import type { FdaChoice, FdaProduct, Firm, PgaDeclaration } from '@/types/pga';
import { copyTo, fromProduct, linesOf, seat, stillStands, toProduct, unseat, withFirm, withKind } from '../lineData';
import { leftBehind, listOf, onEveryNotice, tripOf, unitsOn, withMode, withNotice } from '../priorNotice';

const role = (code: string, need: 'required' | 'oneOf' | 'conditional' = 'required') => ({ code, description: code, need });
const processing = [{ code: 'NSF', description: 'x' }, { code: 'PRO', description: 'x' }];
const FSX = { code: 'FSX', description: 'x', takesValue: false };
const CHOICES: FdaChoice[] = [
  { id: 'COS', program: 'COS', processing: [], intendedUse: [], roles: [role('MF')], affirmations: [] },
  {
    id: 'FOO_PN', program: 'FOO', processing, intendedUse: [], roles: [role('PNS'), role('UC'), role('DEQ'), role('MF', 'oneOf'), { ...role('DFI', 'oneOf'), processing: ['NSF'] }, role('FSV', 'conditional')],
    affirmations: [
      { code: 'FME', description: 'x', takesValue: true, role: 'MF', values: [{ code: 'C', description: 'Restaurant' }] },
      { code: 'PFR', description: 'x', takesValue: true, role: 'MF' }, { code: 'GFR', description: 'x', takesValue: true, role: 'DFI' }, { code: 'SFR', description: 'x', takesValue: true, role: 'DEQ' }, FSX,
    ],
  },
  { id: 'FOO_NON_PN', program: 'FOO', processing, intendedUse: [], roles: [role('MF'), role('DEQ'), role('DP'), role('FSV', 'conditional')], affirmations: [FSX] },
];
const PN = CHOICES[1];
const firm = (id: string, registration?: string): Firm => ({
  id, version: 1, name: id, address1: null, address2: null, aptSuite: null, city: 'Leeds', stateProvince: null, zip: null, country: 'GB',
  identifiers: registration ? [{ type: 'FFR', value: registration }] : [], contact: { name: null, phone: null, email: null },
});
const party = (code: string, id = 'f1') => ({ role: code, partyId: id, party: { name: id, city: 'Leeds', country: 'GB' } });
const food = (over: object = {}): PgaDeclaration => ({ agency: 'FDA', program: 'FOO', processing: 'PRO', data: { productCode: '33LGT07', countryOfProduction: 'GB', parties: [], ...over } });
const inEntry = (over: object = {}) => food({ priorNotice: { kind: 'inEntry', voyageNumber: '82E', containers: ['MAEU1234567'] }, countryOfShipment: 'GB', ...over });
const draft = (items: object[]) => ({ manifest: [{ invoices: [{ countryOfExport: 'BE', items }] }] }) as unknown as ABIDocumentDraft;

describe('how the Prior Notice is filed', () => {
  it('goes with the entry unless the filer says otherwise, with what another line said of the trip', () => {
    const trip = tripOf(draft([{ pga: [inEntry()] }, {}]), 1);
    expect(trip).toEqual({ facts: { voyageNumber: '82E', containers: ['MAEU1234567'] }, countryOfShipment: 'GB' });
    expect(withKind({ agency: 'FDA', data: { productCode: '', countryOfProduction: 'GB', parties: [] } }, 'FOO/PRO', CHOICES, trip).data).toMatchObject({ priorNotice: { kind: 'inEntry', voyageNumber: '82E' }, countryOfShipment: 'GB' });
    // The first one: shipped from where its invoice says it was exported.
    expect(tripOf(draft([{}]), 0)).toEqual({ facts: {}, countryOfShipment: 'BE' });
    // One already answered stays as it is.
    expect(withKind(food({ priorNotice: { kind: 'filed', confirmationNumber: '1' } }), 'FOO/NSF', CHOICES, trip).data?.priorNotice).toEqual({ kind: 'filed', confirmationNumber: '1' });
    expect(withKind(inEntry(), 'COS', CHOICES, trip).data).not.toHaveProperty('priorNotice');
    expect(withKind(inEntry(), 'COS', CHOICES, trip).data).not.toHaveProperty('countryOfShipment');
  });

  it('keeps the firms both ways take, and the one goods are delivered to under its other name', () => {
    const was = food({ parties: [party('MF'), party('DP', 'f2')], priorNotice: { kind: 'filed', confirmationNumber: '1' } });
    const now = withNotice(was, 'inEntry', CHOICES, { facts: { voyageNumber: '9' }, countryOfShipment: 'GB' });
    expect(now.data!.priorNotice).toEqual({ kind: 'inEntry', voyageNumber: '9' });
    expect(now.data!.parties.map((p) => [p.role, p.partyId])).toEqual([['MF', 'f1'], ['UC', 'f2']]);
    const back = withNotice({ ...now, data: { ...now.data!, affirmations: [{ code: 'PFR', value: '12345678901', role: 'MF' }] } }, 'filed', CHOICES, { facts: {} });
    expect(back.data!.parties.map((p) => p.role)).toEqual(['MF', 'DP']);
    expect(back.data!.affirmations).toEqual([]);
    expect(back.data!.priorNotice).toEqual({ kind: 'filed', confirmationNumber: '' });
    expect(back.data).not.toHaveProperty('countryOfShipment');
    expect(withNotice(now, 'none', CHOICES, { facts: {} }).data).not.toHaveProperty('priorNotice');
  });

  it('puts back what a wrong click took, but not a number of another maker', () => {
    const was = inEntry({ parties: [party('PNS'), party('MF'), party('UC', 'f2')], affirmations: [{ code: 'PFR', value: '12345678901', role: 'MF' }] });
    const trip = { facts: { voyageNumber: '82E' }, countryOfShipment: 'GB' };
    const filed = withNotice(was, 'filed', CHOICES, trip);
    const left = leftBehind(was, filed);
    const back = withNotice(filed, 'inEntry', CHOICES, { facts: { voyageNumber: '83E' }, countryOfShipment: 'BE' }, left).data!;
    // Another line may say more of the trip by now; the rest is as it was.
    expect(back.priorNotice).toEqual({ kind: 'inEntry', voyageNumber: '83E', containers: ['MAEU1234567'] });
    expect(back.countryOfShipment).toBe('GB');
    expect(back.parties.map((p) => p.role).sort()).toEqual(['MF', 'PNS', 'UC']);
    expect(back.affirmations).toEqual([{ code: 'PFR', value: '12345678901', role: 'MF' }]);
    const other = { ...filed, data: { ...filed.data!, parties: [party('MF', 'f9'), party('DP', 'f3')] } };
    const changed = withNotice(other, 'inEntry', CHOICES, trip, left).data!;
    expect(changed.affirmations).toEqual([]);
    expect(changed.parties.find((p) => p.role === 'UC')?.partyId).toBe('f3');
  });

  it('says one thing of the trip on every line that carries a Prior Notice', () => {
    const other = food({ priorNotice: { kind: 'filed', confirmationNumber: '1' } });
    const items = [{ pga: [inEntry()] }, { pga: [other, inEntry()] }, {}].map((it) => onEveryNotice(it, { voyageNumber: undefined, containers: ['X'] }));
    expect(items[0].pga![0].data!.priorNotice).toEqual({ kind: 'inEntry', containers: ['X'] });
    expect(items[1].pga![0]).toBe(other);
    expect(items[1].pga![1].data!.priorNotice).toEqual({ kind: 'inEntry', containers: ['X'] });
    expect(items[2]).toEqual({});
  });
});

it('drops what was said of the trip with another mode of transport, but for the containers', () => {
  const was = { ...draft([{ pga: [inEntry()] }, { pga: [food({ priorNotice: { kind: 'filed', confirmationNumber: '1' } })] }, {}]), modeOfTransport: '11' };
  const notices = (mode: string) => linesOf({ ...was, ...withMode(was, mode) }).map((l) => l.item.pga?.[0].data?.priorNotice);
  expect(notices('40')).toEqual([{ kind: 'inEntry', containers: ['MAEU1234567'] }, { kind: 'filed', confirmationNumber: '1' }, undefined]);
  expect(notices('10')[0]).toMatchObject({ voyageNumber: '82E' });
  expect(withMode(draft([{}]), '40')).toEqual({ modeOfTransport: '40' });
});

describe('the registration of who made the food', () => {
  const saved = firm('f1', '12345678901');
  const made = (over: object) => inEntry({ parties: [{ ...party('MF'), party: { name: 'f1', city: 'Leeds', country: 'GB', identifiers: saved.identifiers } }], ...over });
  it('comes with rules that ask for it, when the firm was chosen before', () => {
    const filed = made({ priorNotice: { kind: 'filed', confirmationNumber: '1' } });
    expect(withNotice(filed, 'inEntry', CHOICES, { facts: {} }).data!.affirmations).toEqual([{ code: 'PFR', value: '12345678901', role: 'MF' }]);
  });
  it('stays as typed when something else of the firm is corrected', () => {
    const typed = made({ affirmations: [{ code: 'FME', value: 'C', role: 'MF' }] });
    expect(seat(typed, 'MF', { ...saved, city: 'York' }, PN).data!.affirmations).toEqual([{ code: 'FME', value: 'C', role: 'MF' }]);
    expect(seat(typed, 'MF', firm('f1', '99999999999'), PN).data!.affirmations).toEqual([{ code: 'PFR', value: '99999999999', role: 'MF' }]);
  });
});

it('keeps a grower for food in its natural state only', () => {
  const grown = inEntry({ parties: [party('DFI')] });
  expect(withKind(grown, 'FOO/NSF', CHOICES).data!.parties).toHaveLength(1);
  expect(withKind(grown, 'FOO/PRO', CHOICES).data!.parties).toEqual([]);
});

describe('the registration of whoever made the food', () => {
  it('comes with the firm, and goes with it', () => {
    const one = seat(inEntry({ affirmations: [{ code: 'FSX' }] }), 'MF', firm('f1', '12345678901'), PN);
    expect(one.data!.affirmations).toEqual([{ code: 'FSX' }, { code: 'PFR', value: '12345678901', role: 'MF' }]);
    const other = seat(one, 'MF', firm('f2'), PN);
    expect(other.data!.affirmations).toEqual([{ code: 'FSX' }]);
    expect(other.data!.parties.map((p) => p.partyId)).toEqual(['f2']);
    expect(unseat(one, 'MF').data).toMatchObject({ parties: [], affirmations: [{ code: 'FSX' }] });
    expect(seat(inEntry(), 'DFI', firm('f1', '12345678901'), PN).data!.affirmations).toEqual([{ code: 'GFR', value: '12345678901', role: 'DFI' }]);
  });
  it('is not volunteered for the others, nor where FDA does not take it', () => {
    expect(seat(inEntry(), 'DEQ', firm('f1', '12345678901'), PN).data!.affirmations ?? []).toEqual([]);
    expect(seat(food(), 'MF', firm('f1', '12345678901'), CHOICES[2]).data!.affirmations ?? []).toEqual([]);
  });
  it('replaces the reason for having none once the firm has one, and otherwise leaves what was typed', () => {
    const line = { pga: [inEntry({ parties: [party('MF'), party('DEQ')], affirmations: [{ code: 'FME', value: 'C', role: 'MF' }] })] };
    expect(withFirm(line, firm('f1'), CHOICES).pga![0].data!.affirmations).toEqual([{ code: 'FME', value: 'C', role: 'MF' }]);
    expect(withFirm(line, firm('f1', '12345678901'), CHOICES).pga![0].data!.affirmations).toEqual([{ code: 'PFR', value: '12345678901', role: 'MF' }]);
  });
});

describe('packaging', () => {
  it('takes the amount of the line when FDA knows its unit', () => {
    const units = { containers: [], base: [{ code: 'KG', description: 'Kilograms' }] };
    expect(unitsOn('1,500.5 KG', units)).toEqual({ quantityHundredths: 150050, uom: 'KG' });
    expect(unitsOn('500 X', units)).toBeUndefined();
    expect(unitsOn('500', units)).toBeUndefined();
    expect(unitsOn('0 KG', units)).toBeUndefined();
    expect(unitsOn(undefined, units)).toBeUndefined();
  });
  it('reads a list as it is typed', () => {
    expect(listOf(' maeu 123456-7, ,TCLU7654321\n', (v) => v.replace(/[^a-z0-9]/gi, '').toUpperCase())).toEqual(['MAEU1234567', 'TCLU7654321']);
    expect(listOf('Lot 1, Lot 1')).toEqual(['Lot 1']);
    expect(listOf(' , ')).toBeUndefined();
  });
});

it('copies a Prior Notice that goes with the entry, but not what is of one line only', () => {
  const [copied] = copyTo({ pga: [inEntry({ packaging: [{ quantityHundredths: 1, uom: 'KG' }], lotNumbers: ['1'] })] }, {});
  expect(copied.data).toEqual(inEntry().data);
});

it('fills a saved product in as its Prior Notice was filed', () => {
  const saved = (roles: string[]) => ({
    id: 'p', version: 1, description: 'Sweets', sku: null, htsNumber: null, program: 'FOO', processing: 'PRO', productCode: '33LGT07', intendedUseCode: null, tradeName: null, commonName: 'Sweets', countryOfProduction: 'GB', affirmations: [],
    parties: roles.map((code) => ({ role: code, partyId: 'f1', removed: false, party: firm('f1') })),
  }) as FdaProduct;
  const trip = { facts: { voyageNumber: '9' }, countryOfShipment: 'GB' };
  const empty: PgaDeclaration = { agency: 'FDA', data: { productCode: '', countryOfProduction: '', parties: [] } };
  expect(fromProduct(saved(['MF', 'UC']), empty, trip).data).toMatchObject({ priorNotice: { kind: 'inEntry', voyageNumber: '9' }, countryOfShipment: 'GB' });
  expect(fromProduct(saved(['MF', 'DP']), empty, trip).data!.priorNotice).toBeUndefined();
});

it('saves a product without a number of a firm that is not saved', () => {
  const d = inEntry({ parties: [party('MF'), { ...party('DFI'), partyId: undefined }], affirmations: [{ code: 'PFR', value: '1', role: 'MF' }, { code: 'GFR', value: '2', role: 'DFI' }, { code: 'FSX' }] });
  expect(toProduct(d, {}).affirmations.map((a) => a.code)).toEqual(['PFR', 'FSX']);
});

it('keeps what was said of one trip fact while another is typed', () => {
  const now = inEntry({ priorNotice: { kind: 'inEntry', voyageNumber: '83E' } });
  const then = inEntry({ priorNotice: { kind: 'inEntry', voyageNumber: '8' } });
  expect(stillStands('data.priorNotice.containers', then, now)).toBe(true);
  expect(stillStands('data.priorNotice.voyageNumber', then, now)).toBe(false);
  expect(stillStands('data.parties.DP', food(), now)).toBe(false);
  expect(stillStands('data.packaging[0].uom', inEntry({ packaging: [{ quantityHundredths: 1, uom: 'KG' }] }), inEntry({ packaging: [{ quantityHundredths: 1, uom: 'KG' }, { quantityHundredths: 0, uom: '' }] }))).toBe(true);
});
