import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ClientPicker } from '../ClientPicker';

const toastError = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({ toast: { error: toastError } }));
let features: object = { clientFiles: true };
vi.mock('@/hooks/useAuth', () => ({ useCurrentUser: () => ({ data: { role: 'operator', features } }) }));
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
Element.prototype.scrollIntoView = () => {};

const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const client = (id: string, name: string, numbers: string[]) => ({ id, name, numbers: numbers.map((number, i) => ({ id: `${id}${i}`, number, isMain: i === 0, nameOnFile: null })), contacts: [] });
const clients: Record<string, ReturnType<typeof client>> = { a: client('a', 'Acme Imports', ['12-3456789', '12-3456789AB']), b: client('b', 'Other Co', ['98-7654321']) };
let active = 2;
let broken = false;
let hold: Promise<void> | null = null;
const fetched = vi.fn(async (url: string, init?: RequestInit) => {
  if (url.endsWith('/search')) return answer({ data: Object.values(clients).filter((c) => c.name.includes(JSON.parse(init!.body as string).search ?? '')).map((c) => ({ id: c.id, name: c.name, number: c.numbers[0].number })), counts: { active, archived: 0 }, pagination: { page: 1, pageSize: 25, total: 2, totalPages: 1 } });
  const [, id, what] = /clients\/(\w+)(\/bonds)?$/.exec(url)!;
  if (hold && id === 'a') await hold;
  if (broken) return answer({ error: 'x' }, 500);
  if (!clients[id]) return answer({ error: 'x' }, 404);
  return answer(what ? { bonds: [] } : { client: clients[id] });
});
const onChoose = vi.fn();
beforeEach(() => { features = { clientFiles: true }; active = 2; broken = false; hold = null; onChoose.mockReset(); fetched.mockClear(); vi.stubGlobal('fetch', fetched); });

const qc = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
const ui = (props: object, q: QueryClient) => <QueryClientProvider client={q}><ClientPicker clientId={null} number="" onChoose={onChoose} {...props} /></QueryClientProvider>;
const show = (props: object = {}) => { const q = qc(); const r = render(ui(props, q)); return (next: object) => r.rerender(ui(next, q)); };
const pick = async (name: string) => { fireEvent.click(await screen.findByRole('combobox', { name: 'Client' })); fireEvent.click(await screen.findByRole('option', { name: new RegExp(name) })); };

describe('choosing a client', () => {
  it('hands its file to the form, and says what was filled in and what was left', async () => {
    onChoose.mockReturnValue({ filled: ['importer', 'consignee'], kept: ['bond'], emptied: ['payment type'], left: ['state'] });
    show();
    await pick('Acme Imports');
    await waitFor(() => expect(onChoose).toHaveBeenCalledWith({ client: clients.a, bonds: [] }, null, undefined));
    expect(await screen.findByText(/Filled in from the client's file: importer, consignee\. Left as it was, though the file says something else: bond\. Emptied, because this client's file has none: payment type\. Left out, because CBP cannot take it as it is on file: state\./)).toBeTruthy();
  });

  it('brings the client chosen before along, so its values can go', async () => {
    show({ clientId: 'a', number: '12-3456789' });
    await screen.findByText('Acme Imports');
    await pick('Other Co');
    await waitFor(() => expect(onChoose).toHaveBeenCalledWith({ client: clients.b, bonds: [] }, { client: clients.a, bonds: [] }, undefined));
  });

  it('takes the first one found with Enter', async () => {
    show();
    fireEvent.click(await screen.findByRole('combobox', { name: 'Client' }));
    await screen.findByRole('option', { name: /Acme/ });
    const box = screen.getByPlaceholderText('Name or importer number');
    fireEvent.change(box, { target: { value: 'Other' } });
    await waitFor(() => expect(screen.queryByRole('option', { name: /Acme/ })).toBeNull());
    expect(screen.getByRole('option', { name: /Other/ }).getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(onChoose.mock.calls[0]?.[0].client.id).toBe('b'));
  });

  it('writes nothing when it could not be loaded', async () => {
    show();
    await screen.findByRole('combobox', { name: 'Client' });
    broken = true;
    await pick('Acme Imports');
    expect(await screen.findByText(/could not load this client\. Nothing was changed/)).toBeTruthy();
    expect(onChoose).not.toHaveBeenCalled();
  });

  it('counts only the last choice, and none after Remove', async () => {
    let go = () => {};
    hold = new Promise((r) => { go = r; });
    show();
    await pick('Acme Imports');
    await pick('Other Co');
    await waitFor(() => expect(onChoose).toHaveBeenCalledTimes(1));
    await act(async () => { go(); await new Promise((r) => setTimeout(r, 20)); });
    expect(onChoose).toHaveBeenCalledTimes(1);
    expect(onChoose.mock.calls[0][0].client.id).toBe('b');
  });
});

