/** Liquidation dates here are counted from the entry date, so nothing may read as CBP having liquidated. */
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { RecordsTab } from '../RecordsTab';

const { liquidationTracker } = vi.hoisted(() => ({ liquidationTracker: vi.fn() }));
vi.mock('@/api/client', () => ({ complianceApi: { liquidationTracker } }));

const row = (over: object) => ({
  id: 'e1', linkUrl: '/abi-documents/e1', bol: 'MAEU1', filingType: 'Entry', entryDate: '2026-01-10T00:00:00Z',
  estimatedLiquidationAt: '2026-11-20T12:00:00Z', pscDeadline: '2026-11-05T12:00:00Z', daysUntilLiquidation: 30, daysUntilPscDeadline: 15, status: 'psc-window-open', ...over,
});
const show = async (...tracked: object[]) => {
  liquidationTracker.mockResolvedValue({ tracked });
  const view = render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><RecordsTab /></MemoryRouter></QueryClientProvider>);
  await screen.findByText('Liquidation pipeline');
  return view;
};

describe('RecordsTab', () => {
  it('never says an entry is liquidated: we only know the estimated date', async () => {
    const { container } = await show(row({ daysUntilLiquidation: -5, daysUntilPscDeadline: -20, status: 'liquidated' }));
    expect(container.textContent).not.toMatch(/Liquidated|Protest window open/);
    expect(screen.getByText('Est. liquidation')).toBeInTheDocument();
    expect(screen.getByText(/Nov 20, 2026/)).toBeInTheDocument();
    expect(screen.getByText('Check ACE for the actual date')).toBeInTheDocument();
  });

  it('says corrections are filed in ACE, not here', async () => {
    const { container } = await show(row({ daysUntilPscDeadline: 6 }));
    expect(screen.getByText('PSC window open. File corrections in ACE for now.')).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/File PSC corrections this week/);
  });
});
