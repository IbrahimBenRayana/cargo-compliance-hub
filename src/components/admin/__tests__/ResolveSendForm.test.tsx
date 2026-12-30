import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const api = vi.hoisted(() => ({ resolve: vi.fn(), inboundMessage: vi.fn() }));
vi.mock('@/api/client', () => ({ cbpTrafficApi: api }));

import { ResolveSendForm } from '../ResolveSendForm';

const refused = (body: object) => Object.assign(new Error('refused'), { status: 409, body });
const settle = () => screen.getByRole('button', { name: 'Settle this send' });

function fill(choice: string) {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ResolveSendForm transmissionId="t1" /></QueryClientProvider>);
  fireEvent.click(screen.getByRole('radio', { name: choice }));
  fireEvent.change(screen.getByLabelText('Where did you check?'), { target: { value: 'ACE Portal' } });
  fireEvent.change(screen.getByLabelText('What did you find?'), { target: { value: 'No record of this ISF' } });
}

// Radix measures its controls; jsdom cannot.
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

beforeEach(() => {
  vi.clearAllMocks();
  api.resolve.mockResolvedValue({ status: 'NOT_RECEIVED' });
  api.inboundMessage.mockResolvedValue({ message: { rawText: 'RAW CBP TEXT' } });
});

describe('ResolveSendForm', () => {
  it('cannot be sent without a choice, a place and a reason', () => {
    fill('CBP does not have it');
    expect(settle()).toBeEnabled();
    fireEvent.change(screen.getByLabelText('What did you find?'), { target: { value: 'ok' } });
    expect(settle()).toBeDisabled();
  });

  it('warns that a wrong "does not have it" means a double filing', () => {
    fill('CBP has it');
    expect(screen.getByRole('radio', { name: 'CBP does not have it' })).toHaveAccessibleDescription(/double filing/);
  });

  it('for a release that may be rejected, only offers what the server takes', async () => {
    render(<QueryClientProvider client={new QueryClient()}><ResolveSendForm transmissionId="t1" mayBeRejected /></QueryClientProvider>);
    expect(screen.queryByRole('radio')).toBeNull();
    fireEvent.change(screen.getByLabelText('Where did you check?'), { target: { value: 'ACE Portal' } });
    fireEvent.change(screen.getByLabelText('What did you find?'), { target: { value: 'Rejected, not on file' } });
    fireEvent.click(settle());
    await waitFor(() => expect(api.resolve).toHaveBeenCalledWith('t1', expect.objectContaining({ outcome: 'NOT_RECEIVED' })));
  });

  it('sends the decision', async () => {
    fill('CBP does not have it');
    fireEvent.click(settle());
    await waitFor(() => expect(api.resolve).toHaveBeenCalledWith('t1', { outcome: 'NOT_RECEIVED', reason: 'No record of this ISF', checkedWhere: 'ACE Portal', reviewed: [] }));
  });

  it('shows the messages to read, and waits until they are', async () => {
    api.resolve.mockRejectedValueOnce(refused({ code: 'REVIEW_MESSAGES', error: 'Read them before you decide.', messages: [{ id: 'm1', application: 'SN', receivedAt: '2026-12-25T10:00:00Z' }] }));
    fill('CBP does not have it');
    fireEvent.click(settle());
    expect(await screen.findByText('RAW CBP TEXT')).toBeInTheDocument();
    expect(settle()).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: /I read these messages/ }));
    fireEvent.click(settle());
    await waitFor(() => expect(api.resolve).toHaveBeenLastCalledWith('t1', expect.objectContaining({ reviewed: ['m1'] })));
  });

  it('cannot confirm a message that did not load', async () => {
    api.inboundMessage.mockRejectedValueOnce(new Error('down'));
    api.resolve.mockRejectedValueOnce(refused({ code: 'REVIEW_MESSAGES', error: 'Read them before you decide.', messages: [{ id: 'm1', application: 'SN', receivedAt: '2026-12-25T10:00:00Z' }] }));
    fill('CBP does not have it');
    fireEvent.click(settle());
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }, { timeout: 3000 }));
    expect(screen.getByRole('checkbox', { name: /I read these messages/ })).toBeDisabled();
    expect(await screen.findByText('RAW CBP TEXT')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /I read these messages/ })).toBeEnabled();
  });

  it('offers no way past an answer CBP already gave', async () => {
    api.resolve.mockRejectedValueOnce(refused({ code: 'CBP_ANSWERED', error: 'We hold a CBP message about this send.', messages: [{ id: 'm1', application: 'SN', receivedAt: '2026-12-25T10:00:00Z' }] }));
    fill('CBP does not have it');
    fireEvent.click(settle());
    expect(await screen.findByRole('alert')).toHaveTextContent('We hold a CBP message about this send.');
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });
});
