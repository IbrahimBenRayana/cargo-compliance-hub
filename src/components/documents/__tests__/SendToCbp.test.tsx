/** Documents of an entry, to CBP: what the list says about each, and the form that sends one. */
import { beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { sentWords } from '@/lib/disWords';
import type { FilingDocument } from '@/types/documents';
import type { CbpRequest, EntryDocumentsToCbp, SentDocument } from '@/types/documentsToCbp';
import { Proposed } from '@/components/approvals/Proposed';
import { FilingDocuments } from '../FilingDocuments';

const docs = vi.hoisted(() => ({ list: vi.fn() }));
const cbp = vi.hoisted(() => ({ list: vi.fn(), preview: vi.fn(), send: vi.fn() }));
const approvals = vi.hoisted(() => ({ team: vi.fn(), history: vi.fn() }));
const user = vi.hoisted(() => ({ role: 'operator', features: { documentsToCbp: true, approvals: false } }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }));
vi.mock('@/api/client', () => ({ documentsApi: docs, entryDocumentsApi: cbp, approvalsApi: approvals }));
vi.mock('@/hooks/useAuth', () => ({ useCurrentUser: () => ({ data: user }), useAuthStore: (pick: (s: unknown) => unknown) => pick({ user }) }));
vi.mock('sonner', () => ({ toast }));
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

