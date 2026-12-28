import { it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const api = vi.hoisted(() => ({ connection: vi.fn(), inbound: vi.fn(), inboundMessage: vi.fn(), transmissions: vi.fn(), unreadable: vi.fn(), reviewUnreadable: vi.fn() }));
vi.mock('@/api/client', () => ({ cbpTrafficApi: api }));

import { AdminCbpTrafficPage } from '../AdminCbpTrafficPage';

const MESSAGE = { id: 'm1', application: 'UC', userDataTag: null, receivedAt: '2026-12-25T10:00:00Z', dispatchedAt: '2026-12-25T10:01:00Z', matchedEntityType: null, matchedEntityId: null, transmissionId: null, parseError: null, reviewedAt: null };
function show(over: object, review: object | null = null, url = '/admin/cbp') {
  api.inbound.mockResolvedValue({ messages: [{ ...MESSAGE, ...over }] });
  api.inboundMessage.mockResolvedValue({ message: { ...MESSAGE, ...over, rawText: 'RAW', parsed: null, review } });
  render(<MemoryRouter initialEntries={[url]}><QueryClientProvider client={new QueryClient()}><AdminCbpTrafficPage /></QueryClientProvider></MemoryRouter>);
}
async function open(over: object, review: object | null = null) {
  show(over, review);
  fireEvent.click(await screen.findByRole('button', { name: /^Open the message/ }));
  await screen.findByText('RAW');
}
const button = () => screen.queryByRole('button', { name: 'Mark as reviewed' });

beforeEach(() => {
  api.connection.mockReturnValue(new Promise(() => {}));
});

it('offers to review a message that matches no filing', async () => {
  await open({});
  expect(button()).toBeInTheDocument();
});

it('opens the message an email links to', async () => {
  show({}, null, '/admin/cbp?message=m1');
  await screen.findByText('RAW');
  expect(api.inboundMessage).toHaveBeenCalledWith('m1');
});

it.each([
  ['belongs to a filing', { matchedEntityType: 'filing', matchedEntityId: 'f1' }],
  ['waits to be matched', { dispatchedAt: null }],
])('does not when it %s', async (_what, over) => {
  await open(over);
  expect(button()).not.toBeInTheDocument();
});

it('shows who reviewed a message and why, and marks it in the list', async () => {
  const at = '2026-12-25T11:00:00Z';
  await open({ reviewedAt: at }, { reason: 'Meant for another filer', by: 'staff@example.test', at });
  expect(button()).not.toBeInTheDocument();
  expect(screen.getByText('Meant for another filer')).toBeInTheDocument();
  expect(screen.getByText(/staff@example\.test/)).toBeInTheDocument();
  expect(screen.getAllByText(/^unmatched, reviewed$/)).toHaveLength(2);
});

it('shows a message that could not be read, from the link in the email, and settles it', async () => {
  api.unreadable.mockResolvedValue({ messages: [{ id: 'u1', mqMessageId: 'ABCD', reasonCode: 2119, ccsid: 37, firstSeenAt: '2026-12-25T10:00:00Z', size: 3, text: 'xyz' }] });
  api.reviewUnreadable.mockResolvedValue({ ok: true });
  show({}, null, '/admin/cbp?tab=unreadable');
  expect(await screen.findByText('xyz')).toBeInTheDocument();
  expect(button()).toBeDisabled();
  fireEvent.change(screen.getByLabelText('What is it about, and what did you do?'), { target: { value: 'CBP says it was not for us' } });
  fireEvent.click(button()!);
  await waitFor(() => expect(api.reviewUnreadable).toHaveBeenCalledWith('u1', 'CBP says it was not for us'));
});

it('does not say that everything could be read when the list did not load', async () => {
  api.unreadable.mockRejectedValue(new Error('down'));
  render(<MemoryRouter initialEntries={['/admin/cbp?tab=unreadable']}><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><AdminCbpTrafficPage /></QueryClientProvider></MemoryRouter>);
  expect(await screen.findByRole('alert')).toHaveTextContent('could not be loaded');
});
