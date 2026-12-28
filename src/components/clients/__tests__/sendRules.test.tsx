import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SendRulesDialog } from '../SendRulesDialog';

const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
// A checkbox in a form measures itself; jsdom cannot.
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
const fetched = vi.fn();
const onClose = vi.fn();
beforeEach(() => {
  fetched.mockReset(); onClose.mockReset(); vi.stubGlobal('fetch', fetched);
});
const open = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><SendRulesDialog onClose={onClose} /></QueryClientProvider>);
const box = (name: string) => screen.getByRole('checkbox', { name }) as HTMLButtonElement;
const save = () => screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;

describe('the sending rules', () => {
  it('show what is saved, and save what was changed', async () => {
    fetched.mockResolvedValueOnce(answer(200, { stops: ['BOND'] })).mockResolvedValueOnce(answer(200, { stops: ['POWER'] }));
    open();
    await waitFor(() => expect(box('No active continuous bond').getAttribute('aria-checked')).toBe('true'));
    fireEvent.click(box('No active continuous bond'));
    fireEvent.click(box('No valid power of attorney'));
    fireEvent.click(save());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(JSON.parse(fetched.mock.calls[1][1].body)).toEqual({ stops: ['POWER'] });
  });

  it('cannot be saved before they are loaded, and say when that failed', async () => {
    fetched.mockResolvedValueOnce(answer(500, { error: 'x' }));
    open();
    fireEvent.click(save());
    expect(await screen.findByText(/could not load your rules/)).toBeTruthy();
    expect(screen.getByText(/not loaded yet/)).toBeTruthy();
    expect(fetched).toHaveBeenCalledTimes(1);
  });

  it('stay open when saving failed', async () => {
    fetched.mockResolvedValueOnce(answer(200, { stops: [] })).mockResolvedValueOnce(answer(403, { error: 'You cannot change this.' }));
    open();
    await waitFor(() => expect(box('No valid power of attorney').disabled).toBe(false));
    fireEvent.click(save());
    expect(await screen.findByText('You cannot change this.')).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });
});
