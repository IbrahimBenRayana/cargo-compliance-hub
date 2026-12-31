/** The FDA part of an entry line, in the real Invoices step (docs/specs/fda-pga.md, task 7). */
import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ABIDocumentDraft } from '@/api/client';
import type { FdaChoice, FdaLineData, PgaDraftIssue } from '@/types/pga';

const api = vi.hoisted(() => ({ on: true, suggest: false, suggestProductCode: vi.fn(), recordChoice: vi.fn(async (_: unknown) => ({ ok: true })), productCode: vi.fn(), fdaHints: vi.fn(), check: vi.fn(), firms: { search: vi.fn(), get: vi.fn(), add: vi.fn(), update: vi.fn() }, products: { search: vi.fn(), add: vi.fn() } }));
vi.mock('@/hooks/useAuth', () => ({ useCurrentUser: () => ({ data: { role: 'admin', features: { fdaPga: api.on, fdaSuggest: api.suggest } } }) }));
vi.mock('@/api/client', () => ({
  fdaApi: { productCodes: vi.fn().mockResolvedValue({ industries: [], usedBefore: [], known: [], products: [] }), productCode: api.productCode, suggestProductCode: api.suggestProductCode, recordSuggestionChoice: api.recordChoice },
  pgaApi: { pastRefusals: async () => ({ since: null, upTo: null, firms: [] }), fdaChoices: vi.fn(async () => ({ choices: CHOICES })), check: api.check, fdaHints: api.fdaHints, firms: api.firms, products: api.products },
}));

import Step5Invoices from '../../Step5Invoices';
import { FdaReview } from '../FdaReview';

const CHOICES: FdaChoice[] = [
  {
    id: 'COS', program: 'COS', processing: [], intendedUse: [{ processing: [], required: true, unkAllowed: false, codes: [{ code: '980.000', description: 'For consumer use' }] }],
    roles: [{ code: 'MF', description: 'Manufacturer of Goods', need: 'required' }, { code: 'DP', description: 'Deliver To', need: 'required' }, { code: 'PK', description: 'Point of Contact', need: 'optional' }],
    affirmations: [{ code: 'COS', description: 'Cosmetic Registration Number', takesValue: true }, { code: 'ERR', description: 'Entry Review Requested', takesValue: false }],
  },
];
const FIRM = { id: 'f1', version: 1, name: 'Maker Ltd', address1: '1 Mill Rd', address2: null, aptSuite: null, city: 'Leeds', stateProvince: null, zip: null, country: 'GB', identifiers: [], contact: { name: null, phone: null, email: null } };
const LINE = { sku: 'L1', htsNumber: '3304100000', description: 'Lipstick', origin: { country: 'GB' } };
const issue = (over: Partial<PgaDraftIssue>): PgaDraftIssue => ({ line: 0, declaration: 0, field: 'data.commonName', severity: 'error', code: 'X', message: 'Add the common or usual name of the product.', ...over });

let latest: ABIDocumentDraft;
let leave: () => void;
function show(items: object[], review = false) {
  function Harness() {
    const [gone, setGone] = useState(false);
    leave = () => setGone(true);
    const [draft, setDraft] = useState({ entryType: '01', ior: { name: 'Importer LLC' }, manifest: [{ invoices: [{ items: items.slice(0, 1) }, { items: items.slice(1) }] }] } as unknown as ABIDocumentDraft);
    latest = draft;
    if (gone) return null;
    return review ? <FdaReview draft={draft} /> : <Step5Invoices value={draft} onChange={(patch) => setDraft((d) => ({ ...d, ...patch }))} />;
  }
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Harness /></QueryClientProvider>);
}
const pga = (line: number) => latest.manifest!.flatMap((m) => m!.invoices!.flatMap((i) => i!.items!))[line]!.pga;
const data = (line = 0) => pga(line)![0].data as FdaLineData;
const panel = (n = 0) => screen.getAllByRole('region', { name: 'FDA' })[n];
const press = (name: string | RegExp, within_: HTMLElement = document.body) => fireEvent.click(within(within_).getByRole('button', { name }));
const choose = async (label: RegExp, option: RegExp) => { fireEvent.click(screen.getByRole('combobox', { name: label })); fireEvent.click((await screen.findAllByRole('option', { name: option }))[0]); };
const cosmetic = (over: object = {}) => ({ agency: 'FDA', program: 'COS', data: { productCode: '53A--01', commonName: 'Lipstick', countryOfProduction: 'GB', parties: [], ...over } });

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never;
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
});
beforeEach(() => {
  vi.clearAllMocks();
  api.on = true;
  api.suggest = false;
  api.productCode.mockResolvedValue({ detail: null });
  api.fdaHints.mockResolvedValue({ hinted: ['3304100000'] });
  api.check.mockResolvedValue({ issues: [] });
  api.firms.search.mockResolvedValue([FIRM]);
  api.firms.get.mockResolvedValue(FIRM);
  api.products.search.mockResolvedValue([]);
});

