/** /admin CBP setup: S7P only on a CERT server, an explicit ISF filer choice, and entry number blocks. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { CbpSetupDialog } from '../CbpSetupDialog';
import { adminApi, type AdminOrganization } from '@/api/client';

vi.mock('@/api/client', () => ({ adminApi: { setCbpSetup: vi.fn(), listEntryBlocks: vi.fn(), createEntryBlock: vi.fn() } }));

const CBP = {
  gateway: 'NATIVE', filerCode: 'ABC', isfFilerModeDefault: 'SIGMA', airAmsOriginator: null,
  serviceCenterApprovedAt: '2026-12-01T00:00:00Z', serviceCenterApprovedBy: null, notes: null,
};
function open(cbp: object | null = {}, sigmaCodeAllowed = false) {
  const org = { id: 'o1', name: 'Acme', cbp: cbp && { ...CBP, ...cbp } } as unknown as AdminOrganization;
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <CbpSetupDialog org={org} onClose={vi.fn()} sigmaCodeAllowed={sigmaCodeAllowed} />
    </QueryClientProvider>,
  );
}
const save = () => screen.getByRole('button', { name: 'Save' });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(adminApi.setCbpSetup).mockResolvedValue({} as never);
  vi.mocked(adminApi.listEntryBlocks).mockResolvedValue({ data: [] });
  vi.mocked(adminApi.createEntryBlock).mockResolvedValue({ data: {} } as never);
});

describe('default ISF filer', () => {
  it('asks who files when the client has an approved code but ISFs still default to ours', async () => {
    open();
    expect(screen.getByText(/ISFs still go out under S7P/)).toBeInTheDocument();
    expect(save()).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'File under ABC' }));
    fireEvent.click(save());
    await waitFor(() => expect(adminApi.setCbpSetup).toHaveBeenCalledWith('o1', expect.objectContaining({ isfFilerModeDefault: 'CLIENT' })));
  });

  it('lets staff keep S7P on purpose', async () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Keep S7P' }));
    fireEvent.click(save());
    await waitFor(() => expect(adminApi.setCbpSetup).toHaveBeenCalledWith('o1', expect.objectContaining({ isfFilerModeDefault: 'SIGMA' })));
  });

  it.each([['no approval date', { serviceCenterApprovedAt: null }], ['no filer code', { filerCode: null }], ['the choice already made', { isfFilerModeDefault: 'CLIENT' }]])('does not ask with %s', (_name, cbp) => {
    open(cbp);
    expect(screen.queryByText(/ISFs still go out under S7P/)).not.toBeInTheDocument();
    expect(save()).toBeEnabled();
  });
});

describe('filer code S7P', () => {
  it('is refused on a normal server', () => {
    open({ filerCode: 'S7P' });
    expect(screen.getByText("S7P is Sigma's own filer code")).toBeInTheDocument();
    expect(save()).toBeDisabled();
  });

  it('is allowed, and marked as test only, on a server connected to CERT', () => {
    open({ filerCode: 'S7P' }, true);
    expect(screen.getByText(/CBP test system only/)).toBeInTheDocument();
    expect(save()).toBeEnabled();
  });
});

describe('entry number blocks', () => {
  const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

  it('adds a range under the saved filer code', async () => {
    open();
    type('First number', '1000');
    type('Last number', '1999');
    fireEvent.click(screen.getByRole('button', { name: 'Add block' }));
    await waitFor(() => expect(adminApi.createEntryBlock).toHaveBeenCalledWith('o1', { filerCode: 'ABC', rangeStart: 1000, rangeEnd: 1999 }));
  });

  it('shows why the server refused a range', async () => {
    vi.mocked(adminApi.createEntryBlock).mockRejectedValue(new Error('Range overlaps an existing ABC block'));
    open();
    type('First number', '1000');
    type('Last number', '1999');
    fireEvent.click(screen.getByRole('button', { name: 'Add block' }));
    expect(await screen.findByText(/Range overlaps/)).toBeInTheDocument();
  });

  it('waits for the filer code to be saved', () => {
    open(null);
    expect(screen.getByText(/Save the filer code first/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add block' })).not.toBeInTheDocument();
  });
});
