/** Settings, CBP identity: what CBP approved us for, and how to get the rest approved. */
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, expect, it, vi } from 'vitest';
import { CbpIdentityCard } from '../CbpIdentityCard';
import { organizationApi, type OrgCbpIdentity } from '@/api/client';

vi.mock('@/api/client', () => ({ organizationApi: { cbpIdentity: vi.fn(), setIsfFilerDefault: vi.fn(), setCtpatStatus: vi.fn() } }));
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
beforeEach(() => vi.clearAllMocks());

const DAY = '2027-01-02T00:00:00.000Z';
const CBP: OrgCbpIdentity = {
  filerCode: 'ABC', gateway: 'NATIVE', isfFilerModeDefault: 'CLIENT', serviceCenterApprovedAt: DAY, inbondApprovedAt: DAY,
  sigmaFilerCode: 'S7P', sigmaPortCode: '1303', environment: 'PROD', ctpatStatus: 'NONE',
};
async function show(over: Partial<OrgCbpIdentity> = {}) {
  vi.mocked(organizationApi.cbpIdentity).mockResolvedValue({ cbp: { ...CBP, ...over } });
  render(<QueryClientProvider client={new QueryClient()}><CbpIdentityCard canEdit /></QueryClientProvider>);
  await screen.findByText('Your filer code');
}
const steps = () => screen.queryByRole('heading', { name: /^To file/ });
const list = () => screen.getByRole('list');

it('shows both approvals with their day, and no steps, when CBP gave both', async () => {
  await show();
  expect(screen.getAllByText('Jan 2, 2027')).toHaveLength(2);
  expect(steps()).not.toBeInTheDocument();
});

it('asks only for in-bond from a company already approved for entries', async () => {
  await show({ inbondApprovedAt: null });
  expect(steps()).toHaveTextContent('To file in-bonds');
  expect(list()).toHaveTextContent('Ask for approval for in-bond (QP/WP). CBP approves in-bond separately, so name it.');
  expect(list()).toHaveTextContent('In question 7, give our filer code S7P and port code 1303.');
  expect(list()).not.toHaveTextContent('ask for one in the same letter');
  expect(screen.queryByText(/Until then/)).not.toBeInTheDocument();
});

it('asks for both, and a filer code, from a company with nothing', async () => {
  await show({ filerCode: null, serviceCenterApprovedAt: null, inbondApprovedAt: null });
  expect(steps()).toHaveTextContent('To file entries, or ISF under your own filer code, or in-bonds');
  expect(list()).toHaveTextContent('Ask for approval for entries and ISF, and in-bond (QP/WP).');
  expect(list()).toHaveTextContent('ask for one in the same letter');
  expect(screen.getByText(/Until then/)).toBeInTheDocument();
});

it('says nothing about in-bond to who does not see in-bond sending', async () => {
  await show({ serviceCenterApprovedAt: null, inbondApprovedAt: undefined });
  expect(document.body).not.toHaveTextContent(/in-bond/i);
  expect(steps()).toHaveTextContent('To file entries, or ISF under your own filer code');
});