const doc = (over: Partial<FilingDocument> = {}): FilingDocument => ({
  id: 'd1', fileName: 'invoice.pdf', fileType: 'application/pdf', fileSizeBytes: 2048, documentType: 'commercial_invoice', createdAt: '2026-12-03T17:00:00Z', uploadedBy: null, on: { kind: 'abi_document', id: 'e1' }, replaced: null, ...over,
});
const was = (over: Partial<SentDocument> = {}): SentDocument => ({
  id: 's1', documentId: 'd1', action: 'ADD', label: 'PACKING_LIST', labelName: 'Packing list', agencies: [], request: 'UNSOLICITED', fileName: 'PACKING_LIST-1.pdf', state: 'WAITING', sendStatus: 'SENT', cbpTexts: [], answered: false, createdAt: '2026-12-04T17:00:00Z', by: 'Ann', canReplace: false, correction: null, passesOn: false, otherNumber: null, ...over,
});
const about = (over: Partial<EntryDocumentsToCbp> = {}): EntryDocumentsToCbp => ({
  labels: [{ label: 'COMMERCIAL_INVOICE', name: 'Commercial invoice', agency: null }, { label: 'PACKING_LIST', name: 'Packing list', agency: null }, { label: 'APH_SUPPORTING_DOCS', name: 'APHIS supporting document', agency: 'APHIS' }],
  agencies: [{ code: 'NHT', name: 'NHTSA' }], cannotSend: null, closed: null, requests: [], canCorrect: false, sent: [], ...over,
});
beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(user, { role: 'operator', features: { documentsToCbp: true, approvals: false } });
  docs.list.mockResolvedValue({ sent: true, keepUntil: null, data: [doc()] });
  cbp.list.mockResolvedValue(about());
  cbp.preview.mockResolvedValue({ fileName: 'COMMERCIAL_INVOICE-AB12.pdf', fileBytes: 2048, entryNumber: 'ABC12345678', action: 'ADD', messageBytes: 4000 });
  cbp.send.mockResolvedValue({ submissionId: 'x', status: 'SENT' });
});
const show = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><FilingDocuments kind="abi_document" id="e1" /></MemoryRouter></QueryClientProvider>);
const open = async () => { show(); fireEvent.click(await screen.findByRole('button', { name: 'Send invoice.pdf to CBP' })); return within(await screen.findByRole('dialog')); };
/** Presses the button once what CBP will see is there. */
const press = async (dialog: ReturnType<typeof within>, name = 'Send to CBP') => {
  await waitFor(() => expect((dialog.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(dialog.getByRole('button', { name }));
};
const refuse = (status: number, code: string, error: string) => Object.assign(new Error(error), { status, body: { code, error } });

it('is not there for who does not have it yet, and asks the server nothing', async () => {
  user.features.documentsToCbp = false;
  show();
  await screen.findByText('invoice.pdf');
  expect(screen.queryByRole('button', { name: /to CBP/ })).toBeNull();
  expect(cbp.list).not.toHaveBeenCalled();
});

it('shows what CBP will see, and sends only on the button', async () => {
  const dialog = await open();
  expect((dialog.getByLabelText('What it is') as HTMLSelectElement).value).toBe('COMMERCIAL_INVOICE');
  expect(await dialog.findByText('COMMERCIAL_INVOICE-AB12.pdf')).toBeTruthy();
  expect(dialog.getByText('ABC12345678')).toBeTruthy();
  expect(cbp.send).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole('button', { name: 'Send to CBP' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(cbp.send).toHaveBeenCalledExactlyOnceWith('e1', { submissionId: expect.any(String), documentId: 'd1', label: 'COMMERCIAL_INVOICE', agencies: [], request: { kind: 'unsolicited' } });
  // Not checked again after it went: the answer would be that it was already sent.
  await new Promise((r) => setTimeout(r, 400));
  expect(cbp.preview).toHaveBeenCalledTimes(1);
  // What went is what was shown.
  expect(cbp.send.mock.calls[0][1].submissionId).toBe(cbp.preview.mock.calls.at(-1)![1].submissionId);
});

it('wants the request number and what it is before anything is sent', async () => {
  docs.list.mockResolvedValue({ sent: true, keepUntil: null, data: [doc({ documentType: 'other' })] });
  const dialog = await open();
  fireEvent.click(dialog.getByRole('button', { name: 'Send to CBP' }));
  expect(dialog.getByRole('alert').textContent).toBe('Choose what the document is.');
  fireEvent.change(dialog.getByLabelText('What it is'), { target: { value: 'PACKING_LIST' } });
  fireEvent.change(dialog.getByLabelText('Did CBP ask for it?'), { target: { value: 'number' } });
  fireEvent.click(dialog.getByRole('button', { name: 'Send to CBP' }));
  expect(dialog.getByRole('alert').textContent).toBe("Enter CBP's request number.");
  expect(cbp.send).not.toHaveBeenCalled();
  fireEvent.change(dialog.getByLabelText('Request number'), { target: { value: 'AIR123' } });
  await waitFor(() => expect(cbp.preview).toHaveBeenLastCalledWith('e1', expect.objectContaining({ request: { kind: 'number', id: 'AIR123' } })));
  await press(dialog);
  await waitFor(() => expect(cbp.send).toHaveBeenCalled());
});

it('says why CBP would not take it, and then it cannot be sent', async () => {
  cbp.preview.mockRejectedValue(refuse(409, 'DIS_ALREADY_SENT', 'This file was already sent to CBP as the same document.'));
  const dialog = await open();
  expect(await dialog.findByText('This file was already sent to CBP as the same document.')).toBeTruthy();
  expect((dialog.getByRole('button', { name: 'Send to CBP' }) as HTMLButtonElement).disabled).toBe(true);
});

it('can be prepared, not sent, while sending is not open', async () => {
  cbp.list.mockResolvedValue(about({ closed: 'Sending documents to CBP is not open yet.' }));
  const dialog = await open();
  expect(await dialog.findByText('COMMERCIAL_INVOICE-AB12.pdf')).toBeTruthy();
  expect(dialog.getByText('Sending documents to CBP is not open yet.')).toBeTruthy();
  expect((dialog.getByRole('button', { name: 'Send to CBP' }) as HTMLButtonElement).disabled).toBe(true);
});

it('trying again is a new message only when the first never left', async () => {
  cbp.send.mockRejectedValueOnce(Object.assign(new Error('Gateway Time-out'), { status: 504, body: { error: 'Gateway Time-out' } })).mockRejectedValueOnce(refuse(502, 'DIS_NOT_SENT', 'It could not be sent.'));
  const dialog = await open();
  const go = () => press(dialog);
  await go();
  expect(await dialog.findByText(/We did not hear whether it was sent/)).toBeTruthy();
  await go();
  expect(await dialog.findByText('It could not be sent.')).toBeTruthy();
  await go();
  await waitFor(() => expect(cbp.send).toHaveBeenCalledTimes(3));
  const [a, b, c] = cbp.send.mock.calls.map(([, body]) => body.submissionId);
  expect(b).toBe(a);
  expect(c).not.toBe(b);
});

it('a replacement is the same kind of document as the one it takes the place of', async () => {
  cbp.list.mockResolvedValue(about({ sent: [was({ documentId: 'gone', state: 'REJECTED', canReplace: true })] }));
  const dialog = await open();
  fireEvent.change(dialog.getByLabelText('In place of'), { target: { value: 's1' } });
  expect(dialog.queryByLabelText('What it is')).toBeNull();
  await press(dialog);
  await waitFor(() => expect(cbp.send).toHaveBeenCalledWith('e1', expect.objectContaining({ label: 'PACKING_LIST', replaces: 's1' })));
});

it.each([
  [{}, 'Sent, waiting for CBP.'], [{ sendStatus: 'UNKNOWN' }, 'We are checking whether CBP has it. Do not send it again.'], [{ state: 'RECEIVED', sendStatus: 'ACCEPTED' }, 'CBP received it. This is not an approval.'],
  [{ state: 'REFUSED', sendStatus: 'REJECTED', cbpTexts: ['Entry not found'] }, 'CBP refused it: Entry not found.'], [{ state: 'REJECTED', sendStatus: 'ACCEPTED', cbpTexts: ['Not readable'] }, 'CBP rejected it: Not readable. Send a better copy.'],
] as Array<[Partial<SentDocument>, string]>)('the list says what became of it: %j', async (over, words) => {
  cbp.list.mockResolvedValue(about({ sent: [was(over)] }));
  show();
  expect((await screen.findByText(/^To CBP as packing list/)).parentElement!.textContent).toBe(`To CBP as packing list, Dec 4, 2026: ${words}`);
});

it('nothing to send for an entry CBP does not have, a file it does not take, or a viewer', async () => {
  cbp.list.mockResolvedValue(about({ cannotSend: 'CBP does not have this entry yet.' }));
  const first = show();
  expect(await screen.findByText('CBP does not have this entry yet.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /to CBP/ })).toBeNull();
  first.unmount();
  cbp.list.mockResolvedValue(about());
  docs.list.mockResolvedValue({ sent: true, keepUntil: null, data: [doc({ fileType: 'text/csv' })] });
  const second = show();
  await screen.findByText('invoice.pdf');
  await waitFor(() => expect(cbp.list).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole('button', { name: /to CBP/ })).toBeNull();
  second.unmount();
  user.role = 'viewer';
  docs.list.mockResolvedValue({ sent: true, keepUntil: null, data: [doc()] });
  show();
  await screen.findByText('invoice.pdf');
  expect(screen.queryByRole('button', { name: /to CBP/ })).toBeNull();
});

it('asks for approval when the company wants it', async () => {
  user.features.approvals = true;
  approvals.team.mockResolvedValue({ scope: 'ENTRIES', emergencySend: false, legacyRoute: false, approvers: [{ name: 'Lee Holder' }], me: { mayApprove: false } });
  approvals.history.mockResolvedValue({ data: [] });
  cbp.send.mockRejectedValue(refuse(409, 'APPROVAL_REQUESTED', 'Approval was asked for.'));
  const dialog = await open();
  expect(await dialog.findByText(/Lee Holder can approve it/)).toBeTruthy();
  await press(dialog, 'Ask for approval');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(cbp.send).toHaveBeenCalledWith('e1', expect.objectContaining({ askApproval: true }));
});

const approved = (document: object) => {
  user.features.approvals = true;
  approvals.team.mockResolvedValue({ scope: 'ENTRIES', emergencySend: false, legacyRoute: false, approvers: [], me: { mayApprove: false } });
  approvals.history.mockResolvedValue({ data: [{ id: 'a1', entityType: 'document', entityId: 'd1', action: 'SEND', kind: 'REQUESTED', status: 'APPROVED', problem: null, warnings: [], proposed: { document: { entryId: 'e1', fileName: 'invoice.pdf', label: 'PACKING_LIST', name: 'Packing list', agencies: ['NHT'], request: 'AIR9', ...document } } }] });
};

it('opens with what was approved', async () => {
  approved({});
  const dialog = await open();
  expect((await dialog.findByLabelText('What it is') as HTMLSelectElement).value).toBe('PACKING_LIST');
  expect((dialog.getByLabelText('Request number') as HTMLInputElement).value).toBe('AIR9');
  await press(dialog);
  await waitFor(() => expect(cbp.send).toHaveBeenCalledWith('e1', { submissionId: expect.any(String), documentId: 'd1', label: 'PACKING_LIST', agencies: ['NHT'], request: { kind: 'number', id: 'AIR9' } }));
});

it('does not take the approval of another entry with the same document for its own', async () => {
  approved({ entryId: 'e2', replaces: 'gone' });
  const dialog = await open();
  expect((await dialog.findByLabelText('What it is') as HTMLSelectElement).value).toBe('COMMERCIAL_INVOICE');
  expect(dialog.getByRole('button', { name: 'Ask for approval' })).toBeTruthy();
});

it('can still say what it is when the document it was approved to replace cannot be replaced any more', async () => {
  approved({ replaces: 'gone' });
  const dialog = await open();
  expect(await dialog.findByLabelText('What it is')).toBeTruthy();
});

it('cannot be sent before what CBP will see is there', async () => {
  let show!: (v: unknown) => void;
  cbp.preview.mockReturnValue(new Promise((r) => { show = r; }));
  const dialog = await open();
  const button = () => dialog.getByRole('button', { name: 'Send to CBP' }) as HTMLButtonElement;
  expect(button().disabled).toBe(true);
  show({ fileName: 'X.pdf', fileBytes: 1, entryNumber: 'E', action: 'ADD', messageBytes: 2 });
  await waitFor(() => expect(button().disabled).toBe(false));
});

it('the approver reads who else gets it', () => {
  render(<Proposed of={{ document: { fileName: 'invoice.pdf', label: 'PACKING_LIST', name: 'Packing list', agencies: ['EPA', 'DEA'], agencyNames: ['EPA', 'DEA'], request: 'UNSOLICITED' } }} />);
  expect(screen.getByText(/invoice\.pdf/).textContent).toBe('Packing list: invoice.pdf. Also for: EPA, DEA.');
});

const asks = (over: Partial<CbpRequest> = {}): CbpRequest => ({ key: 'UC-2-122826-S7P1', what: 'the entry summary package', number: 'S7P1', label: 'PACKING_LIST', otherType: null, askedOn: '2026-12-28', before: [], state: 'OPEN', ...over });
const WORDS = 'the entry summary package, Dec 28, 2026, request S7P1';

it('answers a request of CBP with the document one picks, its number already there', async () => {
  docs.list.mockResolvedValue({ sent: true, keepUntil: null, data: [doc(), doc({ id: 'd2', fileName: 'package.pdf', documentType: 'other' }), doc({ id: 'd3', fileName: 'notes.docx', fileType: 'application/msword' })] });
  cbp.list.mockResolvedValue(about({ requests: [asks()] }));
  show();
  expect(await screen.findByText('Not answered yet')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: `Send documents: ${WORDS}` }));
  const pick = within(await screen.findByRole('dialog'));
  // Only what CBP takes.
  expect(pick.queryByRole('option', { name: 'notes.docx' })).toBeNull();
  fireEvent.click(pick.getByRole('button', { name: 'Continue' }));
  expect(pick.getByRole('alert').textContent).toBe('Choose a document.');
  fireEvent.change(pick.getByLabelText('Document'), { target: { value: 'd2' } });
  fireEvent.click(pick.getByRole('button', { name: 'Continue' }));
  const form = within(await screen.findByRole('dialog', { name: /Send a document to CBP/ }));
  expect((form.getByLabelText('What it is') as HTMLSelectElement).value).toBe('PACKING_LIST');
  expect((form.getByLabelText('Did CBP ask for it?') as HTMLSelectElement).selectedOptions[0].textContent).toBe(`Yes, ${WORDS}`);
  await press(form);
  await waitFor(() => expect(cbp.send).toHaveBeenCalledWith('e1', expect.objectContaining({ documentId: 'd2', label: 'PACKING_LIST', request: { kind: 'notice', key: 'UC-2-122826-S7P1' } })));
});

it('says where each request stands, and a viewer cannot answer', async () => {
  user.role = 'viewer';
  cbp.list.mockResolvedValue(about({ requests: [asks({ key: 'a', state: 'WAITING' }), asks({ key: 'b', state: 'ANSWERED' }), asks({ key: 'c', number: null, otherType: 'ZZ9' })] }));
  show();
  expect(await screen.findByText('Document sent, waiting for CBP')).toBeTruthy();
  expect(screen.getByText('CBP received a document for it')).toBeTruthy();
  expect(screen.getByText(/document type ZZ9/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: /^Send (documents|another): / })).toBeNull();
});

it('says what to do when there is no document to answer with', async () => {
  docs.list.mockResolvedValue({ sent: true, keepUntil: null, data: [] });
  cbp.list.mockResolvedValue(about({ requests: [asks()] }));
  show();
  fireEvent.click(await screen.findByRole('button', { name: /^Send (documents|another): / }));
  expect(toast.info.mock.calls[0][0]).toContain('Add the document here first');
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('goes ahead of a correction only when that is ticked, and only where there can be one', async () => {
  cbp.list.mockResolvedValue(about({ canCorrect: true, sent: [was({ correction: 'NEXT', state: 'RECEIVED' })] }));
  const dialog = await open();
  expect(screen.getByText(/Your next correction of this entry tells CBP about it/)).toBeTruthy();
  fireEvent.click(dialog.getByRole('checkbox', { name: /It supports a correction/ }));
  await press(dialog);
  await waitFor(() => expect(cbp.send).toHaveBeenCalledWith('e1', expect.objectContaining({ forCorrection: true })));
});

it('offers no correction where the app cannot send one', async () => {
  const dialog = await open();
  expect(dialog.queryByRole('checkbox', { name: /It supports a correction/ })).toBeNull();
});

it('leaves what it is open when CBP asked for another kind than this document', async () => {
  cbp.list.mockResolvedValue(about({ requests: [asks()] })); // a packing list; the only document is an invoice
  show();
  fireEvent.click(await screen.findByRole('button', { name: `Send documents: ${WORDS}` }));
  const form = within(await screen.findByRole('dialog', { name: /Send a document to CBP/ }));
  expect((form.getByLabelText('What it is') as HTMLSelectElement).value).toBe('');
});

it('says a better copy takes the place on the correction too', async () => {
  cbp.list.mockResolvedValue(about({ canCorrect: true, sent: [was({ canReplace: true, correction: 'NEXT', passesOn: true, state: 'RECEIVED' })] }));
  const dialog = await open();
  fireEvent.change(dialog.getByLabelText('In place of'), { target: { value: was().id } });
  expect(dialog.getByText(/tells CBP about this one instead/)).toBeTruthy();
  expect(dialog.queryByRole('checkbox', { name: /It supports a correction/ })).toBeNull();
});

it('still answers the request it was approved for after CBP sent that again with a number', async () => {
  approved({ request: 'UNKNOWN', answers: 'UC-2-122826-' });
  cbp.list.mockResolvedValue(about({ requests: [asks({ before: ['UC-2-122826-'] })] }));
  const dialog = await open();
  await dialog.findByLabelText('What it is');
  await waitFor(() => expect((dialog.getByLabelText('Did CBP ask for it?') as HTMLSelectElement).selectedOptions[0].textContent).toBe(`Yes, ${WORDS}`));
});

it('never turns a request that is gone into a document nobody asked for', async () => {
  approved({ request: 'UNKNOWN', answers: 'SO-96-gone' });
  const dialog = await open();
  await dialog.findByLabelText('What it is');
  expect((dialog.getByLabelText('Did CBP ask for it?') as HTMLSelectElement).value).toBe('unknown');
});

it('takes over the correction of a rejected one, and not of one whose correction CBP has', async () => {
  cbp.list.mockResolvedValue(about({ canCorrect: true, sent: [was({ canReplace: true, passesOn: true, state: 'REJECTED' }), was({ id: 's2', canReplace: true, correction: 'NAMED', state: 'RECEIVED' })] }));
  const dialog = await open();
  fireEvent.change(dialog.getByLabelText('In place of'), { target: { value: 's1' } });
  expect(dialog.getByText(/tells CBP about this one instead/)).toBeTruthy();
  fireEvent.change(dialog.getByLabelText('In place of'), { target: { value: 's2' } });
  expect(dialog.getByRole('checkbox', { name: /It supports a correction/ })).toBeTruthy();
});

it('shows what CBP has of which the file is missing here, and not what never got there', async () => {
  cbp.list.mockResolvedValue(about({ sent: [was({ documentId: null, state: 'RECEIVED', otherNumber: 'ABC99999999' }), was({ id: 's2', documentId: null, sendStatus: 'NOT_RECEIVED', label: 'X', labelName: 'Never there' })] }));
  show();
  const missing = (await screen.findByRole('heading', { name: 'Sent to CBP, but the file is not here' })).parentElement!;
  expect(missing.textContent).toContain('CBP received it. This is not an approval. It went under entry number ABC99999999');
  expect(screen.queryByText(/Never there|never there/)).toBeNull();
});

it('says what CBP answered about one that we had marked as not received', () => {
  const late = { sendStatus: 'NOT_RECEIVED', answered: true, cbpTexts: ['No such entry'] };
  expect(sentWords({ ...late, state: 'REFUSED' })).toBe('CBP refused it: No such entry');
  expect(sentWords({ ...late, state: 'WAITING' })).toMatch(/after all/);
  expect(sentWords({ ...late, answered: false, state: 'WAITING' })).toBe('CBP did not get it');
});
