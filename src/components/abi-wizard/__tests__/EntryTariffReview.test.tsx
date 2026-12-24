/** The panel on Review: ask, compare, let the filer add, and say what the app cannot do. */
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ABIDocumentDraft, DutyCalcItemResult, DutyCalcRequest } from '@/api/client';
import { EntryTariffReview } from '../EntryTariffReview';
import { CN_BATTERY, CN_BATTERY_NOT_AUTO, CN_SWEATER, CN_WINDOW, VN_DRESSER } from './fixtures/rateAnswers';

const api = vi.hoisted(() => ({ calculate: vi.fn(), pgaLookup: vi.fn(), estimateDuty: vi.fn() }));
vi.mock('@/api/client', () => ({
  dutyCalculationApi: { calculate: api.calculate },
  complianceApi: { pgaLookup: api.pgaLookup },
  abiDocumentsApi: { estimateDuty: api.estimateDuty },
}));

const item = (hts: string, more: Record<string, unknown> = {}) => ({
  htsNumber: hts, description: 'Example goods', origin: { country: 'CN' },
  values: { currency: 'USD', exchangeRate: 1, totalValueOfGoods: 10000 }, quantity1: '500', ...more,
});
const entry = (...items: ReturnType<typeof item>[]) => ({
  entryType: '01', modeOfTransport: '11', dates: { entryDate: '20261229' }, manifest: [{ invoices: [{ items }] }],
}) as unknown as ABIDocumentDraft;

let draft: ABIDocumentDraft;
let edit: (d: ABIDocumentDraft) => void;
const patched = vi.fn();
function Host({ start }: { start: ABIDocumentDraft }) {
  const [value, setValue] = useState(start);
  draft = value;
  edit = setValue;
  return <EntryTariffReview docId="e1" value={value} onChange={(p) => { patched(p); setValue((v) => ({ ...v, ...p })); }} />;
}
const show = (start: ABIDocumentDraft) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Host start={start} /></QueryClientProvider>,
);
const numbers = () => draft.manifest!.flatMap((m) => m.invoices!.flatMap((i) => i.items!.map((it) => it.additionalHtsNumbers ?? [])));
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const check = () => press('Check additional tariffs');
const line = (n: number) => within(screen.getByRole('listitem', { name: `Line ${n}` }));
const answers = (...all: DutyCalcItemResult[]) => api.calculate.mockImplementation(async (b: DutyCalcRequest) => ({
  data: { items: b.items.map((i) => (i.isAutoPartExempt && i.hts === '8507600090' ? CN_BATTERY_NOT_AUTO : all.find((a) => a.classification.hts === i.hts)!)) },
}));

beforeEach(() => {
  vi.resetAllMocks();
  api.pgaLookup.mockImplementation(async (hts: string) => ({ hts, flags: [], matched: false }));
  api.estimateDuty.mockResolvedValue({ data: { estimable: false, issues: [] } });
});

