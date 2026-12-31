/** A date without a time is the same day everywhere: Dec 20 must not read Dec 19 in Los Angeles. */
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Filing } from '@/types/shipment';

const { filing } = vi.hoisted(() => {
  process.env.TZ = 'America/Los_Angeles';
  return { filing: {
    id: 'f1', filingType: 'ISF-10', status: 'accepted', masterBol: 'MAEU1', houseBol: 'HBL1', importerName: 'Acme Imports', commodities: [], containers: [],
    estimatedDeparture: '2025-12-02T00:00:00.000Z', estimatedLading: '2025-12-01T00:00:00.000Z', estimatedArrival: '2025-12-20T00:00:00.000Z',
    createdAt: '2025-11-20T18:00:00.000Z', cutoff: null, filingDeadline: null,
  } };
});
vi.mock('@/api/client', () => {
  const page = { data: [filing], pagination: { total: 1, page: 1, limit: 25, totalPages: 1 } };
  return {
    filingsApi: { list: async () => page, facets: async () => ({ status: { accepted: 1 }, origins: [] }) }, templatesApi: { list: async () => ({ data: [] }) },
    bulkApi: {}, exportApi: {}, organizationApi: {}, billingApi: { subscription: async () => ({}) },
  };
});
vi.mock('@/hooks/useAuth', async (orig) => ({ ...(await orig<object>()), useCurrentUser: () => ({ data: { role: 'operator' } }) }));
vi.mock('@/components/PlanLimitModal', () => ({ PlanLimitModal: () => null }));
vi.mock('@/components/shipment-detail/usePortName', () => ({ usePortName: () => null, isUsPort: () => false }));

import { calendarDay, daysAway, formatDay } from '../calendarDay';
import { FilingDetails } from '@/components/shipment-detail/FilingDetails';
import { SummaryCard } from '@/components/shipment-detail/SummaryCard';
import ShipmentsHome from '@/components/shipments/ShipmentsHome';
import ShipmentsListClassic from '@/pages/ShipmentsListClassic';

const f = filing as unknown as Filing;
const show = (ui: React.ReactElement) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider>,
);

it('runs west of Greenwich', () => {
  expect(new Date('2025-12-20T00:00:00.000Z').getDate()).toBe(19);
});

describe('formatDay', () => {
  it('names the day that was entered', () => {
    expect(formatDay('2025-12-20T00:00:00.000Z')).toBe('Dec 20, 2025');
    expect(formatDay('2025-12-20')).toBe('Dec 20, 2025');
  });
  it('leaves this year out when asked', () => {
    const now = Date.parse('2025-12-31T23:30:00-08:00');
    expect(formatDay('2025-12-20T00:00:00.000Z', now)).toBe('Dec 20');
    expect(formatDay('2026-01-01T00:00:00.000Z', now)).toBe('Jan 1, 2026');
  });
  it('gives a local date to compare with one picked in a calendar', () => {
    expect(calendarDay('2025-12-20T00:00:00.000Z').getTime()).toBe(new Date(2025, 11, 20).getTime());
  });
});

describe('daysAway', () => {
  it('counts days, not hours from midnight in London', () => {
    const evening = Date.parse('2025-12-19T19:00:00-08:00'); // already Dec 20 in UTC
    expect(daysAway('2025-12-20T00:00:00.000Z', evening)).toBe('in 1d');
    expect(daysAway('2025-12-19T00:00:00.000Z', evening)).toBe('today');
    expect(daysAway('2025-12-17T00:00:00.000Z', evening)).toBe('2d ago');
    expect(daysAway('2026-03-01T00:00:00.000Z', evening)).toBeNull();
  });
});

describe('the shipment screens show the day that was entered', () => {
  it('on the summary', () => {
    show(<SummaryCard filing={f} now={Date.parse('2025-12-05T00:00:00Z')} summary={{ tone: 'done', title: 'Accepted', detail: null }} />);
    expect(screen.getByText(/^Dec 2(, 2025)?$/)).toBeInTheDocument();
    expect(screen.getByText(/^Dec 20(, 2025)?$/)).toBeInTheDocument();
  });
  it('on what was filed', () => {
    show(<FilingDetails filing={f} />);
    for (const day of ['Dec 1, 2025', 'Dec 2, 2025', 'Dec 20, 2025']) expect(screen.getByText(day)).toBeInTheDocument();
  });
  it('in the list', async () => {
    show(<ShipmentsHome />);
    expect(await screen.findByText(/^Dec 2(, 2025)?$/)).toBeInTheDocument();
  });
  it('in the classic list', async () => {
    show(<ShipmentsListClassic />);
    expect(await screen.findByText('Dec 2, 2025')).toBeInTheDocument();
  });
});
