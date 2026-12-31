import { describe, expect, it } from 'vitest';
import { changesBetween } from '../changes.js';

const list = (a: unknown, b: unknown) => changesBetween(a, b).list;

describe('what a save changed', () => {
  it('names the field, what stood there and what stands there now', () => {
    expect(list({ vessel: 'A', ior: { name: 'X', city: 'LA' } }, { vessel: 'B', ior: { name: 'X', city: 'NY' } })).toEqual([
      { field: 'vessel', from: 'A', to: 'B' }, { field: 'ior.city', from: 'LA', to: 'NY' },
    ]);
  });

  it('finds nothing in a save that only wrote it another way', () => {
    expect(list({ a: null, b: { x: 1, y: '' }, c: [1] }, { a: '', b: { y: undefined, x: 1 }, c: [1] })).toEqual([]);
  });

  it('counts a line added, or taken out, at the top as one change', () => {
    const [a, b, c] = [{ hts: '1', v: 5 }, { hts: '2' }, { hts: '3' }];
    expect(list({ items: [a, b] }, { items: [c, a, b] })).toEqual([{ field: 'items.1', to: c }]);
    expect(list({ items: [c, a, b] }, { items: [a, b] })).toEqual([{ field: 'items.1', from: c }]);
    expect(list({ items: [a, b] }, { items: [{ ...a, v: 6 }, b] })).toEqual([{ field: 'items.1.v', from: 5, to: 6 }]);
  });

  it('never keeps a whole importer number, however it was written', () => {
    const text = JSON.stringify(changesBetween(
      { importer_number: '12-3456789', ior: { number: '123456789' }, note: 'SSN 123-45-6789' },
      { importer_number: '98-7654321', ior: { number: '987654321' }, note: 'EIN 98-7654321', parties: [{ taxId: '555443333' }] },
    ));
    for (const number of ['3456789', '7654321', '987654321', '123456789', '123-45', '555443333']) expect(text).not.toContain(number);
    expect(text).toContain('6789');
  });

  it('also where the number has another name, or is written as a number', () => {
    const text = JSON.stringify(changesBetween({}, { isf5_data: { bookingPartyTaxID: '123456789' }, payload: { bondedCarrierId: '123456789' }, templateData: { importerNumber: 123456789 } }));
    expect(text).not.toContain('12345');
    expect(text.match(/6789/g)).toHaveLength(3);
  });

  it('keeps tariff, entry and bill numbers as they are', () => {
    expect(list({ hts: '8507600020', entry: 'S7P-1234567-8' }, { hts: '8507600030', entry: 'S7P-1234568-6' })).toEqual([
      { field: 'hts', from: '8507600020', to: '8507600030' }, { field: 'entry', from: 'S7P-1234567-8', to: 'S7P-1234568-6' },
    ]);
  });

  it('counts what is over the limit', () => {
    const many = (v: number) => Object.fromEntries(Array.from({ length: 250 }, (_, i) => [`f${i}`, v]));
    const { list: listed, more } = changesBetween(many(1), many(2));
    expect([listed.length, more]).toEqual([200, 50]);
  });
});
