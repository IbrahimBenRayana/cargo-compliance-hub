import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Extraction, ExtractionCandidate, ExtractionField } from '@/types/extraction';

vi.mock('@/api/client', () => ({ extractionsApi: { pageImage: vi.fn(async () => new Blob(['png'], { type: 'image/png' })) } }));

// jsdom has no object URLs; the viewer only needs something to put in <img src>.
URL.createObjectURL = vi.fn(() => 'blob:page');
URL.revokeObjectURL = vi.fn();

import { DocumentPicker } from '../DocumentPicker';
import { refusal } from '../pickerRules';
import { ExtractionReview } from '../ExtractionReview';

const candidate = (value: string, documentId: string, label: string): ExtractionCandidate => ({ value, asPrinted: value, source: { documentId, page: 1, label, boxes: [[0.1, 0.2, 0.4, 0.22]] } });
const field = (path: string, state: ExtractionField['state'], candidates: ExtractionCandidate[], over: Partial<ExtractionField> = {}): ExtractionField => ({
  path, state, value: state === 'filled' || state === 'check' ? candidates[0]?.value : undefined, candidates, ...over,
});

const extraction = (over: Partial<Extraction> = {}): Extraction => ({
  id: 'ext-1', status: 'ready', failure: null, filingType: 'ISF-10', filingId: null, appliedAt: null, createdAt: '2026-12-01T10:00:00.000Z', decisions: [],
  documents: [
    { id: 'bol', fileName: 'house-bill.pdf', pages: 1, type: 'bill_of_lading_house' },
    { id: 'inv', fileName: 'invoice.pdf', pages: 2, type: 'commercial_invoice' },
    { id: 'quote', fileName: 'quote.pdf', pages: 1, type: 'other' },
  ],
  fields: [
    field('houseBol', 'filled', [candidate('TOC17336569', 'bol', 'B/L No.')]),
    field('seller.name', 'check', [candidate('Acme Exports', 'bol', 'Shipper')], { reason: 'ROLE_ASSUMED' }),
    field('buyer.name', 'conflict', [candidate('Buyer Imports Inc.', 'inv', 'Buyer'), candidate('Buyer Imports Incorporated', 'bol', 'Consignee')]),
    // As the server sends a value that is right and does not fit the form.
    field('manufacturer.name', 'check', [candidate('Shenzhen Brightway Electronics Company Limited', 'inv', 'Manufacturer')], { reason: 'TOO_LONG', ruleMessage: '46 characters. The ISF takes 35.' }),
    field('commodities[0].htsCode', 'filled', [candidate('847130', 'inv', 'HS Code')]),
  ],
  notices: { quote: ['NOT_A_SHIPPING_DOCUMENT'] },
  missing: [
    { element: 'Importer of record number', reason: 'NEVER_READ', usualSource: 'not in shipping documents: enter it' },
    { element: 'Consolidator (stuffer)', reason: 'NOT_IN_DOCUMENTS', usualSource: 'house bill of lading' },
  ],
  crossChecks: [],
  ...over,
});

function show(over: Partial<Extraction> = {}, props: Partial<Parameters<typeof ExtractionReview>[0]> = {}) {
  const onApply = vi.fn();
  const onDiscard = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ExtractionReview extraction={extraction(over)} onApply={onApply} onLeave={onDiscard} {...props} />
    </QueryClientProvider>,
  );
  return { onApply, onDiscard };
}
const row = (label: string) => screen.getByRole('checkbox', { name: `Use ${label}` }).closest('tr')!;
const box = (label: string) => screen.getByRole('checkbox', { name: `Use ${label}` });