it('is not there while FDA data is off', () => {
  api.on = false;
  show([LINE]);
  expect(screen.queryByText('Add FDA data')).toBeNull();
  expect(api.fdaHints).not.toHaveBeenCalled();
});

describe('a line without an answer', () => {
  it('calls our hint a hint, and offers a disclaimer only with one', async () => {
    show([LINE, { ...LINE, htsNumber: '9999999999' }, LINE]);
    expect(await within(panel(0)).findByText('May be FDA-regulated')).toBeTruthy();
    expect(within(panel(0)).getByText(/our hint from the HTS number, not CBP's flag/)).toBeTruthy();
    expect(within(panel(1)).queryByText('Not FDA-regulated')).toBeNull();
    expect(within(panel(1)).getByText('Add FDA data')).toBeTruthy();
    expect(api.fdaHints.mock.calls).toEqual([[['3304100000', '9999999999']]]);
  });

  it('is disclaimed only after the warning about CBP, and can be undone', async () => {
    show([LINE]);
    fireEvent.click(await screen.findByRole('button', { name: 'Not FDA-regulated' }));
    expect(screen.getByRole('alertdialog').textContent).toMatch(/without a flag, CBP rejects the entry/);
    expect(pga(0)).toBeUndefined();
    press('Add the disclaimer');
    expect(pga(0)).toEqual([{ agency: 'FDA', disclaimer: 'A' }]);
    expect(await screen.findByText('Disclaimed')).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'FDA' })));
    press('Undo the disclaimer');
    expect(pga(0)).toEqual([]);
  });
});

