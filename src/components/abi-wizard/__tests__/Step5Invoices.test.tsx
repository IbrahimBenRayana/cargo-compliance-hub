import { useState } from 'react';
import { describe, it, expect } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, fireEvent } from '@testing-library/react';
import type { ABIDocumentDraft, HtsUnitsByNumber } from '@/api/client';
import Step5Invoices from '../Step5Invoices';
import { currencyOptions } from '../shared';
import { validateStep5 } from '../validators';
import { validateAbiDraft } from '../Step6Review';
import Step4Manifest from '../Step4Manifest';

const ITEM = { sku: 'A', htsNumber: '8507600030', quantity1: '500 NO', steelPercentage: 40, cottonFeeExemption: 'Y' };
let latest: ABIDocumentDraft;
function Harness({ htsUnits, item = ITEM }: { htsUnits?: HtsUnitsByNumber; item?: object }) {
  const [draft, setDraft] = useState({ entryType: '01', manifest: [{ invoices: [{ items: [item] }] }] } as unknown as ABIDocumentDraft);
  latest = draft;
  return (
    <QueryClientProvider client={new QueryClient()}>
      <Step5Invoices value={draft} onChange={(patch) => setDraft((d) => ({ ...d, ...patch }))} htsUnits={htsUnits} />
    </QueryClientProvider>
  );
}

describe('Step 5 lines', () => {
  it('asks for both quantities in the units of the tariff', () => {
    render(<Harness htsUnits={{ '8507600030': [{ code: 'NO', name: 'number' }, { code: 'KG', name: 'kilograms' }] }} />);
    expect(screen.getByLabelText(/^Quantity, number \(NO\)/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/^Second quantity, kilograms \(KG\)/), { target: { value: '1150' } });
    expect(latest.manifest?.[0].invoices?.[0].items?.[0].quantity2).toBe('1150 KG');
    expect((screen.getByLabelText(/^Second quantity/) as HTMLInputElement).value).toBe('1150');
  });

  it('says CBP asks for freight charges on a line over $1,250 until they are filled in', () => {
    render(<Harness item={{ ...ITEM, values: { currency: 'USD', totalValueOfGoods: 10000 } }} />);
    expect(screen.getByText(/CBP asks for this on lines over \$1,250/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/^Freight and Insurance Charges/), { target: { value: '400' } });
    expect(latest.manifest?.[0].invoices?.[0].items?.[0].chargesUsd).toBe(400);
    expect(screen.queryByText(/CBP asks for this on lines over/)).not.toBeInTheDocument();
  });

  it('asks about a number saved without a unit, and changes nothing until answered', () => {
    const quantity = () => latest.manifest?.[0].invoices?.[0].items?.[0].quantity1;
    const units = { '8507600030': [{ code: 'KG', name: 'kilograms' }] };
    render(<Harness htsUnits={units} item={{ ...ITEM, quantity1: '500' }} />);
    fireEvent.change(screen.getByLabelText(/^SKU/), { target: { value: 'B' } });
    expect(quantity()).toBe('500');
    expect(validateAbiDraft(latest, units).missing).toContain('Invoice 1 Item 1: Quantity, kilograms (KG)');
    fireEvent.click(screen.getByRole('button', { name: 'Yes, it is 500 kilograms (KG)' }));
    expect(quantity()).toBe('500 KG');
    expect(screen.queryByRole('button', { name: /^Yes, it is/ })).toBeNull();
  });

  it('keeps a quantity in the unit it was typed in when the tariff changes', () => {
    render(<Harness htsUnits={{ '8507600030': [{ code: 'KG', name: 'kilograms' }] }} />);
    expect(screen.getByDisplayValue('500 NO')).toBeTruthy();
  });

  it('offers no field that CBP never receives, and keeps what was stored in them', () => {
    render(<Harness />);
    expect(screen.queryByText(/Advanced/)).toBeNull();
    fireEvent.change(screen.getByLabelText(/^SKU/), { target: { value: 'B' } });
    expect(latest.manifest?.[0].invoices?.[0].items?.[0]).toMatchObject({ sku: 'B', steelPercentage: 40, cottonFeeExemption: 'Y' });
  });
});

it('opens a line started from an ISF, and asks for what the ISF does not hold', () => {
  const item = { htsNumber: '850760', description: 'Battery packs', origin: { country: 'CN' }, values: { currency: 'USD', exchangeRate: 1 }, parties: [{ type: 'manufacturer', name: 'Example Works' }] };
  render(<Harness item={item} />);
  expect(screen.getByDisplayValue('Example Works')).toBeTruthy();
  fireEvent.change(screen.getByLabelText(/^Gross Weight/), { target: { value: '12' } });
  expect(latest.manifest?.[0].invoices?.[0].items?.[0].weight).toEqual({ gross: '12', uom: 'K' });
  const errors = validateStep5(latest);
  expect(Object.keys(errors)).toEqual(expect.arrayContaining(['invoices.0.items.0.htsNumber', 'invoices.0.items.0.quantity1', 'invoices.0.items.0.values.totalValueOfGoods']));
});

