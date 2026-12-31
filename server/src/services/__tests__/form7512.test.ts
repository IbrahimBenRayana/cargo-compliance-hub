/** CBP Form 7512 with the data of an in-bond (docs/specs/native-inbond.md, P2-2). */
import { describe, expect, it } from 'vitest';
import type { InbondAddInput } from '../../abi-engine/index.js';
import { authorizationOf, goodsRows, renderForm7512, type Form7512Args } from '../form7512.js';

const SHORT = {
  entryType: '62', inBondNumber: '123456782', carrierCode: 'ABCD', usPortOfDestination: '2704', portOfForeignDestination: '57035',
  valueDollars: 25000, bondedCarrierId: '12-3456789', btaIndicator: 'N',
  bills: [{ issuerCode: 'ABCD', billNumber: 'BILL00000001', previousInBondNumber: 'V12345678901', inBondQuantity: 40 }],
} as unknown as Omit<InbondAddInput, 'kind'>;

const party = (name: string) => ({ name, addressLine1: '1 MAIN ST' });
const LONG = {
  ...SHORT, entryType: '61', portOfForeignDestination: undefined,
  conveyance: { importingCarrierCode: 'ABCD', importMotCode: '30', countryCode: 'CA', conveyanceName: 'TRUCK 7', voyageFlightTripNumber: '123', portOfArrival: '0901', estimatedDateOfArrival: '010527' },
  bills: [{
    issuerCode: 'ABCD', billNumber: 'BILL00000002', references: [{ qualifier: 'CR', value: 'SHIP-9' }],
    details: {
      foreignPortOfLading: '57035', manifestQuantity: 100, manifestUnits: 'CTN', weight: 1000, weightUnit: 'KG',
      foreignShipper: party('SHIPPER LTD'), consignee: party('CONSIGNEE INC'),
      containers: [{
        containerNumber: 'ZZZU1234567', sealNumber1: 'SEAL1',
        cargo: [{
          commodities: [{ htsNumber: '8507600020', valueDollars: 25000, weight: 900, weightUnit: 'KG' }],
          descriptions: [{ pieceCount: 100, description: 'LITHIUM ION BATTERY PACKS', manifestUnitCode: 'CTN' }, { description: 'FOR POWER TOOLS' }],
          marksAndNumbers: ['LOT 7'],
        }],
        hazmat: [{ code: 'UN3480', hazmatClass: '9' }],
      }],
    },
  }],
} as unknown as Omit<InbondAddInput, 'kind'>;

const args = (payload: Form7512Args['payload'], over: Partial<Form7512Args> = {}): Form7512Args =>
  ({ payload, authorization: 'AUTHORIZED', authorizedAt: new Date('2027-01-05T02:00:00Z'), filer: 'SAMPLE BROKER LLC', client: null, compress: false, ...over });

/** Every text the PDF shows, joined. pdfkit writes it in hex pieces with kerning between them. */
async function text(a: Form7512Args) {
  const pdf = (await renderForm7512(a)).toString('latin1');
  const shown = [...pdf.matchAll(/\[(.*?)\] TJ/g)].map(([, line]) => [...line.matchAll(/<([0-9a-f]*)>/g)].map(([, hex]) => Buffer.from(hex, 'hex').toString('latin1')).join(''));
  return { shown, all: shown.join('\n'), pages: (pdf.match(/\/Type \/Page\n/g) ?? []).length };
}

describe('what the form says about the authorization', () => {
  const onFile = { status: 'AUTHORIZED', cbpState: 'ON_FILE', pendingAction: null, environment: 'PROD' };
  it.each([
    ['CBP holds it', onFile, 'AUTHORIZED'],
    ['it arrived', { ...onFile, status: 'ARRIVED' }, 'AUTHORIZED'],
    ['an event waits for CBP', { ...onFile, pendingAction: 'EVENT' }, 'AUTHORIZED'],
    ['a cancellation waits for CBP', { ...onFile, pendingAction: 'DELETE' }, 'NONE'],
    ['CBP\'s test system holds it', { ...onFile, environment: 'CERT' }, 'TEST'],
    ['nobody knows which system holds it', { ...onFile, environment: null }, 'TEST'],
    ['it is a draft', { ...onFile, status: 'DRAFT', cbpState: 'NOT_ON_FILE' }, 'NONE'],
    ['it was sent, not answered', { ...onFile, status: 'TRANSMITTED', cbpState: 'NOT_ON_FILE', pendingAction: 'ADD' }, 'NONE'],
    ['it was rejected', { ...onFile, status: 'REJECTED', cbpState: 'NOT_ON_FILE' }, 'NONE'],
  ])('when %s', (_when, state, says) => { expect(authorizationOf(state)).toBe(says); });

  it.each([
    ['AUTHORIZED', 'QP IN-BOND AUTHORIZED'], ['TEST', 'TEST ONLY, NOT AUTHORIZED'], ['NONE', 'NOT AUTHORIZED BY CBP'],
  ] as const)('%s prints "%s" and nothing else', async (authorization, words) => {
    const { shown } = await text(args(SHORT, { authorization }));
    expect(shown.filter((t) => /AUTHORIZED/.test(t) && t !== words)).toEqual([]);
    expect(shown).toContain(words);
  });

  it('gives no date of authorization without one', async () => {
    expect((await text(args(SHORT))).shown).toContain('01/04/2027'); // Eastern
    expect((await text(args(SHORT, { authorization: 'NONE' }))).shown).not.toContain('01/04/2027');
  });
});

