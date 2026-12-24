/** The Compliance page says when AI is down and stops offering the coach. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import CompliancePage from '../CompliancePage';

const { api } = vi.hoisted(() => ({ api: { aiStatus: vi.fn(), actionQueue: vi.fn(), healthNarrative: vi.fn() } }));
vi.mock('@/api/client', () => ({ complianceApi: api }));

const item = {
  id: 'rejection:f1', kind: 'rejection', severity: 'critical', title: 'Rejected by CBP: ABCD123', context: 'Bond not on file.', filingId: 'f1',
  bol: 'ABCD123', status: 'rejected', timestamp: 1, isNew: false, score: 0, originCompany: null, originCountry: null,
  actions: [{ label: 'Open', kind: 'open', href: '/shipments/f1' }, { label: 'AI coach', kind: 'coach' }],
};
const show = (at = '/compliance') => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={[at]}><CompliancePage /></MemoryRouter>
  </QueryClientProvider>,
);

beforeEach(() => {
  api.actionQueue.mockResolvedValue({ score: 88, stats: { awaitingCbp: 0, rejected: 1, withIssues: 1, highRisk: 0 }, actionQueue: [item], counts: { total: 1, critical: 1, high: 0, medium: 0 } });
  api.healthNarrative.mockResolvedValue({ narrative: '1 filing rejected by CBP.', model: null, signals: {}, generatedAt: '', cached: false });
});

describe('with AI down', () => {
  beforeEach(() => { api.aiStatus.mockResolvedValue({ enabled: false, reason: 'AI is unavailable right now.' }); });

  it('says so and offers no coach', async () => {
    show();
    expect(await screen.findByText('AI is unavailable right now')).toBeInTheDocument();
    expect(await screen.findByText('Rejected by CBP: ABCD123')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /AI coach/ })).not.toBeInTheDocument();
  });

  it('warns before anyone classifies', async () => {
    show('/compliance?tab=classification');
    expect(await screen.findByText(/you get keyword matches, not a classification/)).toBeInTheDocument();
    expect(screen.queryByText(/AI-generated/)).not.toBeInTheDocument();
  });
});

it('offers no AD/CVD lookup, whose list was never fit to act on', async () => {
  api.aiStatus.mockResolvedValue({ enabled: true });
  show('/compliance?tab=classification');
  expect(await screen.findByText('HTS classifier')).toBeInTheDocument();
  expect(screen.queryByText(/CVD/)).not.toBeInTheDocument();
});

it('offers the coach when AI works', async () => {
  api.aiStatus.mockResolvedValue({ enabled: true });
  show();
  expect(await screen.findByText('AI coach on')).toBeInTheDocument();
  expect(await screen.findByRole('button', { name: /AI coach/ })).toBeInTheDocument();
});