describe('the check', () => {
  it('never runs by itself, and says nothing goes to CBP', async () => {
    show(entry(item('9403509080', { origin: { country: 'VN' } })));
    expect(screen.getByText(/Nothing is sent to CBP/)).toBeInTheDocument();
    await act(async () => undefined);
    expect(api.calculate).not.toHaveBeenCalled();
  });

  it('lists what may be missing and adds only the one the filer picks', async () => {
    answers(CN_SWEATER);
    show(entry(item('6110202079')));
    check();
    expect(await screen.findByText('9903.88.15')).toBeInTheDocument();
    const row = line(1);
    expect(row.getByText('Section 301 - China (Lists 1-4)')).toBeInTheDocument();
    expect(row.getByText('12.5%, $1,250.00 duty, CSMS 69326983')).toBeInTheDocument();
    expect(patched).not.toHaveBeenCalled();
    press('Add 9903.05.31 to line 1');
    expect(numbers()).toEqual([['99030531']]);
    expect(row.queryByRole('button', { name: 'Add 9903.05.31 to line 1' })).not.toBeInTheDocument();
    expect(row.getByRole('button', { name: 'Add 9903.88.15 to line 1' })).toBeInTheDocument();
    expect(api.calculate).toHaveBeenCalledTimes(1);
  });

  it('asks about auto parts before it shows that line, and shows the others', async () => {
    answers(CN_BATTERY, VN_DRESSER);
    show(entry(item('8507600090'), item('9403509080', { origin: { country: 'VN' } })));
    check();
    expect(await screen.findByRole('group', { name: 'Are the goods on line 1 auto parts?' })).toBeInTheDocument();
    expect(screen.queryByText('9903.91.06')).not.toBeInTheDocument();
    expect(screen.getByText('9903.05.84')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: 'No' }));
    press('Show the results');
    expect(await screen.findByText('9903.91.06')).toBeInTheDocument();
    expect(screen.queryByText('9903.94.05')).not.toBeInTheDocument();
    const again = api.calculate.mock.calls.at(-1)![0] as DutyCalcRequest;
    expect(again.items).toHaveLength(1);
    expect(again.items[0].isAutoPartExempt).toBe(true);
  });

  it('keeps the auto parts tariff on a yes, with the exemption it brings', async () => {
    answers(CN_BATTERY);
    show(entry(item('8507600090')));
    check();
    fireEvent.click(await screen.findByRole('radio', { name: 'Yes' }));
    press('Show the results');
    expect(await screen.findByText('9903.94.05')).toBeInTheDocument();
    expect(screen.getByText('0%, no added duty, CSMS 69326983. An exemption number: CBP still needs it on the line.')).toBeInTheDocument();
    expect(api.calculate).toHaveBeenCalledTimes(1);
  });

  it('asks to look again at a number it did not return, without calling it wrong', async () => {
    answers(VN_DRESSER);
    show(entry(item('9403509080', { origin: { country: 'VN' }, additionalHtsNumbers: ['99030584', '99038803'] })));
    check();
    expect(await screen.findByText(/Check this: 9903.88.03/)).toBeInTheDocument();
    expect(screen.getByText(/found no missing numbers on this line/)).toBeInTheDocument();
    expect(numbers()).toEqual([['99030584', '99038803']]);
  });

  it('never says that no tariff applies', async () => {
    answers({ ...VN_DRESSER, subheadings: [] });
    show(entry(item('9403509080', { origin: { country: 'VN' } })));
    check();
    expect(await screen.findByText(/found no missing numbers on this line/)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/none apply|no tariffs apply/i);
    expect(screen.getByText(/It can miss numbers. You decide/)).toBeInTheDocument();
  });

  it('says when it could not reach the lookup, and shows no finding', async () => {
    api.calculate.mockRejectedValue(new Error('CustomsCity timeout'));
    show(entry(item('9403509080')));
    check();
    expect(await screen.findByRole('alert')).toHaveTextContent('The rate lookup did not answer. Nothing was checked. Try again.');
    expect(document.body.textContent).not.toMatch(/CustomsCity|no missing/i);
  });

  it('says what a line needs before it can be checked', async () => {
    show(entry(item('850760', { origin: { country: '' } })));
    check();
    expect(await screen.findByText('Not checked. This line needs a 10-digit HTS number and a country of origin.')).toBeInTheDocument();
  });

  it('clears the results when a line changes, also when the answer is still on its way', async () => {
    answers(VN_DRESSER);
    show(entry(item('9403509080', { origin: { country: 'VN' } })));
    check();
    await screen.findByText('9903.05.84');
    act(() => edit(entry(item('9403509080', { origin: { country: 'VN' }, values: { currency: 'USD', totalValueOfGoods: 1 } }))));
    expect(screen.queryByText('9903.05.84')).not.toBeInTheDocument();
    expect(screen.getByText('The lines changed since the last check. Check them again.')).toBeInTheDocument();

    let arrive!: (v: unknown) => void;
    api.calculate.mockImplementation(() => new Promise((r) => { arrive = r; }));
    check();
    act(() => edit(entry(item('9403509080', { origin: { country: 'VN' } }))));
    await act(async () => arrive({ data: { items: [VN_DRESSER] } }));
    expect(screen.queryByText('9903.05.84')).not.toBeInTheDocument();
  });

  it('shows amounts only in dollars', async () => {
    answers(VN_DRESSER);
    show(entry(item('9403509080', { origin: { country: 'VN' }, values: { currency: 'EUR', totalValueOfGoods: 10000 } })));
    check();
    expect(await screen.findByText('12.5%, CSMS 69326983')).toBeInTheDocument();
  });

  it('warns that the cotton fee is left out', async () => {
    answers(CN_SWEATER);
    show(entry(item('6110202079')));
    check();
    expect(await screen.findByText(/cotton fee.*\$5\.81.*estimate leaves it out.*does not support entries with cotton fee goods yet/)).toBeInTheDocument();
  });

  it('says when metal content is missing', async () => {
    answers(CN_WINDOW);
    show(entry(item('7610100010')));
    check();
    expect(await screen.findByText(/does not say how much metal/)).toBeInTheDocument();
  });

  it('compares the two duty figures once the numbers match', async () => {
    answers(VN_DRESSER);
    const priced = (dutyCents: number) => ({ data: { estimable: true, totals: {}, lines: [{ lineNumber: 1, htsNumbers: ['99030584', '9403509080'], valueDollars: 10000, dutyCents }] } });
    api.estimateDuty.mockResolvedValue(priced(125000));
    const done = entry(item('9403509080', { origin: { country: 'VN' }, additionalHtsNumbers: ['99030584'] }));
    const { unmount } = show(done);
    check();
    expect(await screen.findByText('The entry\'s estimate and the check agree on this line: $1,250.00 duty.')).toBeInTheDocument();
    unmount();
    api.estimateDuty.mockResolvedValue(priced(0));
    show(done);
    check();
    expect(await screen.findByText(/estimate has \$0\.00 duty on this line and the check has \$1,250\.00/)).toBeInTheDocument();
  });
});

