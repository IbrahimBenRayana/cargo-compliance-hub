import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FdaProductCodeDetail, FdaProductCodeSearch } from '@/api/client';

const { productCodes, productCode } = vi.hoisted(() => ({ productCodes: vi.fn(), productCode: vi.fn() }));
vi.mock('@/api/client', () => ({ fdaApi: { productCodes, productCode } }));

import { ProductCodePicker } from '../ProductCodePicker';
import { decodeProductCode, FDA_PRODUCT_CODE_BUILDER_URL } from '../productCode';

beforeAll(() => {
  // cmdk and Radix need these in jsdom.
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never;
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
});

const RESULT: FdaProductCodeSearch = {
  industries: null,
  usedBefore: [{ code: '53GK-05', description: 'Lipstick · Sticks', industry: '53', sources: [], lastUsedAt: '2026-12-01T00:00:00.000Z' }],
  known: [{ code: '53GC-01', description: 'Lip gloss', industry: '53', sources: ['fda-refusals'] }],
  products: [
    { code: '16A--45', complete: false, names: ['Tuna', 'Tongol'], className: 'Fish', industryName: 'Fishery/Seafood Products' },
    { code: '80F--MF', complete: true, names: ['Syringe, Piston'], className: '', industryName: 'General Hospital' },
  ],
};
const TUNA: FdaProductCodeDetail = {
  listed: false, names: ['Tuna', 'Tongol'], className: 'Fish', industryName: 'Fishery/Seafood Products',
  subclassName: null, processName: null, subclassLabel: 'Packaging', processLabel: 'How it is processed',
  subclasses: [{ code: 'C', name: 'Glass' }, { code: 'E', name: 'Metal' }], processes: [{ code: 'E', name: 'Commercially Sterile' }, { code: 'I', name: 'Acidified' }],
};

function show(props: Partial<Parameters<typeof ProductCodePicker>[0]> = {}) {
  const onChange = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><ProductCodePicker program="FOO" onChange={onChange} {...props} /></QueryClientProvider>);
  return onChange;
}
function open(props: Parameters<typeof show>[0] = {}) {
  const onChange = show(props);
  fireEvent.click(screen.getByRole('combobox'));
  return onChange;
}
async function pick(label: string, option: string) {
  fireEvent.keyDown(screen.getByLabelText(new RegExp(label)), { key: 'Enter' });
  fireEvent.keyDown(await screen.findByRole('option', { name: new RegExp(option) }), { key: 'Enter' });
}

beforeEach(() => {
  productCodes.mockReset().mockResolvedValue(RESULT);
  productCode.mockReset().mockImplementation(async (code: string) => ({
    code, readAt: '2026-12-30',
    detail: code === '16AEE45' ? { ...TUNA, listed: true, subclassName: 'Metal', processName: 'Commercially Sterile' } : code.startsWith('16A') ? TUNA : null,
  }));
});

describe('decodeProductCode', () => {
  it('spells out the SG Table 9-7 parts', () => {
    expect(decodeProductCode('21H-H05')).toBe('Industry 21 · class H · subclass none · process H · product 05');
    expect(decodeProductCode('16X')).toBeNull();
  });
});

