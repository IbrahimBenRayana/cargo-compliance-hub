import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FdaProductCodeSearch } from '@/api/client';

const { productCodes } = vi.hoisted(() => ({ productCodes: vi.fn() }));
vi.mock('@/api/client', () => ({ fdaApi: { productCodes } }));

import { ProductCodePicker } from '../ProductCodePicker';
import { decodeProductCode, FDA_PRODUCT_CODE_BUILDER_URL } from '../productCode';

beforeAll(() => {
  // cmdk and Radix need these in jsdom.
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never;
  Element.prototype.scrollIntoView ??= () => {};
});

const RESULT: FdaProductCodeSearch = {
  industries: ['50', '53'],
  usedBefore: [{ code: '53A--01', description: 'Lipstick', industry: '53', sources: ['fda-refusals'], lastUsedAt: '2026-12-01T00:00:00.000Z' }],
  known: [{ code: '53A--02', description: 'Lip gloss', industry: '53', sources: ['fda-refusals'] }],
};

function open(props: Partial<Parameters<typeof ProductCodePicker>[0]> = {}) {
  const onChange = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><ProductCodePicker program="COS" onChange={onChange} {...props} /></QueryClientProvider>);
  fireEvent.click(screen.getByRole('combobox'));
  return onChange;
}

beforeEach(() => {
  productCodes.mockReset();
  productCodes.mockResolvedValue(RESULT);
});

describe('decodeProductCode', () => {
  it('spells out the SG Table 9-7 parts', () => {
    expect(decodeProductCode('21H-H05')).toBe('Industry 21 · class H · subclass none · process H · product 05');
    expect(decodeProductCode('16X')).toBeNull();
  });
});

describe('ProductCodePicker', () => {
  it("lists this org's codes first, then known FDA codes, for the line's program", async () => {
    const onChange = open();
    expect(await screen.findByText('Used before')).toBeTruthy();
    expect(screen.getByText('Known FDA codes')).toBeTruthy();
    expect(productCodes).toHaveBeenCalledWith({ q: undefined, program: 'COS', processing: undefined });
    fireEvent.click(screen.getByText('Lip gloss'));
    expect(onChange).toHaveBeenCalledWith('53A--02', 'known');
  });

  it('offers a well-formed code it has not seen, marked not yet seen', async () => {
    productCodes.mockResolvedValue({ ...RESULT, usedBefore: [], known: [], typed: { code: '53A--99', valid: true, industryFits: true, known: false } });
    const onChange = open();
    fireEvent.click(await screen.findByText('not yet seen'));
    expect(onChange).toHaveBeenCalledWith('53A--99', 'typed');
  });

  it('says why a typed code cannot be used', async () => {
    productCodes.mockResolvedValue({ ...RESULT, usedBefore: [], known: [], typed: { code: '16A--99', valid: true, industryFits: false, known: false } });
    open();
    expect(await screen.findByText('Industry 16 is not one FDA allows for this program.')).toBeTruthy();
  });

  it("always links to FDA's Product Code Builder", async () => {
    open();
    await waitFor(() => expect(screen.getByRole('link', { name: /Product Code Builder/ }).getAttribute('href')).toBe(FDA_PRODUCT_CODE_BUILDER_URL));
  });

  it('shows the chosen code with its parts', () => {
    const client = new QueryClient();
    render(<QueryClientProvider client={client}><ProductCodePicker value="53A--01" onChange={vi.fn()} error="Required" id="pc" /></QueryClientProvider>);
    expect(screen.getByText('53A--01')).toBeTruthy();
    expect(screen.getByText(/Industry 53 · class A/)).toBeTruthy();
    expect(screen.getByRole('combobox').getAttribute('aria-describedby')).toBe('pc-error');
  });
});