describe('the boxes', () => {
  it('of a move from a bill CBP already has', async () => {
    const { shown, pages } = await text(args(SHORT, { client: { name: 'SAMPLE IMPORTER INC', irsNumber: '98-7654321' } }));
    expect(shown).toEqual(expect.arrayContaining([
      '123456782', '62 T&E', 'ABCD 12-3456789', '2704 Los Angeles, California', 'ABCDBILL00000001', '25,000', 'SAMPLE IMPORTER INC', '98-7654321', 'SAMPLE BROKER LLC',
    ]));
    expect(shown.some((t) => t.startsWith('57035 '))).toBe(true);
    expect(pages).toBe(2); // front and back
  });

  it('of a move that names its goods', async () => {
    const { shown } = await text(args(LONG));
    expect(shown).toEqual(expect.arrayContaining(['61 IT', '0901', 'CONSIGNEE INC', 'TRUCK 7 123', 'CA', '01/05/27 est.', '2,205']));
  });

  it('leave the first U.S. port of unlading empty for a zone withdrawal, and name the zone', async () => {
    const { all } = await text(args({ ...LONG, ftzWithdrawal: true, conveyance: { ...LONG.conveyance!, ftzFirmsCode: 'Z999' } }));
    expect(all.split('0901').length - 1).toBe(2); // port code and port of
    expect(all).toContain('FIRMS Z999');
  });

  it.each(['078-05-1120', '078051120'])('never show a Social Security number: %s', async (bondedCarrierId) => {
    const { all } = await text(args({ ...SHORT, bondedCarrierId }));
    expect(all.replace(/-/g, '')).not.toContain('078051120');
  });

  it('show names the font cannot write in plain letters, never in wrong ones', async () => {
    const { shown } = await text(args(SHORT, { filer: 'ŁÓDŹ Trading Sp', client: { name: '上海 Çelik İhracat Škoda', irsNumber: null } }));
    expect(shown).toEqual(expect.arrayContaining(['LÓDZ Trading Sp', '?? Çelik Ihracat Skoda']));
  });

  it('keep apostrophes, quotes and dashes as such, and a line break as a space', async () => {
    const { shown } = await text(args(SHORT, { filer: 'O’Hare “Air” – Sea\nCargo', client: null }));
    expect(shown).toContain('O\'Hare "Air" - Sea Cargo');
  });

  it('are empty for a draft with nothing in it', async () => {
    const { all } = await text(args({} as never, { authorization: 'NONE' }));
    expect(all).not.toMatch(/undefined|NaN|null/);
  });
});

describe('the goods', () => {
  const words = (p: Form7512Args['payload']) => goodsRows(p).map((r) => [r.marks, r.goods, r.pounds].filter(Boolean).join(' | '));

  it('of a bill CBP already has', () => {
    expect(words(SHORT)).toEqual(['B/L ABCDBILL00000001, in-bond V12345678901: 40 pieces']);
    expect(words({ ...SHORT, bills: [{ issuerCode: 'ABCD', billNumber: 'B1' }] })).toEqual(['B/L ABCDB1: full quantity']);
  });

  it('of a bill with details', () => {
    expect(words(LONG)).toEqual([
      'B/L ABCDBILL00000002: 100 CTN | 2,205', 'CR SHIP-9', 'Container ZZZU1234567, seal SEAL1',
      'LOT 7 | 100 CTN LITHIUM ION BATTERY PACKS', 'FOR POWER TOOLS', 'HTS 8507.60', 'Hazardous: UN3480, class 9',
    ]);
  });

  it('continue on more sheets, each with the number and every bill once', async () => {
    const bills = Array.from({ length: 30 }, (_, i) => ({ issuerCode: 'ABCD', billNumber: `B${String(i).padStart(3, '0')}` }));
    const { all, shown, pages } = await text(args({ ...SHORT, bills }));
    expect(pages).toBeGreaterThan(2);
    expect(pages % 2).toBe(0); // each front with its back
    expect(shown.filter((t) => t === '123456782')).toHaveLength(pages / 2);
    expect(shown.filter((t) => t === 'QP IN-BOND AUTHORIZED')).toHaveLength(pages / 2);
    expect(all).toContain(`Sheet 1 of ${pages / 2}`);
    expect(shown).toContain('SEE BELOW');
    for (const b of bills) expect(shown.filter((t) => t === `B/L ABCD${b.billNumber}: full quantity`)).toHaveLength(1);
  });
});