describe('the form', () => {
  it("puts a suggested product on the line only once its form is chosen, and opens it again after a change of mind", async () => {
    api.suggest = true;
    api.suggestProductCode.mockResolvedValue({ status: 'suggested', chips: [{ code: '53G--05', complete: false, description: 'Lipstick', evidence: ['Lipstick'], confidence: 'high' }], questions: [], intendedUse: null, model: 'm', verifyModel: 'm', version: 'v' });
    api.productCode.mockResolvedValue({ detail: {
      listed: false, names: ['Lipstick'], className: 'Makeup', industryName: 'Cosmetics', subclassName: null, processName: null,
      subclassLabel: 'Form', processLabel: 'Process', subclasses: [{ code: 'K', name: 'Sticks' }], processes: [],
    } });
    show([{ ...LINE, pga: [cosmetic({ productCode: undefined })] }]);
    press(/Open/);
    fireEvent.click(await screen.findByRole('button', { name: 'Suggest a code' }));
    fireEvent.click(await screen.findByRole('button', { name: /53G··05/ }));
    fireEvent.keyDown(await screen.findByRole('button', { name: 'Use this code' }), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Use this code' })).toBeNull());
    expect(data().productCode).toBeUndefined();
    expect(api.recordChoice).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /53G··05/ }));
    await screen.findByRole('button', { name: 'Use this code' });
    fireEvent.keyDown(screen.getByLabelText(/Form/), { key: 'Enter' });
    fireEvent.keyDown(await screen.findByRole('option', { name: /Sticks/ }), { key: 'Enter' });
    press('Use this code');
    expect(data().productCode).toBe('53GK-05');
    expect(api.recordChoice.mock.calls).toEqual([[{ chosen: '53G--05', shown: ['53G--05'], model: 'm', version: 'v' }]]);
  });

  it('forgets a suggestion once the line it was made for says something else', async () => {
    api.suggest = true;
    api.suggestProductCode.mockResolvedValue({ status: 'needs_detail', chips: [], questions: [{ code: 'what_product', text: 'What exactly is the product?' }], intendedUse: null, model: 'm', verifyModel: 'm', version: 'v' });
    show([{ ...LINE, pga: [cosmetic({ productCode: undefined })] }]);
    press(/Open/);
    fireEvent.click(await screen.findByRole('button', { name: 'Suggest a code' }));
    expect(await screen.findByText('What exactly is the product?')).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/^Description/), { target: { value: 'Shampoo' } });
    expect(screen.queryByText('What exactly is the product?')).toBeNull();
    expect(screen.getByRole('button', { name: 'Suggest a code' })).toBeTruthy();
  });

  it('starts from the line, asks for what the kind of product needs, and says what is blank only when asked', async () => {
    api.check.mockResolvedValue({ issues: [issue({}), issue({ field: 'data.parties.MF', message: 'Add the Manufacturer of Goods.' })] });
    show([LINE]);
    press('Add FDA data');
    fireEvent.click(await screen.findByRole('combobox', { name: /Kind of product/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Cosmetics' }));
    expect(pga(0)).toMatchObject([{ agency: 'FDA', program: 'COS', data: { countryOfProduction: 'GB' } }]);
    expect(screen.getByRole('combobox', { name: /Manufacturer/ })).toBeTruthy();
    expect(screen.getByRole('combobox', { name: /Delivered to/ })).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: /Contact at the filer/ })).toBeNull();
    expect(await screen.findByText('Needs 2 fields')).toBeTruthy();
    expect(screen.queryByText('Add the Manufacturer of Goods.')).toBeNull();
    press('Show what is missing');
    expect(screen.getByText('Add the Manufacturer of Goods.')).toBeTruthy();
    expect(screen.getByLabelText(/Common name/).getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(screen.getByLabelText(/Common name/));
  });

  it('says at once what is wrong with something typed, and never drops a problem without a place', async () => {
    api.check.mockResolvedValue({ issues: [issue({ field: 'data.productCode', message: 'Industry 53 does not belong.' }), issue({ field: 'data.packaging', message: 'Add the packaging.' })] });
    show([{ ...LINE, pga: [cosmetic()] }]);
    fireEvent.click(await screen.findByRole('button', { name: 'Open' }));
    expect(await screen.findByText('Industry 53 does not belong.')).toBeTruthy();
    expect(screen.getByText('Add the packaging.')).toBeTruthy();
  });

  it("warns beside the product code when FDA's list does not have it", async () => {
    api.check.mockResolvedValue({ issues: [issue({ severity: 'warning', field: 'data.productCode', message: "FDA's list has no product code 53A--01." })] });
    show([{ ...LINE, pga: [cosmetic()] }]);
    fireEvent.click(await screen.findByRole('button', { name: 'Open' }));
    expect(await screen.findByText("FDA's list has no product code 53A--01.")).toBeTruthy();
  });

  it('puts one arrival time on every FDA line, and midnight as FDA writes it', async () => {
    show([{ ...LINE, pga: [cosmetic()] }, { ...LINE, pga: [cosmetic()] }, LINE]);
    fireEvent.click(screen.getAllByRole('button', { name: 'Open' })[0]);
    fireEvent.change(await screen.findByLabelText(/Expected arrival time/), { target: { value: '00:00' } });
    expect([data(0).arrivalTime, data(1).arrivalTime, pga(2)]).toEqual(['2400', '2400', undefined]);
  });

  it('takes an affirmation with its number, and one without', async () => {
    show([{ ...LINE, pga: [cosmetic()] }]);
    press('Open');
    await waitFor(() => screen.getByText('Affirmations of compliance'));
    await choose(/Add an affirmation/, /Cosmetic Registration/);
    fireEvent.change(screen.getByLabelText(/COS: Cosmetic Registration Number/), { target: { value: '123' } });
    await choose(/Add an affirmation/, /Entry Review/);
    expect(data().affirmations).toEqual([{ code: 'COS', value: '123' }, { code: 'ERR' }]);
    expect(screen.queryByRole('combobox', { name: /Add an affirmation/ })).toBeNull();
    press('Remove COS');
    expect(data().affirmations).toEqual([{ code: 'ERR' }]);
  });

  it('is removed only after asking', async () => {
    show([{ ...LINE, pga: [cosmetic()] }]);
    press('Open');
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    expect(pga(0)).toHaveLength(1);
    press('Remove it');
    expect(pga(0)).toEqual([]);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'FDA' })));
  });

  it('fills an empty form from a product described before', async () => {
    api.products.search.mockResolvedValue([{ id: 'p1', version: 1, description: 'Red lipstick', sku: 'L1', htsNumber: '3304100000', program: 'COS', processing: null, productCode: '53A--01', intendedUseCode: '980.000', tradeName: null, commonName: 'Lipstick', countryOfProduction: 'GB', affirmations: [], parties: [{ role: 'MF', partyId: 'f1', removed: false, party: FIRM }] }]);
    show([LINE]);
    press('Add FDA data');
    fireEvent.click(await screen.findByRole('button', { name: /Red lipstick/ }));
    expect(pga(0)).toMatchObject([{ program: 'COS', data: { productCode: '53A--01', parties: [{ role: 'MF', partyId: 'f1', party: { name: 'Maker Ltd' } }] } }]);
  });
});

