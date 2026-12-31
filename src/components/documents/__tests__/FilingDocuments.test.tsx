import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { FilingDocument, FilingDocuments as Listed } from '@/types/documents';
import { FilingDocuments } from '../FilingDocuments';

const api = vi.hoisted(() => ({ list: vi.fn(), add: vi.fn(), file: vi.fn(), remove: vi.fn(), replaced: vi.fn() }));
const auth = vi.hoisted(() => ({ role: 'operator' }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('@/api/client', () => ({ documentsApi: api }));
vi.mock('@/hooks/useAuth', () => ({ useCurrentUser: () => ({ data: { role: auth.role } }) }));
vi.mock('sonner', () => ({ toast }));
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

const doc = (over: Partial<FilingDocument> = {}): FilingDocument => ({
  id: 'd1', fileName: 'invoice.pdf', fileType: 'application/pdf', fileSizeBytes: 2048, documentType: 'commercial_invoice', createdAt: '2026-12-03T17:00:00Z',
  uploadedBy: { firstName: 'Ann', lastName: 'Broker', email: 'a@example.test' }, on: { kind: 'abi_document', id: 'e1' }, replaced: null, ...over,
});
const listed = (over: Partial<Listed> = {}): Listed => ({ sent: false, keepUntil: null, data: [doc()], ...over });
const show = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><FilingDocuments kind="abi_document" id="e1" /></MemoryRouter></QueryClientProvider>,
);
const refuse = (status: number, error: string) => Object.assign(new Error(error), { status, body: { error } });
beforeEach(() => { vi.clearAllMocks(); auth.role = 'operator'; api.list.mockResolvedValue(listed()); });

it('before the send, a document can be removed', async () => {
  api.remove.mockResolvedValue({});
  show();
  fireEvent.click(await screen.findByRole('button', { name: 'Remove invoice.pdf' }));
  expect(screen.queryByText(/Keep them until/)).toBeNull();
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  expect(api.remove).toHaveBeenCalledWith('abi_document', 'e1', 'd1');
  expect(api.list).toHaveBeenCalledTimes(2);
});

it('sent while the page was open: the refusal is said, and the list is read again', async () => {
  api.remove.mockRejectedValue(refuse(409, 'This filing was sent'));
  show();
  fireEvent.click(await screen.findByRole('button', { name: 'Remove invoice.pdf' }));
  api.list.mockResolvedValue(listed({ sent: true }));
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove' }));
  expect(await screen.findByRole('button', { name: 'Mark invoice.pdf as replaced' })).toBeTruthy();
  expect(toast.error).toHaveBeenCalledWith('This filing was sent');
});

it('after the send: until when to keep them, and marking one as replaced with a reason', async () => {
  api.list.mockResolvedValue(listed({ sent: true, keepUntil: { on: '2031-12-31', from: 'entry' }, data: [doc(), doc({ id: 'd2', fileName: 'old.pdf', replaced: { at: '2026-12-04T17:00:00Z', reason: 'Wrong seller' } })] }));
  api.replaced.mockResolvedValue({});
  show();
  expect(await screen.findByText('Keep them until at least Dec 31, 2031, five years from the entry.')).toBeTruthy();
  expect(screen.getByText('1 replaced')).toBeTruthy();
  expect(screen.getByText('Replaced Dec 4, 2026: Wrong seller')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /^Remove/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Mark invoice.pdf as replaced' }));
  const dialog = within(screen.getByRole('dialog'));
  fireEvent.click(dialog.getByRole('button', { name: 'Mark as replaced' }));
  expect(dialog.getByRole('alert').textContent).toBe('Say why it is replaced.');
  expect(api.replaced).not.toHaveBeenCalled();
  fireEvent.change(dialog.getByRole('textbox'), { target: { value: 'Corrected invoice' } });
  fireEvent.click(dialog.getByRole('button', { name: 'Mark as replaced' }));
  await waitFor(() => expect(api.replaced).toHaveBeenCalledWith('abi_document', 'e1', 'd1', 'Corrected invoice'));
});

it('those of the ISF are shown apart and fetched from there', async () => {
  api.list.mockResolvedValue(listed({ data: [doc({ on: { kind: 'filing', id: 'f1' } })] }));
  api.file.mockRejectedValue(refuse(404, 'The file is missing.'));
  show();
  expect((await screen.findByRole('link', { name: 'ISF of this entry' })).getAttribute('href')).toBe('/shipments/f1');
  expect(screen.queryByRole('button', { name: /^Remove/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Download invoice.pdf' }));
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('The file is missing.'));
  expect(api.file).toHaveBeenCalledWith('filing', 'f1', 'd1');
});

describe('adding', () => {
  const choose = async (...files: File[]) => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Add documents' }));
    fireEvent.change(screen.getByLabelText('Files'), { target: { files } });
  };
  const file = (name: string, size = 3) => Object.defineProperty(new File(['abc'], name), 'size', { value: size });
  const submit = () => fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Add' }));

  it('asks what each file is, and sends them together', async () => {
    api.add.mockResolvedValue({ count: 2 });
    const [a, b] = [file('a.pdf'), file('b.pdf')];
    await choose(a, b);
    fireEvent.change(screen.getByLabelText('a.pdf'), { target: { value: 'packing_list' } });
    submit();
    expect(screen.getByRole('alert').textContent).toBe('Say what each file is.');
    fireEvent.change(screen.getByLabelText('b.pdf'), { target: { value: 'bol' } });
    submit();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.add).toHaveBeenCalledWith('abi_document', 'e1', [{ file: a, type: 'packing_list' }, { file: b, type: 'bol' }]);
  });

  it.each([['too big', [file('big.pdf', 11 * 1024 * 1024)], 'big.pdf is over the 10 MB limit.'], ['too many', Array.from({ length: 6 }, (_, i) => file(`${i}.pdf`)), 'Add up to 5 files at once.']])('%s is said before anything is sent', async (_what, files, says) => {
    await choose(...files);
    submit();
    expect(screen.getByRole('alert').textContent).toBe(says);
    expect(api.add).not.toHaveBeenCalled();
  });
});

it('a viewer reads and downloads, and changes nothing', async () => {
  auth.role = 'viewer';
  show();
  expect(await screen.findByRole('button', { name: 'Download invoice.pdf' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Add|Remove|replaced/ })).toBeNull();
});
