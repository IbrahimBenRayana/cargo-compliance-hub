/** Submission logs: native sends read like the rest of the app, and nothing names an address or a vendor. */
import { beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import SubmissionLogs from '../SubmissionLogs';

const { list } = vi.hoisted(() => ({ list: vi.fn() }));
vi.mock('@/api/client', () => ({ submissionLogsApi: { list } }));

const isf = {
  id: 't1', createdAt: '2026-12-20T12:00:00Z',
  cbp: {
    what: 'ISF add', reference: 'ABCD0001', href: '/shipments/f1', filerCode: 'QA1', environment: 'CERT', status: 'REJECTED', overdue: false,
    respondedAt: '2026-12-20T12:00:12Z', tookMs: 12_000, problem: null,
    answers: [{ id: 'm1', receivedAt: '2026-12-20T12:00:12Z', verdict: 'REJECTED', narrative: null, conditions: [{ code: 'S75', narrative: 'BOND NOT ON FILE', explanation: 'No bond was found.', blocking: true }] }],
  },
};
const duty = { id: 'l1', orgId: 'o1', method: 'POST', url: '/api/duty-calculation-tool', responseStatus: 200, responseBody: { ok: true }, requestPayload: { a: 1 }, latencyMs: 640, createdAt: '2026-12-20T11:00:00Z' };

const paper = (id: string, documentState: string, status = 'ACCEPTED') => ({ id, createdAt: '2026-12-20T10:00:00Z', cbp: { ...isf.cbp, what: `Document ${id}`, reference: null, href: null, status, documentState, answers: [] } });
const papers = [paper('p1', 'RECEIVED'), paper('p2', 'REJECTED'), paper('p3', 'ACCEPTED'), paper('p4', 'REFUSED', 'REJECTED'), paper('p5', 'WAITING', 'SENT')];

beforeEach(() => {
  list.mockResolvedValue({ data: [isf, duty, ...papers], pagination: { total: 2 } });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><SubmissionLogs /></MemoryRouter>
    </QueryClientProvider>,
  );
});

it('shows what was sent to CBP, under which filer, the result and the time it took', async () => {
  const what = await screen.findByRole('button', { name: 'ISF add' });
  const row = what.closest('tr')!;
  expect(row).toHaveTextContent('Rejected by CBP');
  expect(row).toHaveTextContent('QA1');
  expect(row).toHaveTextContent('12 s');
  expect(screen.getByRole('link', { name: 'ABCD0001' })).toHaveAttribute('href', '/shipments/f1');
});

it.each([['p1', 'Received by CBP'], ['p2', 'Rejected by CBP'], ['p3', 'Accepted by CBP'], ['p4', 'Refused by CBP'], ['p5', 'Sent, waiting for CBP']])('says of document %s what CBP said of it: %s', async (id, words) => {
  expect((await screen.findByRole('button', { name: `Document ${id}` })).closest('tr')).toHaveTextContent(words);
});

it('opens to CBP’s own words', async () => {
  fireEvent.click(await screen.findByRole('button', { name: 'ISF add' }));
  expect(screen.getByText('BOND NOT ON FILE')).toBeInTheDocument();
  expect(screen.getByText('No bond was found.')).toBeInTheDocument();
  expect(screen.getByText(/CBP test system/)).toBeInTheDocument();
});

it('describes other calls in words, without their address', async () => {
  fireEvent.click(await screen.findByRole('button', { name: 'Duty calculation' }));
  expect(screen.queryByText(/\/api\//)).not.toBeInTheDocument();
});