it('step 4 has no grouped bill choice: CBP never receives it', () => {
  render(<Step4Manifest value={{ modeOfTransport: '11' }} onChange={() => undefined} />);
  expect(screen.queryByText(/Group BOL/)).toBeNull();
});

describe('currencyOptions', () => {
  it('offers only what the entry can be converted from', () => {
    expect(currencyOptions('USD').map((o) => o.value)).toEqual(['USD', 'EUR']);
  });
  it('still shows a currency already on the entry, marked', () => {
    expect(currencyOptions('GBP').at(-1)).toEqual({ value: 'GBP', label: 'GBP (not supported yet, use USD)' });
  });
});

describe('a new invoice', () => {
  function NewInvoice() {
    const [draft, setDraft] = useState({ entryType: '01', manifest: [{}] } as unknown as ABIDocumentDraft);
    latest = draft;
    return <QueryClientProvider client={new QueryClient()}><Step5Invoices value={draft} onChange={(patch) => setDraft((d) => ({ ...d, ...patch }))} /></QueryClientProvider>;
  }
  it('has no answer on related parties, and needs one', () => {
    render(<NewInvoice />);
    fireEvent.click(screen.getByRole('button', { name: /Add invoice/ }));
    expect(latest.manifest?.[0].invoices?.[0].relatedParties).toBeUndefined();
    expect(screen.getByRole('combobox', { name: /Related parties/i }).textContent).toBe('Choose Yes or No');
    expect(validateStep5(latest)['invoices.0.relatedParties']).toBe('Required');
    expect(validateAbiDraft(latest).missing).toContain('Invoice 1: Related parties, Yes or No');
  });

  it('has no value until one is typed, and takes a typed zero', () => {
    render(<NewInvoice />);
    fireEvent.click(screen.getByRole('button', { name: /Add invoice/ }));
    const key = 'invoices.0.items.0.values.totalValueOfGoods';
    const value = () => latest.manifest?.[0].invoices?.[0].items?.[0].values?.totalValueOfGoods;
    expect(value()).toBeUndefined();
    expect(validateStep5(latest)[key]).toBe('Required');
    expect(validateAbiDraft(latest).missing).toContain('Invoice 1 Item 1: Total Value');
    fireEvent.change(screen.getByLabelText(/^Total Value of Goods/), { target: { value: '0' } });
    expect(value()).toBe(0);
    expect(validateStep5(latest)[key]).toBeUndefined();
    expect(screen.getByText('CBP will receive a value of $0 for this line.')).toBeTruthy();
  });
});

describe('invoice currency', () => {
  const line = (currency: string) => ({ values: { currency, exchangeRate: 1.08, totalValueOfGoods: 5 } });
  const draftOf = (...currencies: string[]) => ({ manifest: [{ invoices: [{ currency: 'EUR', exchangeRate: 1.08, items: currencies.map(line) }] }] }) as unknown as ABIDocumentDraft;
  function Invoices({ initial }: { initial: ABIDocumentDraft }) {
    const [draft, setDraft] = useState(initial);
    latest = draft;
    return <QueryClientProvider client={new QueryClient()}><Step5Invoices value={draft} onChange={(patch) => setDraft((d) => ({ ...d, ...patch }))} /></QueryClientProvider>;
  }

  it('is asked once per invoice, with no rate to type', () => {
    render(<Invoices initial={draftOf('EUR')} />);
    expect(screen.queryByText(/Exchange Rate/)).toBeNull();
    expect(screen.queryByText(/Item Currency/)).toBeNull();
    expect(screen.getByText("Converted to dollars at CBP's certified rate for the export date.")).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Add item/ }));
    expect(latest.manifest?.[0].invoices?.[0].items?.[1].values?.currency).toBe('EUR');
  });

  it('shows a stored line in another currency and stops on it', () => {
    render(<Invoices initial={draftOf('EUR', 'USD')} />);
    expect(screen.getAllByText('Item Currency')).toHaveLength(1);
    expect(validateStep5(latest)).toMatchObject({ 'invoices.0.items.1.values.currency': 'The invoice is in EUR. Use one currency for the invoice and its lines.' });
    expect(validateStep5(latest)).not.toHaveProperty(['invoices.0.items.0.values.currency']);
    expect(validateAbiDraft(latest).missing).toContain('Invoice 1 Item 2: Currency differs from the invoice');
  });
});