describe('firms', () => {
  const open = async (over = {}) => { show([{ ...LINE, pga: [cosmetic(over)] }]); press('Open'); await screen.findByText('Firms'); };

  it('are chosen from the saved ones, without the boxes left blank', async () => {
    await open();
    await choose(/Manufacturer/, /Maker Ltd/);
    expect(data().parties).toEqual([{ role: 'MF', partyId: 'f1', party: { name: 'Maker Ltd', address1: '1 Mill Rd', city: 'Leeds', country: 'GB' } }]);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('combobox', { name: /Manufacturer/ })));
    // The first one offered is the firm already on this line.
    await choose(/Delivered to/, /Maker Ltd/);
    await waitFor(() => expect(data().parties.map((p) => p.role)).toEqual(['MF', 'DP']));
  });

  it('come from the entry: a saved one under that name, else a new one to complete', async () => {
    api.firms.search.mockResolvedValue([]);
    api.firms.add.mockResolvedValue({ party: { ...FIRM, id: 'f2', name: 'Importer LLC' } });
    await open();
    await choose(/Delivered to/, /Importer LLC/);
    const dialog = await screen.findByRole('dialog', { name: 'Add a firm' });
    expect((within(dialog).getByLabelText(/^Name/) as HTMLInputElement).value).toBe('Importer LLC');
    fireEvent.change(within(dialog).getByLabelText(/^City/), { target: { value: 'Leeds' } });
    press('Save and use', dialog);
    await waitFor(() => expect(data().parties).toMatchObject([{ role: 'DP', partyId: 'f2' }]));
    expect(api.firms.add.mock.calls[0][2]).toMatchObject({ name: 'Importer LLC', city: 'Leeds', address1: null });
  });

  it('show what the server refused next to its box, and keep what was typed', async () => {
    api.firms.search.mockResolvedValue([]);
    api.firms.add.mockRejectedValue({ body: { code: 'INVALID', issues: [{ field: 'party.identifiers.1.value', message: 'An FEI number has 1 to 10 digits.' }] } });
    await open();
    await choose(/Manufacturer/, /Add a new firm/);
    const dialog = await screen.findByRole('dialog', { name: 'Add a firm' });
    fireEvent.change(within(dialog).getByLabelText('FEI number'), { target: { value: 'abc' } });
    press('Save and use', dialog);
    expect(await within(dialog).findByText('An FEI number has 1 to 10 digits.')).toBeTruthy();
    expect(within(dialog).getByLabelText('FEI number').getAttribute('aria-invalid')).toBe('true');
    expect((within(dialog).getByLabelText('FEI number') as HTMLInputElement).value).toBe('abc');
  });

  describe('that load slowly', () => {
    const DP = { role: 'MF', partyId: 'f1', party: { name: 'Maker Ltd', country: 'GB' } };
    let answer: (firm: typeof FIRM) => void;
    const start = async () => {
      api.firms.get.mockReturnValue(new Promise((done) => { answer = done; }));
      show(['L1', 'L2', 'L3'].map((sku) => ({ ...LINE, sku, pga: [cosmetic({ parties: [DP] })] })));
      press('Open', panel(1));
      await screen.findByText('Firms');
      await choose(/Delivered to/, /Maker Ltd/);
    };
    it('do not land on another line when one is removed meanwhile', async () => {
      await start();
      fireEvent.click(screen.getAllByRole('button', { name: /Remove item/ })[1]);
      const confirm = screen.queryByRole('alertdialog');
      if (confirm) fireEvent.click(within(confirm).getAllByRole('button').at(-1)!);
      await waitFor(() => expect(latest.manifest![0]!.invoices!.flatMap((i) => i!.items!)).toHaveLength(2));
      await act(async () => answer(FIRM));
      expect([data(0), data(1)].map((d) => d.parties.map((p) => p.role))).toEqual([['MF'], ['MF']]);
    });
    it('change nothing once the step is left', async () => {
      await start();
      const before = latest;
      act(() => leave());
      await act(async () => answer(FIRM));
      expect(latest).toBe(before);
    });
    it('land where they were chosen otherwise', async () => {
      await start();
      await act(async () => answer(FIRM));
      expect(data(1).parties.map((p) => p.role)).toEqual(['MF', 'DP']);
    });
  });

  it('are corrected on every line that names them', async () => {
    const party = { name: 'Maker Ltd', country: 'GB' };
    api.firms.update.mockResolvedValue({ party: { ...FIRM, version: 2, city: 'York' } });
    const from = cosmetic({ parties: [{ role: 'MF', partyId: 'f1', party }] });
    show([{ ...LINE, pga: [from] }, { ...LINE, pga: [from] }, { ...LINE, pga: [cosmetic({ parties: [{ role: 'MF', partyId: 'f9', party }] })] }]);
    press('Open', panel(0));
    await screen.findByText('Firms');
    fireEvent.click(screen.getByRole('button', { name: 'Edit Maker Ltd' }));
    press('Save changes', await screen.findByRole('dialog', { name: 'Edit firm' }));
    await waitFor(() => expect([data(0), data(1), data(2)].map((d) => d.parties[0].party.city)).toEqual(['York', 'York', undefined]));
  });

  it('are corrected in every role they fill on the line', async () => {
    const party = { name: 'Maker Ltd', country: 'GB' };
    api.firms.update.mockResolvedValue({ party: { ...FIRM, version: 2, city: 'York' } });
    await open({ parties: [{ role: 'MF', partyId: 'f1', party }, { role: 'DP', partyId: 'f1', party }] });
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit Maker Ltd' })[0]);
    press('Save changes', await screen.findByRole('dialog', { name: 'Edit firm' }));
    await waitFor(() => expect(data().parties.map((p) => p.party.city)).toEqual(['York', 'York']));
  });
});

