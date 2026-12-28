import { it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const api = vi.hoisted(() => ({ review: vi.fn() }));
vi.mock('@/api/client', () => ({ cbpTrafficApi: api }));

import { ReviewMessageForm } from '../ReviewMessageForm';

const button = () => screen.getByRole('button', { name: 'Mark as reviewed' });
const say = (value: string) => fireEvent.change(screen.getByLabelText('What is it about, and what did you do?'), { target: { value } });

beforeEach(() => {
  api.review.mockReset().mockResolvedValue({ ok: true });
  render(<QueryClientProvider client={new QueryClient()}><ReviewMessageForm messageId="m1" /></QueryClientProvider>);
});

it('needs a reason, and sends it', async () => {
  expect(button()).toBeDisabled();
  say('          ');
  expect(button()).toBeDisabled();
  say('Meant for another filer');
  fireEvent.click(button());
  await waitFor(() => expect(api.review).toHaveBeenCalledWith('m1', 'Meant for another filer'));
});

it('shows why it was refused, and keeps what was typed', async () => {
  api.review.mockRejectedValue(Object.assign(new Error('409'), { body: { error: 'This message is reviewed already.' } }));
  say('Meant for another filer');
  fireEvent.click(button());
  expect(await screen.findByRole('alert')).toHaveTextContent('This message is reviewed already.');
  expect(screen.getByDisplayValue('Meant for another filer')).toBeInTheDocument();
});
