import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import type { EntryPgaStatus, PgaEventView } from '@/api/client';

const { pgaStatus } = vi.hoisted(() => ({ pgaStatus: vi.fn() }));
vi.mock('@/api/client', () => ({ abiDocumentsApi: { pgaStatus } }));

import { AgencyStatusPill, EntryAgencyStatus } from '../AgencyStatus';

const event = (over: Partial<PgaEventView>): PgaEventView => ({
  id: 'e', source: 'SO', actionAt: '2026-12-18T14:02:00.000Z', receivedAt: '2026-12-18T14:03:00.000Z', label: '', category: 'review',
  known: true, lineStatusCode: null, reasonCode: null, entryStatusCode: null, entryStatusText: null, comments: [], ...over,
});

function renderCard(data: EntryPgaStatus) {
  pgaStatus.mockResolvedValue(data);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><EntryAgencyStatus entryId="doc-1" /></QueryClientProvider>);
}

describe('AgencyStatusPill', () => {
  it('names the agency and the state in plain words', () => {
    const { rerender } = render(<AgencyStatusPill summary={{ state: 'ACTION', agencies: ['FDA'] }} />);
    expect(screen.getByText('FDA: needs you')).toBeTruthy();
    rerender(<AgencyStatusPill summary={{ state: 'PROCEED', agencies: ['FDA'] }} />);
    expect(screen.getByText('FDA: may proceed')).toBeTruthy();
  });
});

describe('EntryAgencyStatus', () => {
  it('shows each line with its current status, FDA comments verbatim, where to answer, and the earlier ones', async () => {
    const current = event({
      id: 'b', label: 'Documents required (952)', category: 'action', comments: ['SUBMIT LABELS VIA ITACS'],
      answerAt: { label: 'Open FDA ITACS', url: 'https://www.accessdata.fda.gov/scripts/itacs/' },
    });
    renderCard({
      summary: { state: 'ACTION', agencies: ['FDA'] },
      lines: [{
        key: 'k', agencyCode: 'FDA', agencyName: 'FDA', programCode: 'COS', cbpLineStart: 1, cbpLineEnd: 1, pgaLineStart: 1, pgaLineEnd: 1,
        pnConfirmation: '123456789012', current, history: [current, event({ id: 'a', label: 'Under FDA review', actionAt: '2026-12-18T09:19:00.000Z' })],
      }],
    });
    expect(await screen.findByRole('heading', { name: 'FDA status' })).toBeTruthy();
    expect(screen.getByText('Line 1 · FDA COS')).toBeTruthy();
    expect(screen.getByText('Documents required (952)')).toBeTruthy();
    expect(screen.getByText('SUBMIT LABELS VIA ITACS')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Open FDA ITACS/ }).getAttribute('href')).toBe('https://www.accessdata.fda.gov/scripts/itacs/');
    expect(screen.getByText('123456789012')).toBeTruthy();
    expect(screen.getByText('Earlier statuses (1)')).toBeTruthy();
    expect(screen.getByText('Under FDA review')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/approved|cleared/i);
  });

  it('renders nothing when no agency spoke about the entry', async () => {
    const { container } = renderCard({ summary: null, lines: [] });
    await new Promise((r) => setTimeout(r, 0));
    expect(container.textContent).toBe('');
  });
});