describe('leaving or typing too fast', () => {
  it('says that a client was not chosen when the step is left before it loaded', async () => {
    hold = new Promise(() => {});
    const { unmount } = render(ui({}, qc()));
    await pick('Acme Imports');
    unmount();
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining('The client was not chosen'));
  });

  it('Enter right after typing does not take a row of the search before', async () => {
    show();
    fireEvent.click(await screen.findByRole('combobox', { name: 'Client' }));
    await screen.findByRole('option', { name: /Acme/ });
    const box = screen.getByPlaceholderText('Name or importer number');
    fireEvent.change(box, { target: { value: 'Other' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(screen.queryByRole('option', { name: /Acme/ })).toBeNull());
    expect(onChoose).not.toHaveBeenCalled();
  });

  it('writes nothing when the client chosen before cannot be loaded: what it filled in would stay', async () => {
    show({ clientId: 'gone', number: '12-3456789' });
    await pick('Other Co');
    expect(await screen.findByText(/could not load this client\. Nothing was changed/)).toBeTruthy();
    expect(onChoose).not.toHaveBeenCalled();
  });
});

describe('a chosen client', () => {
  it('that was removed is still replaced by the next one', async () => {
    const again = show({ clientId: 'a', number: '12-3456789' });
    await screen.findByText('Acme Imports');
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    again({ clientId: null, number: '12-3456789' });
    expect(document.activeElement).toBe(screen.getByRole('combobox', { name: 'Client' }));
    await pick('Other Co');
    await waitFor(() => expect(onChoose).toHaveBeenLastCalledWith({ client: clients.b, bonds: [] }, { client: clients.a, bonds: [] }, undefined));
  });

  it('can be removed, which leaves the form as it is', async () => {
    show({ clientId: 'a', number: '12-3456789' });
    await screen.findByText('Acme Imports');
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(onChoose).toHaveBeenCalledWith(null, { client: clients.a, bonds: [] });
  });

  it('offers its other numbers', async () => {
    show({ clientId: 'a', number: '12-3456789' });
    fireEvent.click(await screen.findByRole('button', { name: 'use 12-3456789AB' }));
    await waitFor(() => expect(onChoose).toHaveBeenCalledWith(expect.anything(), null, 'a1'));
    expect(screen.queryByText(/is not on Acme Imports's file/)).toBeNull();
  });

  it('says so when the filing is under a number that is not on its file', async () => {
    const again = show({ clientId: 'a', number: '55-5555555' });
    expect(await screen.findByText(/The importer number on this filing is not on Acme Imports's file/)).toBeTruthy();
    // Not while it is still being typed.
    again({ clientId: 'a', number: '55-55' });
    expect(screen.queryByText(/is not on Acme Imports's file/)).toBeNull();
  });
});

describe('is not there', () => {
  it('while client files are off, or when there are no clients', async () => {
    features = {};
    show();
    expect(fetched).not.toHaveBeenCalled();
    features = { clientFiles: true }; active = 0;
    show();
    await waitFor(() => expect(fetched).toHaveBeenCalled());
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.queryByRole('combobox')).toBeNull();
  });
});
