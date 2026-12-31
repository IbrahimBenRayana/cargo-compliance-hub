/** FDA's own product list: reading a code, its choices, and finding a product by words. */
import { describe, expect, it } from 'vitest';
import { describeProductCode, isListedProductCode, listedProducts, productCodeName, PRODUCT_LIST_READ_AT } from '../../../../../data/fda/productCodeList.js';
import { searchFdaProducts } from '../productSearch.js';

const find = (q: string, industries: string[] | null = null, limit = 10) =>
  searchFdaProducts(q, industries, limit).map((p) => `${p.industry}${p.classCode}${p.product}`);

describe("FDA's product code list", () => {
  it('says which codes FDA lists, for every kind of industry', () => {
    expect(isListedProductCode('16AEE45')).toBe(true); // canned tuna: metal, commercially sterile
    expect(isListedProductCode('16AZE45')).toBe(false); // no such packaging
    expect(isListedProductCode('16A--45')).toBe(false); // food always names both
    expect(isListedProductCode('53GK-05')).toBe(true); // lipstick, a stick: cosmetics have a form and no process
    expect(isListedProductCode('53G--05')).toBe(false);
    expect(isListedProductCode('80B--RZ')).toBe(true); // devices use neither letter
    expect(isListedProductCode('52AOJ51')).toBe(true); // the glass coffee maker of the CERT scenario
    expect(isListedProductCode('nonsense')).toBe(false);
  });

  it('names every part of a code and gives the choices FDA allows for its product', () => {
    const d = describeProductCode('16AEE45')!;
    expect(d).toMatchObject({ listed: true, industryName: 'Fishery/Seafood Products', className: 'Fish', subclassName: 'Metal', processName: 'Commercially Sterile' });
    expect(d.names[0]).toMatch(/^Tuna/);
    expect(d.subclasses).toContainEqual({ code: 'C', name: 'Glass' });
    expect(d.processes).toContainEqual({ code: 'I', name: 'Acidified' });
    expect(productCodeName('16AEE45')).toBe(`${d.names[0]} · Metal · Commercially Sterile`);
  });

  it('says what the two letters are about in each industry', () => {
    const about = (code: string) => [describeProductCode(code)!.subclassLabel, describeProductCode(code)!.processLabel];
    expect(about('16AEE45')).toEqual(['Packaging', 'How it is processed']);
    expect(about('52AOJ51')).toEqual(['Kind of ware', 'Material']);
    expect(about('53GK-05')[0]).toBe('Form');
  });

  it('gives the choices for a product before its two middle letters are chosen', () => {
    const d = describeProductCode('16A--45')!;
    expect(d.listed).toBe(false);
    expect(d.subclassName).toBeNull();
    expect(d.subclasses.length).toBeGreaterThan(5);
  });

  it('gives no choices where FDA uses none, and one where a class takes one only', () => {
    const device = describeProductCode('80B--RZ')!;
    // "Portion of device code" is FDA's placeholder, not a class name.
    expect(device).toMatchObject({ listed: true, subclasses: [], processes: [], className: '' });
    const [straw] = searchFdaProducts('52B', null, 1);
    const single = describeProductCode(`52B--${straw.product}`)!;
    expect(single.subclasses.map((s) => s.code)).toEqual(['Y']);
    expect(single.processes.map((s) => s.code)).toEqual(['Y']);
    expect(listedProducts().filter((p) => /portion of device/i.test(p.className))).toEqual([]);
  });

  it('leaves out a process FDA lists but the filing format does not take (live animals, "1")', () => {
    const [meat] = searchFdaProducts('17A', null, 1);
    expect(describeProductCode(`17A--${meat.product}`)!.processes.every((p) => /[A-Z]/.test(p.code))).toBe(true);
  });

  it('has no answer for a product FDA does not list', () => {
    expect(describeProductCode('16AEE00')).toBeNull();
    expect(productCodeName('16AEE00')).toBeNull();
  });

  it('says when it was read', () => {
    expect(PRODUCT_LIST_READ_AT).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe('searchFdaProducts', () => {
  it('finds a product by any of its names', () => {
    expect(find('barramundi')).toContain('16A85');
    expect(find('pla krapong')[0]).toBe('16A85');
  });

  it('puts the plain product first and still answers when a word is not in any name', () => {
    expect(find('canned tuna')[0]).toBe('16A45');
    expect(find('mango').slice(0, 3)).toContain('21S05');
    expect(find('lipstick', ['50', '53'])[0]).toBe('53G05');
    expect(find('green tea')[0]).toBe('31K02');
  });

  it('lets packaging and process words help, never lead: they are chosen after the product', () => {
    expect(searchFdaProducts('fresh mango', null, 5).every((p) => p.names.some((n) => /mango/i.test(n)))).toBe(true);
    expect(searchFdaProducts('frozen shrimp', null, 5).every((p) => p.names.some((n) => /shrimp/i.test(n)))).toBe(true);
  });

  it('takes a whole word before one that only starts the same', () => {
    expect(searchFdaProducts('tea', null, 5).every((p) => p.names.some((n) => /\btea\b/i.test(n)))).toBe(true);
  });

  it('finds a word while it is being typed', () => {
    expect(find('barram')).toContain('16A85');
  });

  it('stays inside the industries the line may use', () => {
    expect(searchFdaProducts('powder', ['53'], 20).every((p) => p.industry === '53')).toBe(true);
    expect(find('barramundi', ['53'])).toEqual([]);
  });

  it('shows the name that matched first', () => {
    expect(searchFdaProducts('asian seabass', null, 1)[0].names[0]).toBe('Asian Seabass');
  });

  it('reads two digits and more as a code, whatever its middle letters', () => {
    expect(find('16A', null, 50).every((p) => p.startsWith('16A'))).toBe(true);
    expect(find('16AEE45')).toEqual(['16A45']);
    expect(find('16AEE4', null, 50).every((p) => p.startsWith('16A4'))).toBe(true);
  });

  it('takes a name that opens with a number as words, and a code written with spaces as a code', () => {
    for (const [q, word] of [['16 bean soup', /bean|soup/i], ['16 bean', /bean/i], ['12 grain', /grain/i]] as const) {
      const found = searchFdaProducts(q, null, 3);
      expect(found.length).toBe(3);
      expect(found.every((p) => p.names.some((n) => word.test(n)))).toBe(true);
    }
    expect(find('16 AEE 45')).toEqual(['16A45']);
  });

  it('has nothing to say to an empty search', () => {
    expect(find('')).toEqual([]);
    expect(find('of the')).toEqual([]);
  });
});
