import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, expect, it, vi } from 'vitest';
import type { BondPermission as Permission } from '@/api/client';
import { BondPermission } from './BondPermission';

const api = vi.hoisted(() => ({ name: 'permission', cacheKey: () => ['inbond'], add: vi.fn(), update: vi.fn(), remove: vi.fn(), addFile: vi.fn(), file: vi.fn(), removeFile: vi.fn() }));
const user = vi.hoisted(() => ({ role: 'admin' }));
vi.mock('@/api/client', () => ({ bondPermissionApi: api }));
vi.mock('@/hooks/useAuth', () => ({ useCurrentUser: () => ({ data: user }) }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

const GIVEN: Permission = { id: 'p1', version: 3, status: 'valid', own: false, givenBy: 'Ann Owner', givenOn: '2026-03-01', expiresOn: null, files: [{ id: 'd1', fileName: 'letter.pdf', size: 10, revocation: false }] };
const show = (permission: React.ComponentProps<typeof BondPermission>['permission'], over = false, carrierId: string | undefined = '12-3456789', sent = false) => {
  const client = new QueryClient();
  const reread = vi.spyOn(client, 'invalidateQueries');
  render(<QueryClientProvider client={client}><BondPermission filingId="f1" carrierId={carrierId} permission={permission} over={over} sent={sent} /></QueryClientProvider>);
  return reread;
};
const region = () => screen.queryByRole('region', { name: 'Permission to use the bond' });
const button = (name: string) => screen.queryByRole('button', { name });
const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
beforeEach(() => { vi.clearAllMocks(); user.role = 'admin'; });

it('warns when there is none, and says that it can still be sent', () => {
  show({ status: 'none' });
  expect(region()).toHaveTextContent('No permission on file to use this bond');
  expect(region()).toHaveTextContent('Bonded carrier 12-3456789');
  expect(region()).toHaveTextContent('You can still send this in-bond.');
});

it('does not speak of sending once CBP has the in-bond', () => {
  show({ status: 'none' }, false, undefined, true);
  expect(region()).toHaveTextContent('you need its written permission.');
  expect(region()).not.toHaveTextContent('still send');
});

it.each([
  [GIVEN, 'Given by Ann Owner on Mar 1, 2026. No end date.'],
  [{ ...GIVEN, expiresOn: '2027-02-01' }, 'Valid until Feb 1, 2027.'],
  [{ ...GIVEN, status: 'expired', expiresOn: '2026-12-01' }, 'has ended'],
  [{ ...GIVEN, status: 'own', own: true, givenBy: null, givenOn: null }, 'your own bond'],
] as Array<[Permission, string]>)('says how it stands: %#', (permission, words) => {
  show(permission);
  expect(region()).toHaveTextContent(words);
});

it('stays away without a bonded carrier, and once nobody has to ask any more', () => {
  show(null);
  show({ status: 'none' }, false, '');
  show({ status: 'none' }, true);
  expect(region()).toBeNull();
});

it('saves a new one for the carrier on the screen, then its document', async () => {
  api.add.mockResolvedValue({ ...GIVEN, files: [] });
  api.addFile.mockResolvedValue(GIVEN);
  const reread = show({ status: 'none' });
  fireEvent.click(button('Add permission')!);
  type(/^Given by/, 'Ann Owner');
  type(/^Date given/, '2026-03-01');
  const file = new File(['%PDF'], 'letter.pdf', { type: 'application/pdf' });
  fireEvent.change(screen.getByLabelText('Signed document'), { target: { files: [file] } });
  fireEvent.click(button('Save')!);
  await waitFor(() => expect(api.addFile).toHaveBeenCalledWith('f1', 'p1', file));
  expect(api.add.mock.calls[0][3]).toEqual({ own: false, givenBy: 'Ann Owner', givenOn: '2026-03-01', expiresOn: '', carrierId: '12-3456789' });
  expect(reread).toHaveBeenCalledWith({ queryKey: ['inbond'] });
});

it('lets a refused file be chosen again, also once the page shows the saved details', async () => {
  api.add.mockResolvedValue({ ...GIVEN, files: [] });
  api.update.mockResolvedValue({ ...GIVEN, files: [] });
  api.addFile.mockRejectedValueOnce(Object.assign(new Error(), { body: { error: 'This file is over the 10 MB limit.' } })).mockResolvedValue(GIVEN);
  const page = (permission: React.ComponentProps<typeof BondPermission>['permission']) => <QueryClientProvider client={new QueryClient()}><BondPermission filingId="f1" carrierId="12-3456789" permission={permission} /></QueryClientProvider>;
  const { rerender } = render(page({ status: 'none' }));
  fireEvent.click(button('Add permission')!);
  const pick = (name: string) => fireEvent.change(screen.getByLabelText('Signed document'), { target: { files: [new File(['%PDF'], name)] } });
  pick('big.pdf');
  fireEvent.click(button('Save')!);
  expect(await screen.findByText(/over the 10 MB limit/)).toBeInTheDocument();
  rerender(page({ ...GIVEN, files: [] }));
  pick('small.pdf');
  fireEvent.click(button('Save')!);
  await waitFor(() => expect(api.addFile.mock.lastCall![2].name).toBe('small.pdf'));
});

it('asks nothing more for an own bond, and forgets what was entered', async () => {
  api.add.mockResolvedValue({ ...GIVEN, status: 'own', own: true });
  show({ status: 'none' });
  fireEvent.click(button('Add permission')!);
  fireEvent.change(screen.getByLabelText('Signed document'), { target: { files: [new File(['%PDF'], 'letter.pdf')] } });
  type(/^Whose bond/, 'own');
  expect(screen.queryByLabelText(/^Given by/)).toBeNull();
  fireEvent.click(button('Save')!);
  await waitFor(() => expect(api.add.mock.calls[0][3]).toMatchObject({ own: true }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(api.addFile).not.toHaveBeenCalled();
});

it('lets a viewer read only, and an operator not remove', () => {
  user.role = 'viewer';
  show(GIVEN);
  expect(region()).toHaveTextContent('letter.pdf');
  expect(screen.queryAllByRole('button')).toEqual([]);
});
it('lets an operator edit but not remove', () => {
  user.role = 'operator';
  show(GIVEN);
  expect(button('Edit permission')).toBeInTheDocument();
  expect(button('Remove permission')).toBeNull();
});
