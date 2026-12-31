import { beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const api = vi.hoisted(() => ({ list: vi.fn(), preview: vi.fn(), send: vi.fn() }));
vi.mock('@/api/client', () => ({ disCertApi: api }));

import DisCertPage from '../DisCertPage';
import { sentWords } from '@/lib/disWords';

const tests = [
  { id: 'invoice-pdf', title: '1. Invoice', expected: 'CBP receives it', needs: ['entry'] },
  { id: 'withdraw', title: '6. Withdraw a document', expected: 'CBP receives it', needs: ['earlier'] },
];
const SENT = { id: 's1', test: 'invoice-pdf', fileName: 'INVOICE-1.pdf', label: 'COMMERCIAL_INVOICE', action: 'ADD', state: 'RECEIVED', cbpTexts: [], createdAt: '2026-12-31T10:00:00Z', about: 'S7P12345678', sendStatus: 'ACCEPTED', lastError: null, xml: '<a><b/></a>', answers: [] };
const show = (over: object = {}) => {
  api.list.mockResolvedValue({ tests, cannotSend: null, sent: [], ...over });
  render(<QueryClientProvider client={new QueryClient()}><DisCertPage /></QueryClientProvider>);
};
const look = async () => {
  fireEvent.change(await screen.findByLabelText('Entry number'), { target: { value: 'S7P-1234567-8' } });
  fireEvent.click(screen.getByRole('button', { name: 'Show the message' }));
  await screen.findByLabelText('XML');
};
const sendButton = () => screen.queryByRole('button', { name: /Send to CBP/ });

beforeEach(() => {
  vi.clearAllMocks();
  api.preview.mockResolvedValue({ xml: '<DIS:a><DIS:b>1</DIS:b></DIS:a>', fileName: 'INVOICE-2.pdf', file: { bytes: 900, sha256: 'x' }, messageBytes: 2000 });
  api.send.mockResolvedValue({ submissionId: 's2', status: 'SENT' });
});

it('sends only a message that was looked at, and not after a change to it', async () => {
  show();
  await screen.findByLabelText('Entry number');
  expect(sendButton()).toBeNull();
  await look();
  fireEvent.change(screen.getByLabelText('Entry number'), { target: { value: 'S7P-7654321-0' } });
  expect(sendButton()).toBeNull();
  await look();
  fireEvent.click(sendButton()!);
  await waitFor(() => expect(api.send).toHaveBeenCalledTimes(1));
  expect(api.send.mock.calls[0][0]).toEqual({ test: 'invoice-pdf', entryNumber: 'S7P-1234567-8' });
  await waitFor(() => expect(sendButton()).toBeNull());
});

it('shows messages but sends none while sending is off, and says why', async () => {
  show({ cannotSend: 'Sending is off until CBP is ready.' });
  await look();
  expect(sendButton()).toBeDisabled();
  expect(sendButton()).toHaveAccessibleDescription('Sending is off until CBP is ready.');
});

it('says what is wrong with a test', async () => {
  api.preview.mockRejectedValue(Object.assign(new Error(), { body: { error: 'CBP would refuse this message.', issues: [{ field: 'transaction.number', message: 'must be 8 digits' }] } }));
  show();
  fireEvent.change(await screen.findByLabelText('Entry number'), { target: { value: 'X' } });
  fireEvent.click(screen.getByRole('button', { name: 'Show the message' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('CBP would refuse this message.transaction.number: must be 8 digits');
});

it('lists what was sent, and says when it is switched off', async () => {
  show({ sent: [SENT] });
  expect(await screen.findByText('CBP received it. This is not an approval')).toBeInTheDocument();
  api.list.mockRejectedValue(Object.assign(new Error(), { status: 404 }));
  render(<QueryClientProvider client={new QueryClient()}><DisCertPage /></QueryClientProvider>);
  expect(await screen.findByRole('alert')).toHaveTextContent('switched off');
});

it.each([
  ['WAITING', 'SENT', [], 'Sent, waiting for CBP'],
  ['WAITING', 'UNKNOWN', [], 'We are checking whether CBP has it. Do not send it again'],
  ['WAITING', 'CONDITIONAL', [], "CBP's answer is unclear, or its answers contradict each other. Read its messages"],
  ['RECEIVED', 'CONDITIONAL', [], "CBP's answer is unclear, or its answers contradict each other. Read its messages"],
  ['WAITING', 'QUEUED', [], 'Being sent'],
  ['WAITING', 'NOT_RECEIVED', [], 'CBP did not get it'],
  ['WAITING', 'FAILED', [], 'CBP did not get it'],
  ['REFUSED', 'REJECTED', ['Label not known'], 'CBP refused it: Label not known'],
  ['REJECTED', 'ACCEPTED', ['Not legible'], 'CBP rejected it: Not legible'],
] as const)('%s and %s reads right', (state, sendStatus, cbpTexts, words) => {
  expect(sentWords({ state, sendStatus, cbpTexts: [...cbpTexts], answers: [] })).toBe(words);
});

it('does not say that CBP did not get what it answered', () => {
  expect(sentWords({ state: 'WAITING', sendStatus: 'NOT_RECEIVED', cbpTexts: [], answers: [{ id: 'a', receivedAt: '', rawText: '' }] })).toMatch(/do not send it again/);
});