it('copies to the ticked lines of the same HTS number', async () => {
  show([{ ...LINE, pga: [cosmetic()] }, { ...LINE, sku: 'L2' }, { ...LINE, sku: 'L3', pga: [{ agency: 'FDA', disclaimer: 'A' }] }, { ...LINE, sku: 'L4', htsNumber: '3304990000' }]);
  press('Open', panel(0));
  fireEvent.click(await screen.findByRole('button', { name: 'Copy to other lines' }));
  const dialog = await screen.findByRole('dialog');
  // The same number can be another product, so nothing is ticked for them.
  const boxes = within(dialog).getAllByRole('checkbox');
  expect(boxes.map((c) => c.getAttribute('aria-checked'))).toEqual(['false', 'false']);
  expect((within(dialog).getByRole('button', { name: 'Copy' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(boxes[0]);
  expect(within(dialog).getByText('Its FDA data will be replaced.')).toBeTruthy();
  press('Copy to 1 line', dialog);
  expect(pga(1)).toEqual([cosmetic()]);
  expect(pga(2)).toEqual([{ agency: 'FDA', disclaimer: 'A' }]);
  expect(pga(3)).toBeUndefined();
});

describe('how far it is', () => {
  it('is Ready only once checked, and says when it could not check', async () => {
    show([{ ...LINE, pga: [cosmetic()] }]);
    expect(screen.getByText('Checking')).toBeTruthy();
    expect(await screen.findByText('Ready')).toBeTruthy();
  });
  it('is not Ready while the entry lacks something FDA needs, and says what', async () => {
    api.check.mockResolvedValue({ issues: [issue({ line: null, declaration: null, field: 'entry.dates.arrivalDate', message: 'FDA needs the arrival date on the entry.' })] });
    show([{ ...LINE, pga: [cosmetic()] }]);
    expect(await screen.findByText('Entry not complete')).toBeTruthy();
    expect(screen.getByText('FDA needs the arrival date on the entry.')).toBeTruthy();
    expect(screen.queryByText('Ready')).toBeNull();
  });
  it('opens what the API saved half made, and names a problem that has no box', async () => {
    api.check.mockResolvedValue({ issues: [issue({ field: 'processing', message: 'Choose the kind of food.' }), issue({ declaration: 1, field: 'disclaimer', message: 'Not with data.' })] });
    show([{ ...LINE, pga: [{ agency: 'FDA', program: 'COS', data: { productCode: '53A--01' } }, { agency: 'FDA', disclaimer: 'A' }] }]);
    fireEvent.click(await screen.findByRole('button', { name: 'Open' }));
    expect(await screen.findByText('Firms')).toBeTruthy();
    expect(await screen.findByText('Choose the kind of food.')).toBeTruthy();
    expect(screen.getByText('Not with data.')).toBeTruthy();
  });
  it('offers to save a product once, and not one already saved', async () => {
    api.products.add.mockRejectedValueOnce({ body: {} }).mockResolvedValue({});
    show([{ ...LINE, pga: [cosmetic()] }]);
    press('Open');
    const save = { name: 'Save this product for next time' };
    fireEvent.click(await screen.findByRole('button', save));
    await waitFor(() => expect(api.products.add).toHaveBeenCalledTimes(1));
    fireEvent.click(await screen.findByRole('button', save));
    await waitFor(() => expect(screen.queryByRole('button', save)).toBeNull());
    expect(api.products.add.mock.calls[1][0]).toBe(api.products.add.mock.calls[0][0]);
  });
  it('never says Ready after a failed check', async () => {
    api.check.mockRejectedValue(new Error('offline'));
    show([{ ...LINE, pga: [cosmetic()] }]);
    expect(await screen.findByText('Not checked')).toBeTruthy();
    api.check.mockResolvedValue({ issues: [] });
    press('Try again');
    expect(await screen.findByText('Ready')).toBeTruthy();
  });
  it('is on the review, line by line, with what the entry lacks once', async () => {
    api.check.mockResolvedValue({ issues: [issue({ line: null, declaration: null, field: 'entry.dates.arrivalDate', message: 'FDA needs the arrival date on the entry.' }), issue({ line: 1 })] });
    show([LINE, { ...LINE, pga: [cosmetic()] }, { ...LINE, pga: [{ agency: 'FDA', disclaimer: 'A' }] }], true);
    expect(await screen.findByText('Needs 1 field')).toBeTruthy();
    expect(screen.getAllByText('FDA needs the arrival date on the entry.')).toHaveLength(1);
    expect(screen.getByText('Line 2')).toBeTruthy();
    expect(screen.queryByText('Line 1')).toBeNull();
    expect(screen.getByText('Disclaimed')).toBeTruthy();
  });
});
