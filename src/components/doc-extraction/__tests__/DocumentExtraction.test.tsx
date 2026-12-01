import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Extraction, ExtractionSummary } from '@/types/extraction';

const api = vi.hoisted(() => ({
  start: vi.fn(), get: vi.fn(), list: vi.fn(), decide: vi.fn(), discard: vi.fn(),
  pageImage: vi.fn(async () => new Blob(['png'], { type: 'image/png' })),
}));
vi.mock('@/api/client', () => ({ extractionsApi: api }));
URL.createObjectURL = vi.fn(() => 'blob:page');
URL.revokeObjectURL = vi.fn();

import { DocumentExtraction } from '../DocumentExtraction';

const FILING = '33333333-3333-4333-8333-333333333333';
const summary = (over: Partial<ExtractionSummary> = {}): ExtractionSummary => ({
  id: 'ext-old', status: 'ready', filingType: 'ISF-10', filingId: null, appliedAt: null, createdAt: new Date(Date.now() - 12 * 60_000).toISOString(),
  documents: [{ id: 'bol', fileName: 'house-bill.pdf', pages: 1, type: 'bill_of_lading_house' }], ...over,
});
const ready = (over: Partial<Extraction> = {}): Extraction => ({
  ...summary(), failure: null, decisions: [], notices: {}, missing: [], crossChecks: [],
  fields: [{ path: 'houseBol', state: 'filled', value: 'TOC17336569', candidates: [{ value: 'TOC17336569', asPrinted: 'TOC17336569', source: { documentId: 'bol', page: 1, label: 'B/L No.', boxes: [] } }] }],
  ...over,
});

function show(props: Partial<Parameters<typeof DocumentExtraction>[0]> = {}) {
  const onApply = vi.fn();
  const onClose = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <DocumentExtraction filingType="ISF-10" onApply={onApply} onClose={onClose} {...props} />
    </QueryClientProvider>,
  );
  return { onApply, onClose };
}
const choose = () => {
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  fireEvent.change(input, { target: { files: [new File(['%PDF-1.7'], 'house-bill.pdf', { type: 'application/pdf' })] } });
  fireEvent.click(screen.getByRole('button', { name: 'Read documents' }));
};

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset());
  api.list.mockResolvedValue({ extractions: [] });
  api.start.mockResolvedValue({ id: 'ext-new', status: 'queued' });
  api.get.mockImplementation(async (id: string) => ready({ id }));
  api.decide.mockImplementation(async (id: string) => ready({ id }));
  api.discard.mockResolvedValue({ message: 'Extraction deleted' });
  api.pageImage.mockResolvedValue(new Blob(['png'], { type: 'image/png' }));
});

describe('documents read in this panel', () => {
  it('are deleted when the review is left with Discard', async () => {
    const { onClose } = show();
    choose();
    fireEvent.click(await screen.findByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(api.discard).toHaveBeenCalledWith('ext-new'));
    expect(onClose).toHaveBeenCalled();
  });

  it('on a new filing: decisions are recorded without a filing, and the wizard is told which review it was', async () => {
    const { onApply } = show();
    choose();
    fireEvent.click(await screen.findByRole('button', { name: /^Apply/ }));
    await waitFor(() => expect(onApply).toHaveBeenCalled());
    expect(api.decide).toHaveBeenCalledWith('ext-new', [{ path: 'houseBol', action: 'accepted' }], undefined);
    expect(onApply.mock.calls[0][1]).toEqual({ extractionId: 'ext-new', decisions: [{ path: 'houseBol', action: 'accepted' }], documents: 1, recorded: true });
    expect(api.discard).not.toHaveBeenCalled();
  });

  it('on a saved draft: the review starts from that filing and applying attaches the files to it', async () => {
    const { onApply } = show({ filingId: FILING });
    choose();
    const apply = await screen.findByRole('button', { name: /^Apply/ });
    expect(api.start.mock.calls[0][2]).toBe(FILING);
    expect(screen.getByText(/which saves as you edit/)).toBeInTheDocument();
    fireEvent.click(apply);
    await waitFor(() => expect(onApply).toHaveBeenCalled());
    expect(api.decide).toHaveBeenCalledWith('ext-new', expect.any(Array), FILING);
  });

  it('still hands the values to the form when the decisions cannot be recorded, and says they were not', async () => {
    api.decide.mockRejectedValue(new Error('offline'));
    const { onApply } = show({ filingId: FILING });
    choose();
    fireEvent.click(await screen.findByRole('button', { name: /^Apply/ }));
    await waitFor(() => expect(onApply).toHaveBeenCalled());
    expect(onApply.mock.calls[0][0]).toEqual([{ path: 'houseBol', value: 'TOC17336569' }]);
    expect(onApply.mock.calls[0][1].recorded).toBe(false);
  });
});

describe('opening a review again', () => {
  it('offers documents that were read earlier and not applied, and opens their review', async () => {
    api.list.mockResolvedValue({ extractions: [summary()] });
    show();
    expect(await screen.findByText('Read earlier and not applied')).toBeInTheDocument();
    expect(screen.getByText(/read 12 minutes ago/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open the review of house-bill.pdf' }));
    expect(await screen.findByRole('checkbox', { name: 'Use House Bill of Lading' })).toBeChecked();
    expect(api.get).toHaveBeenCalledWith('ext-old');
  });

  it('never deletes a review it did not start: leaving one is Close, not Discard', async () => {
    const { onClose } = show({ openId: 'ext-old' });
    fireEvent.click(await screen.findByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull();
    expect(api.discard).not.toHaveBeenCalled();
  });

  it('deletes an earlier set only when the user asks for that set by name', async () => {
    api.list.mockResolvedValue({ extractions: [summary()] });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Discard house-bill.pdf' }));
    await waitFor(() => expect(api.discard).toHaveBeenCalledWith('ext-old'));
  });

  it('does not list a review already applied to the filing, or the one the wizard is holding', async () => {
    api.list.mockResolvedValue({ extractions: [summary({ id: 'applied', appliedAt: '2026-12-01T09:00:00Z', filingId: FILING }), summary({ id: 'held' })] });
    show({ filingId: FILING, hideId: 'held' });
    await waitFor(() => expect(api.list).toHaveBeenCalledWith(FILING));
    expect(screen.queryByText('Read earlier and not applied')).toBeNull();
  });

  it('compares a reopened review with what the form holds now', async () => {
    show({ openId: 'ext-old', onForm: (path) => (path === 'houseBol' ? 'TOC17336569' : '') });
    expect(await screen.findByText('Already on the form.')).toBeInTheDocument();
  });
});
