import { expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ScoreHistoryCard } from '../ScoreHistoryCard';

const { api } = vi.hoisted(() => ({ api: { scoreHistory: vi.fn() } }));
vi.mock('@/api/client', () => ({ complianceApi: api }));

it('counts what the checks found in words', async () => {
  const point = (status: string, score: number, critical: number, warning: number) => ({ at: '2026-10-30T12:00:00Z', status, score, message: null, breakdown: { critical, warning, info: 0 } });
  api.scoreHistory.mockResolvedValue({ filingId: 'f1', currentScore: 25, currentStatus: 'rejected', points: [point('draft', 88, 1, 2), point('submitted', 88, 1, 2), point('rejected', 25, 0, 0)], note: 'Note.' });
  const { container } = render(<QueryClientProvider client={new QueryClient()}><ScoreHistoryCard filingId="f1" /></QueryClientProvider>);
  expect((await screen.findAllByText('1 critical, 2 warnings'))[0]).toBeInTheDocument();
  expect(container.textContent).not.toMatch(/\u2014|1c|2w/);
});
