import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { AbiDocument } from '@/api/client';
import { EntryRejection } from '../EntryRejection';

const errors = [
  { source: 'entry-summary', code: '894', severity: 'I', narrative: 'PARTY NOT CTPAT VALIDATED', blocking: false, audience: 'filer' },
  {
    source: 'entry-summary', code: '433', severity: 'F', narrative: 'HTS Nbr Unknown', explanation: 'The tariff number reported in the 50 record, pos 3-12, is not on file.',
    blocking: true, audience: 'filer', pointers: [{ type: 'LINITM', text: '001' }, { type: 'TARIFF', text: '8507600020' }],
  },
];
const stored = (over: object = {}) => JSON.stringify({ summary: 'TRANSACTION DATA REJECTED', errors, ...over });
const doc = (over: Partial<AbiDocument> = {}) => ({
  id: 'e1', status: 'REJECTED', cbpState: 'NOT_ON_FILE', lastTransmissionId: 't1', pendingAction: null, lastError: stored(),
  respondedAt: '2026-11-10T15:00:00.000Z', updatedAt: '2026-11-10T15:00:00.020Z',
  payload: { manifest: [{ invoices: [{ invoiceNumber: 'INV-1', items: [{ sku: 'BAT-01', htsNumber: '8507600020' }] }] }] },
  ...over,
}) as unknown as AbiDocument;

describe('EntryRejection', () => {
  it('says what is wrong, where, and what to do, and never prints JSON', () => {
    const onFix = vi.fn();
    const { container } = render(<EntryRejection doc={doc()} onFix={onFix} />);
    expect(screen.getByRole('heading', { name: 'CBP found 1 error to fix' })).toBeInTheDocument();
    expect(screen.getByText('CBP does not have this tariff number on file.')).toBeInTheDocument();
    expect(screen.getByText('Line 1 (invoice INV-1, item 1, BAT-01), tariff 8507.60.0020')).toBeInTheDocument();
    expect(screen.getByText('HTS Nbr Unknown')).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/[{}]|"code"/);
    fireEvent.click(screen.getByRole('button', { name: 'Fix error 433 in the Invoices step' }));
    expect(onFix).toHaveBeenCalledWith('invoices');
  });

  it("does not ask for a correction when CBP's own system failed", () => {
    const failed = { source: 'entry-summary', code: 'ZZZ', severity: 'F', narrative: 'ACE System Failure', explanation: 'In the unlikely event', blocking: true, audience: 'filer' };
    const { container, rerender } = render(<EntryRejection doc={doc({ lastError: stored({ errors: [failed] }) })} onFix={() => {}} />);
    expect(screen.getByRole('heading', { name: "CBP's system failed" })).toBeInTheDocument();
    expect(screen.getByText(/Wait a few minutes, then send the entry again/)).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/to fix|unlikely event/);
    rerender(<EntryRejection doc={doc({ lastError: stored({ errors: [failed, errors[1]] }) })} onFix={() => {}} />);
    expect(screen.getByRole('heading', { name: 'CBP found 2 errors to fix' })).toBeInTheDocument();
  });

  it('keeps a warning apart from the error that rejected the entry', () => {
    render(<EntryRejection doc={doc()} onFix={() => {}} />);
    expect(screen.getByText('CBP also sent 1 notice. It did not cause the rejection.')).toBeInTheDocument();
  });

  it('says what stays on file when CBP refused a deletion', () => {
    render(<EntryRejection doc={doc({ status: 'ACCEPTED', cbpState: 'ON_FILE', lastError: stored({ action: 'DELETE' }) })} onFix={() => {}} />);
    expect(screen.getByRole('heading', { name: 'CBP did not delete this entry' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Fix error/ })).not.toBeInTheDocument();
  });

  it('reads a rejected replacement against the changes that were sent', () => {
    const rejectedPayload = { manifest: [{ invoices: [{ invoiceNumber: 'INV-9', items: [{ sku: 'NEW', htsNumber: '8507600020' }] }] }] };
    render(<EntryRejection doc={doc({ status: 'ACCEPTED', cbpState: 'ON_FILE', rejectedPayload, lastError: stored({ action: 'REPLACE' }) })} onFix={() => {}} />);
    expect(screen.getByText(/invoice INV-9, item 1, NEW/)).toBeInTheDocument();
    expect(screen.getByText(/CBP may have deleted the version it accepted before/)).toBeInTheDocument();
  });

  it('does not name the item once the entry was edited: its line may have moved', () => {
    render(<EntryRejection doc={doc({ updatedAt: '2026-11-10T15:09:00.000Z' })} onFix={() => {}} />);
    expect(screen.getByText('Line 1, tariff 8507.60.0020')).toBeInTheDocument();
  });

  it('drops release errors once CBP accepted the release', () => {
    const release = stored({ errors: [{ source: 'cargo-release', code: '141', narrative: 'X', blocking: true, audience: 'filer' }] });
    const { container } = render(<EntryRejection doc={doc({ status: 'ACCEPTED', cbpState: 'ON_FILE', cargoReleaseStatus: 'ACCEPTED', lastError: release })} onFix={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('offers no fix button while the entry cannot be edited', () => {
    render(<EntryRejection doc={doc({ lastTransmissionId: null })} onFix={() => {}} />);
    expect(screen.queryByRole('button', { name: /Fix error/ })).not.toBeInTheDocument();
  });

  it('shows a plain send failure as a sentence', () => {
    render(<EntryRejection doc={doc({ status: 'DRAFT', lastError: 'The connection timed out.' })} onFix={() => {}} />);
    expect(screen.getByRole('heading', { name: 'The last send did not go through' })).toBeInTheDocument();
    expect(screen.getByText('The connection timed out.')).toBeInTheDocument();
  });

  it('leaves a cancelled entry to its status line', () => {
    const { container } = render(<EntryRejection doc={doc({ status: 'CANCELLED', lastError: 'Cancelled by CBP: ENTRY CANCELLED' })} onFix={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });
});