describe('ProductCodePicker', () => {
  it("offers past codes, FDA's products and codes seen on imports for this program, and picks a whole code at once", async () => {
    const onChange = open();
    expect(await screen.findByText('Used before')).toBeTruthy();
    expect(screen.getByText("FDA's product list")).toBeTruthy();
    expect(productCodes).toHaveBeenCalledWith({ q: undefined, program: 'FOO', processing: undefined });
    fireEvent.click(screen.getByText('Lip gloss'));
    expect(onChange).toHaveBeenCalledWith('53GC-01', 'known');
  });

  it('starts on a suggested product\'s packaging and process, and fills nothing until they are chosen', async () => {
    const onChange = show({ startWith: '16A--45' });
    await screen.findByRole('button', { name: 'Use this code' });
    await pick('Packaging', 'Metal');
    expect(onChange).not.toHaveBeenCalled();
    await pick('How it is processed', 'Commercially Sterile');
    fireEvent.click(screen.getByRole('button', { name: 'Use this code' }));
    expect(onChange).toHaveBeenCalledWith('16AEE45', 'listed');
  });

  it('asks for packaging and process after the product, by name, then makes the code', async () => {
    const onChange = open();
    fireEvent.click(await screen.findByText('Tuna'));
    const use = await screen.findByRole('button', { name: 'Use this code' });
    expect(use.hasAttribute('disabled')).toBe(true);
    await pick('Packaging', 'Metal');
    await pick('How it is processed', 'Commercially Sterile');
    expect(screen.getByText('16AEE45')).toBeTruthy();
    fireEvent.click(use);
    expect(onChange).toHaveBeenCalledWith('16AEE45', 'listed');
  });

  it('takes a product with no letters to choose at once', async () => {
    const onChange = open();
    fireEvent.click(await screen.findByText('Syringe, Piston'));
    expect(onChange).toHaveBeenCalledWith('80F--MF', 'listed');
  });

  it("shows the chosen code in FDA's words, and opens on its packaging and process", async () => {
    show({ value: '16AEE45' });
    expect(await screen.findByText('Tuna · Metal · Commercially Sterile')).toBeTruthy();
    fireEvent.click(screen.getByRole('combobox'));
    expect(await screen.findByLabelText(/Packaging/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Search for another product' }));
    expect(await screen.findByText('Used before')).toBeTruthy();
  });

  it('fills in the only choice there is', async () => {
    productCode.mockResolvedValue({ code: '16A--45', readAt: '2026-12-30', detail: { ...TUNA, subclasses: [{ code: 'Y', name: 'NEC' }], processes: [{ code: 'Y', name: 'NEC' }] } });
    const onChange = open();
    fireEvent.click(await screen.findByText('Tuna'));
    fireEvent.click(await screen.findByRole('button', { name: 'Use this code' }));
    expect(onChange).toHaveBeenCalledWith('16AYY45', 'listed');
  });

  it("says so when the product's choices cannot be read", async () => {
    productCode.mockRejectedValue(new Error('down'));
    open();
    fireEvent.click(await screen.findByText('Tuna'));
    expect(await screen.findByText(/could not be loaded/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it("offers a well-formed code FDA's list does not have, and says so", async () => {
    productCodes.mockResolvedValue({ ...RESULT, usedBefore: [], known: [], products: [], typed: { code: '53A--99', valid: true, industryFits: true, listed: false, description: null } });
    const onChange = open();
    fireEvent.click(await screen.findByText("not in FDA's list"));
    expect(onChange).toHaveBeenCalledWith('53A--99', 'typed');
  });

  it('does not pick from the results of the words before, and says it is searching', async () => {
    const onChange = open();
    await screen.findByText('Used before');
    let answer: (r: FdaProductCodeSearch) => void = () => {};
    productCodes.mockReturnValue(new Promise((r) => { answer = r; }));
    const input = screen.getByPlaceholderText(/The product/);
    fireEvent.change(input, { target: { value: '16AEE45' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(productCodes).toHaveBeenCalledTimes(2));
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).not.toHaveBeenCalled();
    answer({ ...RESULT, usedBefore: [], known: [], products: [RESULT.products[1]] });
    fireEvent.click(await screen.findByText('Syringe, Piston'));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith('80F--MF', 'listed'));
  });

  it('does not say nothing matches before the answer is in', async () => {
    const none = { ...RESULT, usedBefore: [], known: [], products: [] };
    productCodes.mockResolvedValueOnce(none).mockReturnValue(new Promise(() => {}));
    open();
    await screen.findByText(/Type what the product is/);
    fireEvent.change(screen.getByPlaceholderText(/The product/), { target: { value: 'tuna' } });
    await waitFor(() => expect(productCodes).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(/Nothing in FDA/)).toBeNull();
    expect(screen.getByText('Searching')).toBeTruthy();
  });

  it('always answers a whole code typed, even one seen before that this program does not take', async () => {
    productCodes.mockResolvedValue({ ...RESULT, usedBefore: [], known: [], products: [], typed: { code: '16AEE45', valid: true, industryFits: false, listed: true, description: 'Tuna' } });
    open({ program: 'COS' });
    expect(await screen.findByText('Industry 16 is not one FDA allows for this program.')).toBeTruthy();
  });

  it('stays on the search when the names of the chosen code arrive late', async () => {
    let answer: (r: unknown) => void = () => {};
    productCode.mockReturnValue(new Promise((r) => { answer = r; }));
    open({ value: '16AEE45' });
    fireEvent.change(await screen.findByPlaceholderText(/The product/), { target: { value: 'salmon' } });
    answer({ code: '16AEE45', readAt: '2026-12-30', detail: { ...TUNA, listed: true, subclassName: 'Metal' } });
    await screen.findByText('Tuna · Metal');
    expect((screen.getByPlaceholderText(/The product/) as HTMLInputElement).value).toBe('salmon');
  });

  it('says why a typed code cannot be used', async () => {
    productCodes.mockResolvedValue({ ...RESULT, usedBefore: [], known: [], products: [], typed: { code: '16A--99', valid: true, industryFits: false, listed: false, description: null } });
    open();
    expect(await screen.findByText('Industry 16 is not one FDA allows for this program.')).toBeTruthy();
  });

  it("always links to FDA's Product Code Builder", async () => {
    open();
    await waitFor(() => expect(screen.getByRole('link', { name: /Product Code Builder/ }).getAttribute('href')).toBe(FDA_PRODUCT_CODE_BUILDER_URL));
  });

  it("shows a code FDA's list does not name by its parts, with its problem", () => {
    show({ value: '53A--01', error: 'Required', id: 'pc' });
    expect(screen.getByText('53A--01')).toBeTruthy();
    expect(screen.getByText(/Industry 53 · class A/)).toBeTruthy();
    expect(screen.getByRole('combobox').getAttribute('aria-describedby')).toBe('pc-error');
  });
});