describe('ExtractionReview on a form that already holds values', () => {
  const held: Record<string, string> = { houseBol: 'OLD123', 'commodities[0].htsCode': '847130' };
  const onForm = (path: string) => held[path] ?? '';

  it('shows what the form has beside what the document says, and keeps the form\'s value unless the row is ticked', () => {
    const { onApply } = show({}, { onForm, draft: true });
    const bill = row('House Bill of Lading');
    expect(box('House Bill of Lading')).not.toBeChecked();
    expect(within(bill).getByText('OLD123')).toBeInTheDocument();
    expect(bill).toHaveTextContent('The form has OLD123. Tick this row to replace it.');
    expect(row('Line 1: HTS Code')).toHaveTextContent('Already on the form.');
    expect(screen.getByRole('status')).toHaveTextContent('1 field already holds a different value and keeps it unless you tick it.');

    fireEvent.click(screen.getByRole('button', { name: /^Apply/ }));
    expect(onApply.mock.calls[0][0].map((v: { path: string }) => v.path)).not.toContain('houseBol');
  });

  it('replaces the form\'s value only after the user ticks the row, and says so first', () => {
    const { onApply } = show({}, { onForm });
    fireEvent.click(box('House Bill of Lading'));
    expect(row('House Bill of Lading')).toHaveTextContent('Replaces OLD123 on the form.');
    fireEvent.click(screen.getByRole('button', { name: /^Apply/ }));
    expect(onApply.mock.calls[0][0]).toContainEqual({ path: 'houseBol', value: 'TOC17336569', replace: true });
  });

  it('says a draft saves as it is edited, and never offers to discard documents that are being kept', () => {
    show({}, { onForm, draft: true, leaveLabel: 'Close' });
    expect(screen.getByText(/Applying changes this draft, which saves as you edit\. Nothing is sent to CBP\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull();
  });
});

describe('ExtractionReview', () => {
  it('shows every value with its state as a word and where it was read', () => {
    show();
    expect(within(row('House Bill of Lading')).getByText('Filled')).toBeInTheDocument();
    expect(within(row('Seller: Company / Name')).getByText('Check')).toBeInTheDocument();
    expect(within(row('Buyer: Company / Name')).getByText('Conflict')).toBeInTheDocument();
    expect(within(row('House Bill of Lading')).getByText('House bill of lading, page 1')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('2 values filled, 1 to check, 1 too long for the form, 1 conflict');
  });

  it('ticks only what the server marked Filled', () => {
    show();
    expect(box('House Bill of Lading')).toBeChecked();
    expect(box('Line 1: HTS Code')).toBeChecked();
    expect(box('Seller: Company / Name')).not.toBeChecked();
    expect(box('Buyer: Company / Name')).not.toBeChecked();
  });

  it('explains a value it would be assuming, in a sentence of ours', () => {
    show();
    expect(within(row('Seller: Company / Name')).getByText('Printed as "Shipper" on the house bill of lading. Tick it if it is right.')).toBeInTheDocument();
  });

  it('shows both sides of a conflict, chooses neither, and uses the one the user picks', () => {
    const { onApply } = show();
    const conflict = row('Buyer: Company / Name');
    expect(within(conflict).getByRole('textbox')).toHaveValue('');
    expect(within(conflict).getByText('The documents disagree. Choose one, or type the value.')).toBeInTheDocument();
    expect(box('Buyer: Company / Name')).toHaveAttribute('aria-disabled', 'true');
    const options = within(conflict).getAllByRole('radio');
    expect(options).toHaveLength(2);
    expect(options.every((o) => !(o as HTMLInputElement).checked)).toBe(true);

    fireEvent.click(options[1]);
    expect(within(conflict).getByRole('textbox')).toHaveValue('Buyer Imports Incorporated');
    expect(box('Buyer: Company / Name')).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: /^Apply/ }));
    expect(onApply.mock.calls[0][0]).toContainEqual({ path: 'buyer.name', value: 'Buyer Imports Incorporated' });
  });

  it('will not use a value longer than the form takes until it is shortened', () => {
    show();
    const long = row('Manufacturer / Supplier: Company / Name');
    expect(box('Manufacturer / Supplier: Company / Name')).not.toBeChecked();
    expect(box('Manufacturer / Supplier: Company / Name')).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(box('Manufacturer / Supplier: Company / Name'));
    expect(box('Manufacturer / Supplier: Company / Name')).not.toBeChecked();
    expect(within(long).getByText('46 characters. The ISF takes 35: shorten it to use it.')).toBeInTheDocument();
    expect(within(long).getByText('Too long')).toBeInTheDocument();
    fireEvent.change(within(long).getByRole('textbox'), { target: { value: 'Shenzhen Brightway Electronics Co' } });
    expect(box('Manufacturer / Supplier: Company / Name')).toBeChecked();
    // Once it fits it is an ordinary value: no warning left behind, and not a "Check".
    expect(within(long).getByText('Filled')).toBeInTheDocument();
    expect(within(long).queryByText(/characters|Shorten|Tick it if/)).toBeNull();
  });

  it('still refuses an over-long value from a result stored before the server checked lengths', () => {
    show({ fields: [field('manufacturer.name', 'filled', [candidate('Shenzhen Brightway Electronics Company Limited', 'inv', 'Manufacturer')])] });
    expect(box('Manufacturer / Supplier: Company / Name')).not.toBeChecked();
    expect(within(row('Manufacturer / Supplier: Company / Name')).getByText('Too long')).toBeInTheDocument();
  });

  it('applies only ticked values and reports what was done with each field, without the values', () => {
    const { onApply } = show();
    expect(screen.getByRole('button', { name: 'Apply 2 values to the ISF' })).toBeEnabled();
    fireEvent.click(box('Seller: Company / Name'));
    fireEvent.click(box('Line 1: HTS Code'));
    fireEvent.click(screen.getByRole('button', { name: 'Apply 2 values to the ISF' }));
    const [values, decided] = onApply.mock.calls[0];
    expect(values).toEqual([{ path: 'houseBol', value: 'TOC17336569' }, { path: 'seller.name', value: 'Acme Exports' }]);
    expect(decided).toContainEqual({ path: 'commodities[0].htsCode', action: 'rejected' });
    expect(decided).toContainEqual({ path: 'seller.name', action: 'accepted' });
    expect(JSON.stringify(decided)).not.toContain('Acme');
  });

  it('cannot apply when nothing is ticked', () => {
    show({ fields: [field('seller.name', 'check', [candidate('Acme Exports', 'bol', 'Shipper')], { reason: 'ROLE_ASSUMED' })] });
    expect(screen.getByRole('button', { name: 'Apply 0 values to the ISF' })).toBeDisabled();
  });

  it('moves between rows with the arrow keys, including rows that cannot be ticked yet, and into the value with E', () => {
    show();
    const first = box('House Bill of Lading');
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    // The conflict row has nothing to tick yet, and is still reachable.
    expect(box('Buyer: Company / Name')).toHaveFocus();
    fireEvent.keyDown(box('Buyer: Company / Name'), { key: 'ArrowDown' });
    expect(box('Seller: Company / Name')).toHaveFocus();
    fireEvent.keyDown(box('Seller: Company / Name'), { key: 'e' });
    expect(within(row('Seller: Company / Name')).getByRole('textbox')).toHaveFocus();
    fireEvent.keyDown(box('Buyer: Company / Name'), { key: 'ArrowUp' });
    expect(first).toHaveFocus();
  });

  it('chooses a side of a conflict with a number key', () => {
    show();
    fireEvent.keyDown(box('Buyer: Company / Name'), { key: '1' });
    expect(within(row('Buyer: Company / Name')).getByRole('textbox')).toHaveValue('Buyer Imports Inc.');
  });

  it('shows the source of the row in focus, with the text as printed', async () => {
    show();
    const source = screen.getByRole('complementary', { name: 'Source' });
    expect(within(source).getByText('TOC17336569')).toBeInTheDocument();
    fireEvent.click(row('Line 1: HTS Code'));
    expect(within(source).getByText('Commercial invoice, page 1')).toBeInTheDocument();
    expect(within(source).getByText('HS Code')).toBeInTheDocument();
    expect(await within(source).findByRole('img', { name: 'Page 1 of invoice.pdf' })).toBeInTheDocument();
    expect(within(source).getAllByTestId('source-mark')).toHaveLength(1);
  });

  it('lists what is still to enter, and why', () => {
    show();
    const still = screen.getByRole('region', { name: 'Still to enter' });
    expect(within(still).getByText('Importer of record number.')).toBeInTheDocument();
    expect(within(still).getByText(/never read from documents/)).toBeInTheDocument();
    expect(within(still).getByText(/Usually on the house bill of lading/)).toBeInTheDocument();
  });

  it('says what each file was, and when nothing was taken from one', () => {
    show();
    const docs = screen.getByRole('list', { name: 'Documents read' });
    expect(within(docs).getByText('House bill of lading')).toBeInTheDocument();
    expect(within(docs).getByText('Not a bill of lading, invoice or packing list. Nothing was taken from it.')).toBeInTheDocument();
  });

  it('warns when the documents may not belong to one shipment', () => {
    show({ crossChecks: [{ code: 'INVOICE_NUMBER_MATCHES', ok: false, values: ['INV-100', 'INV-200'] }] });
    expect(screen.getByText(/different invoice number: INV-100 and INV-200/)).toBeInTheDocument();
  });

  it('says so plainly when nothing could be read', () => {
    show({ fields: [], missing: [] });
    expect(screen.getByText('Nothing could be read from these documents.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply 0 values to the ISF' })).toBeDisabled();
  });

  it('discards on request', () => {
    const { onDiscard } = show();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(onDiscard).toHaveBeenCalled();
  });
});

