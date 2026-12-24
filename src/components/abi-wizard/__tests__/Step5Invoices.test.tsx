import { useState } from 'react';
import { describe, it, expect } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, fireEvent } from '@testing-library/react';
import type { ABIDocumentDraft, HtsUnitsByNumber } from '@/api/client';
import Step5Invoices from '../Step5Invoices';
import { currencyOptions } from '../shared';
import Step4Manifest from '../Step4Manifest';

const ITEM = { sku: 'A', htsNumber: '8507600030', quantity1: '500', steelPercentage: 40, cottonFeeExemption: 'Y' };
let latest: ABIDocumentDraft;
function Harness({ htsUnits }: { htsUnits?: HtsUnitsByNumber }) {
  const [draft, setDraft] = useState({ entryType: '01', manifest: [{ invoices: [{ items: [ITEM] }] }] } as unknown as ABIDocumentDraft);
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
    expect(latest.manifest?.[0].invoices?.[0].items?.[0].quantity2).toBe('1150');
  });

  it('offers no field that CBP never receives, and keeps what was stored in them', () => {
    render(<Harness />);
    expect(screen.queryByText(/Advanced/)).toBeNull();
    fireEvent.change(screen.getByLabelText(/^SKU/), { target: { value: 'B' } });
    expect(latest.manifest?.[0].invoices?.[0].items?.[0]).toMatchObject({ sku: 'B', steelPercentage: 40, cottonFeeExemption: 'Y' });
  });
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
