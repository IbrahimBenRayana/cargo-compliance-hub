import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Filing } from '@/types/shipment';

const org = vi.hoisted(() => ({ cbpIdentity: vi.fn() }));
const billing = vi.hoisted(() => ({ subscription: vi.fn() }));
vi.mock('@/api/client', () => ({ organizationApi: org, billingApi: billing }));

import { TransmitConfirmDialog } from '../TransmitConfirmDialog';

const HOUR = 3_600_000;
const at = (h: number) => new Date(Date.now() + h * HOUR).toISOString();
const isf = (over: Partial<Filing> = {}) =>
  ({ id: 'f1', filingType: 'ISF-10', status: 'draft', houseBol: 'HLCU1', masterBol: 'MAEU1', importerName: 'Acme Imports', importerNumber: '12-3456789', cutoff: { at: at(48), basis: 'LADING' }, ...over }) as Filing;

const onConfirm = vi.fn();
function show(props: Partial<React.ComponentProps<typeof TransmitConfirmDialog>> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <TransmitConfirmDialog open onOpenChange={vi.fn()} filings={[isf()]} actionLabel="Send this ISF to CBP" onConfirm={onConfirm} {...props} />
    </QueryClientProvider>,
  );
}
const send = () => screen.getByRole('button', { name: 'Send to CBP' });

beforeEach(() => {
  vi.clearAllMocks();
  org.cbpIdentity.mockResolvedValue({ cbp: { filerCode: 'ABC', isfFilerModeDefault: 'SIGMA', sigmaFilerCode: 'S7P', environment: 'PROD' } });
  billing.subscription.mockResolvedValue({ noCharge: false });
});

describe('TransmitConfirmDialog', () => {
  it('names the filer and the CBP system before it can send', async () => {
    let answer!: (v: unknown) => void;
    org.cbpIdentity.mockReturnValue(new Promise((r) => { answer = r; }));
    show({ filings: [isf({ isfFilerMode: 'CLIENT' })] });
    expect(send()).toBeDisabled();
    answer({ cbp: { filerCode: 'ABC', isfFilerModeDefault: 'SIGMA', sigmaFilerCode: 'S7P', environment: 'PROD' } });
    expect(await screen.findByText('ABC')).toBeInTheDocument();
    expect(screen.getByText('CBP production')).toBeInTheDocument();
    fireEvent.click(send());
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('offers another try, and no send, when the filer cannot be looked up', async () => {
    org.cbpIdentity.mockRejectedValueOnce(new Error('down'));
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(send()).toBeEnabled());
  });

  it('lets a late ISF go once the filer says they know', async () => {
    show({ filings: [isf({ cutoff: { at: at(-1), basis: 'LADING' } })] });
    await screen.findByText(/S7P/);
    expect(screen.getByText('This ISF is late. CBP may assess liquidated damages.')).toBeInTheDocument();
    expect(send()).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: 'I know this ISF is late. Send it anyway.' }));
    fireEvent.click(send());
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('says "may be late" when the cutoff is an estimate', async () => {
    show({ filings: [isf({ cutoff: { at: at(-1), basis: 'ETD_ESTIMATE' } })] });
    expect(await screen.findByText('This ISF may be late: its cutoff, estimated from the sailing date, has passed. CBP may assess liquidated damages.')).toBeInTheDocument();
  });

  it('says how many of a batch are late, and which of those are estimates', async () => {
    show({ filings: [isf(), isf({ id: 'b', cutoff: { at: at(-1), basis: 'LADING' } }), isf({ id: 'c', cutoff: { at: at(-2), basis: 'ETD_ESTIMATE' } })] });
    expect(await screen.findByText('2 of these 3 ISFs are past their cutoff (1 estimated from the sailing date). CBP may assess liquidated damages.')).toBeInTheDocument();
  });

  it('does not hold an ISF-5 to the ISF-10 cutoff', async () => {
    show({ filings: [isf({ filingType: 'ISF-5', cutoff: { at: at(-1), basis: 'ETD_ESTIMATE' } })] });
    await waitFor(() => expect(send()).toBeEnabled());
    expect(screen.queryByText(/late/)).not.toBeInTheDocument();
  });

  it.each([[1, 'The shipment is charged under your plan when CBP accepts it.'], [2, 'Each shipment is charged under your plan when CBP accepts it.']])(
    'says what %i costs, and tells a free account it is free', async (n, sentence) => {
      const filings = Array.from({ length: n }, (_, i) => isf({ id: `f${i}` }));
      const paid = show({ filings });
      expect(await screen.findByText(sentence)).toBeInTheDocument();
      paid.unmount();
      billing.subscription.mockResolvedValue({ noCharge: true });
      show({ filings });
      expect(await screen.findByText('Filing is free on your plan.')).toBeInTheDocument();
      expect(screen.queryByText(/charged/)).not.toBeInTheDocument();
    });

  it('says nothing about cost until it knows', async () => {
    billing.subscription.mockReturnValue(new Promise(() => {}));
    show();
    await waitFor(() => expect(send()).toBeEnabled());
    expect(screen.queryByText(/charged|free/)).not.toBeInTheDocument();
  });

  it('lists what an amendment changes, and does not say it is charged', async () => {
    show({
      filings: [isf({ status: 'accepted', isfFilerCode: 'S7P' })], actionLabel: 'Send this amendment to CBP',
      changes: [{ label: 'Seller name', from: 'Old Co', to: 'New Co', toCbp: true }, { label: 'Voyage', from: '12E', to: '', toCbp: false }],
    });
    await waitFor(() => expect(send()).toBeEnabled());
    expect(screen.getByText('Seller name')).toBeInTheDocument();
    expect(screen.getByText('Old Co')).toBeInTheDocument();
    expect(screen.getByText('New Co')).toBeInTheDocument();
    expect(screen.getByText('Removed')).toBeInTheDocument();
    expect(screen.queryByText(/charged under your plan/)).not.toBeInTheDocument();
    expect(screen.getByText(/keeps the version it accepted/)).toBeInTheDocument();
    expect(screen.getByText('Kept on this shipment. An ISF does not carry it.')).toBeInTheDocument();
  });

  it('says when no change is one CBP would see', async () => {
    show({ filings: [isf({ status: 'accepted', isfFilerCode: 'S7P' })], changes: [{ label: 'Voyage', from: '12E', to: '13E', toCbp: false }] });
    expect(await screen.findByText('An ISF does not carry any of these fields, so CBP would receive the same ISF again.')).toBeInTheDocument();
  });
});