describe('DocumentPicker', () => {
  const file = (name: string, type: string, size = 1000) => { const f = new File(['x'], name, { type }); Object.defineProperty(f, 'size', { value: size }); return f; };

  it('says why a set of files cannot be read', () => {
    expect(refusal([file('a.pdf', 'application/pdf')])).toBeNull();
    expect(refusal([file('sheet.xlsx', 'application/vnd.ms-excel')])).toBe('sheet.xlsx cannot be read. Use PDF, JPEG, PNG or WebP.');
    expect(refusal([file('big.pdf', 'application/pdf', 11 * 1024 * 1024)])).toBe('big.pdf is over the 10 MB limit.');
    expect(refusal(Array.from({ length: 7 }, (_, i) => file(`${i}.pdf`, 'application/pdf')))).toBe('Up to 6 documents can be read at once. You chose 7.');
  });

  it('reads nothing until a file is chosen, then hands over the files', () => {
    const onRead = vi.fn();
    const { container } = render(<DocumentPicker onRead={onRead} onCancel={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Read documents' })).toBeDisabled();
    const input = container.querySelector('input[type=file]')!;
    fireEvent.change(input, { target: { files: [file('bill.pdf', 'application/pdf'), file('invoice.pdf', 'application/pdf')] } });
    const chosen = screen.getByRole('list', { name: 'Chosen documents' });
    expect(within(chosen).getAllByRole('listitem')).toHaveLength(2);
    // A small file shows its size in KB, not as "0.00 MB".
    expect(within(chosen).getAllByText('1 KB')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Read 2 documents' }));
    expect(onRead.mock.calls[0][0].map((f: File) => f.name)).toEqual(['bill.pdf', 'invoice.pdf']);
  });

  it('refuses a wrong file in words and lets it be removed', () => {
    const { container } = render(<DocumentPicker onRead={vi.fn()} onCancel={vi.fn()} />);
    fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [file('bill.pdf', 'application/pdf'), file('notes.docx', 'application/msword')] } });
    expect(screen.getByRole('alert')).toHaveTextContent('notes.docx cannot be read');
    expect(screen.getByRole('button', { name: 'Read 2 documents' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Remove notes.docx' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Read documents' })).toBeEnabled();
  });
});