describe('what the app cannot send', () => {
  const FDA = { flags: [{ agency: 'FDA', name: 'Food', action: 'FDA Prior Notice if the item is food' }, { agency: 'CBP', name: 'Art', action: 'x' }], matched: true };

  it('warns about agency goods without the button, and takes an acknowledgement', async () => {
    api.pgaLookup.mockResolvedValue(FDA);
    show(entry(item('0306170041'), item('0306170041')));
    const box = within(await screen.findByRole('region', { name: 'These goods may need data for another agency' }));
    expect(box.getByText(/Lines 1 and 2/)).toBeInTheDocument();
    expect(box.getByText(/may need FDA data/)).toBeInTheDocument();
    expect(box.getByText(/cannot send.*hold or reject/)).toBeInTheDocument();
    expect(box.getByText(/hints from the HTS number/)).toBeInTheDocument();
    expect(api.pgaLookup).toHaveBeenCalledTimes(1);
    const tick = box.getByRole('checkbox');
    fireEvent.click(tick);
    expect(tick).toBeChecked();
    act(() => edit(entry(item('0306170099'))));
    await waitFor(() => expect(screen.getByRole('checkbox')).not.toBeChecked());
  });

  it('adds the agencies the check returns', async () => {
    answers(CN_BATTERY_NOT_AUTO);
    show(entry(item('8507600090', { autoPartsExemption: 'Y' })));
    await act(async () => undefined);
    expect(screen.queryByRole('region', { name: /another agency/ })).not.toBeInTheDocument();
    check();
    expect(await screen.findByText(/may need FDA data/)).toBeInTheDocument();
    expect(screen.getByText(/Tariff flag FD1/)).toBeInTheDocument();
  });

  it('does not stay silent when the agency hints cannot be loaded', async () => {
    api.pgaLookup.mockRejectedValue(new Error('x'));
    show(entry(item('0306170041')));
    expect(await screen.findByText(/Could not load the agency hints/)).toBeInTheDocument();
  });

  it('warns about steel and aluminum countries when a line carries a metals number', async () => {
    show(entry(item('7610100010', { additionalHtsNumbers: ['99038203'] })));
    const box = within(screen.getByRole('region', { name: 'CBP asks where this metal was made' }));
    expect(box.getByText(/Line 1/)).toBeInTheDocument();
    expect(box.getByText(/9903\.82\.03/)).toBeInTheDocument();
    expect(box.getByText(/melt and pour.*smelt.*cast/)).toBeInTheDocument();
    expect(box.getByText(/file this entry in another system/i)).toBeInTheDocument();
    expect(box.getByRole('checkbox')).toBeInTheDocument();
  });

  it('warns when the check returns one', async () => {
    answers(CN_WINDOW);
    show(entry(item('7610100010', { aluminumPercentage: 100 })));
    expect(screen.queryByRole('region', { name: /metal/ })).not.toBeInTheDocument();
    check();
    expect(await screen.findByRole('region', { name: 'CBP asks where this metal was made' })).toBeInTheDocument();
  });
});
