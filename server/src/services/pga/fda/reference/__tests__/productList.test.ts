/** Turning FDA's Product Code Builder tables into our product list (docs/specs/fda-pga.md, Reference data). */
import { describe, expect, it } from 'vitest';
import { buildProductList, ProductListError, readPcbAnswer, type PcbTables } from '../productList.js';

const tables = (over: Partial<PcbTables> = {}): PcbTables => ({
  industries: [['16', 'Fishery/Seafood  Products'], ['76', 'Dental'], ['99', 'Empty']],
  classes: [['16', 'A', 'Fish'], ['76', 'E', 'Dental Surgical']],
  products: [
    ['16', 1, 'Barramundi ', 'A', '85'], ['16', 2, 'Asian  Seabass', 'A', '85'], ['16', 3, 'Barramundi', 'A', '85'], ['16', 4, 'Tuna', 'A', '45'],
    ['76', 5, 'Bur, Dental', 'E', 'JL'],
  ],
  subclasses: { '16': [['16', 7, 'E', 'Metal'], ['16', 8, 'C', 'Glass']], '76': [] },
  processes: { '16': [['16', 1, 'E', 'Commercially Sterile']], '76': [] },
  codes: { '16': ['16AEE85', '16ACE85', '16AEE45', '16ACE45'], '76': ['76E--JL'] },
  ...over,
});

describe('buildProductList', () => {
  it('keeps one line per product with every name FDA gives it, and the letters each industry allows', () => {
    expect(buildProductList(tables(), '2026-12-30')).toEqual({
      readAt: '2026-12-30',
      codes: 5,
      industries: ['16|Fishery/Seafood Products', '76|Dental'],
      classes: ['16A|Fish', '76E|Dental Surgical'],
      subclasses: ['16|C|Glass', '16|E|Metal'],
      processes: ['16|E|Commercially Sterile'],
      only: [],
      products: ['16A45|Tuna', '16A85|Barramundi|Asian Seabass', '76EJL|Bur, Dental'],
    });
  });

  it('notes a class that takes one subclass and process only, as FDA has it for industry 52', () => {
    const t = tables({
      industries: [['52', 'Miscellaneous']],
      classes: [['52', 'A', 'Ware'], ['52', 'B', 'Other']],
      products: [['52', 1, 'Mug', 'A', '01'], ['52', 2, 'Straw', 'B', '02']],
      subclasses: { '52': [['52', 1, 'I', '(52A only) Tableware'], ['52', 2, 'Y', 'NEC']] },
      processes: { '52': [['52', 1, 'E', '(52A  only) Ceramic'], ['52', 2, 'Y', 'NEC']] },
      codes: { '52': ['52AIE01', '52AIY01', '52AYE01', '52AYY01', '52BYY02'] },
    });
    const list = buildProductList(t, '2026-12-30');
    expect(list.only).toEqual(['52B|Y|Y']);
    expect(list.subclasses).toEqual(['52|I|Tableware', '52|Y|NEC']);
    expect(list.processes).toEqual(['52|E|Ceramic', '52|Y|NEC']);
  });

  it('refuses to write a list that does not give back exactly the codes FDA lists', () => {
    expect(() => buildProductList(tables({ codes: { '16': ['16AEE85', '16ACE85', '16AEE45'], '76': ['76E--JL'] } }), '2026-12-30')).toThrow(ProductListError);
    expect(() => buildProductList(tables({ codes: { '16': ['16AEE85', '16ACE85', '16AEE45', '16ACE45', '16ZEE45'], '76': ['76E--JL'] } }), '2026-12-30')).toThrow(/16/);
  });

  it('refuses to leave an industry out that has codes, or to keep a product of an industry FDA does not name', () => {
    const codes = { ...tables().codes, '99': ['99AEE01'] };
    expect(() => buildProductList(tables({ codes }), '2026-12-30')).toThrow(/Industry 99/);
    expect(() => buildProductList(tables({ products: [...tables().products, ['88', 9, 'Lost', 'A', '01']] }), '2026-12-30')).toThrow(/88/);
  });

  it('refuses a name that would break the line format', () => {
    expect(() => buildProductList(tables({ classes: [['16', 'A', 'Fish|Eel'], ['76', 'E', 'x']] }), '2026-12-30')).toThrow(ProductListError);
  });
});

describe('readPcbAnswer', () => {
  it("reads FDA's answer, whose success code is 400", () => {
    expect(readPcbAnswer('\n\t {"MESSAGE":"success","RESULTCOUNT":1,"APIRETURNCODE":400,"RESULT":{"COLUMNS":["A"],"DATA":[["x"]]}}', '/pic')).toEqual([['x']]);
  });

  it('stops on any other answer, a short one, or one that is not JSON', () => {
    expect(() => readPcbAnswer('{"MESSAGE":"Invalid API key","APIRETURNCODE":410}', '/pic')).toThrow(/\/pic.*410/);
    expect(() => readPcbAnswer('{"MESSAGE":"success","RESULTCOUNT":2,"APIRETURNCODE":400,"RESULT":{"DATA":[["x"]]}}', '/pic')).toThrow(/2.*1/);
    expect(() => readPcbAnswer('<html>', '/pic')).toThrow(ProductListError);
  });
});
