/** When AI is down the drawer says so plainly, and keeps the rule checks that did arrive. */
import { beforeEach, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RejectionCoachDrawer } from '../RejectionCoachDrawer';

const { api } = vi.hoisted(() => ({ api: { rejectionCoach: vi.fn(), draftReview: vi.fn() } }));
vi.mock('@/api/client', () => ({ complianceApi: api }));

const down = () => Object.assign(new Error('AI is unavailable right now.'), { code: 'ai_unavailable' });
const show = (mode: 'rejection' | 'draft-review') => render(
  <QueryClientProvider client={new QueryClient()}>
    <RejectionCoachDrawer open onOpenChange={() => {}} filingId="f1" mode={mode} />
  </QueryClientProvider>,
);

beforeEach(() => {
  // eslint-disable-next-line require-yield
  api.rejectionCoach.mockImplementation(async function* () { throw down(); });
  api.draftReview.mockImplementation(async function* () { yield 'Bond number is missing.'; throw down(); });
});

it('says AI is unavailable', async () => {
  show('rejection');
  expect(await screen.findByText('AI is unavailable right now.')).toBeInTheDocument();
  expect(screen.queryByText(/configured/)).not.toBeInTheDocument();
});

it('keeps the checks that arrived before the AI part failed', async () => {
  show('draft-review');
  expect(await screen.findByText('AI is unavailable right now.')).toBeInTheDocument();
  expect(screen.getByText('Bond number is missing.')).toBeInTheDocument();
});
