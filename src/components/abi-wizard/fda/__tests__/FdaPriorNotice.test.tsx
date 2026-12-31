/** Prior Notice, packaging, FSVP and canned food in the real Invoices step (docs/specs/fda-pga.md, task 8). */
import { useState } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ABIDocumentDraft } from '@/api/client';
import type { FdaChoice, FdaLineData, PgaDraftIssue } from '@/types/pga';

const api = vi.hoisted(() => ({ check: vi.fn(), firms: { search: vi.fn(), get: vi.fn(), add: vi.fn(), update: vi.fn() } }));
vi.mock('@/hooks/useAuth', () => ({ useCurrentUser: () => ({ data: { role: 'admin', features: { fdaPga: true } } }) }));
vi.mock('@/api/client', () => ({
  fdaApi: { productCodes: vi.fn().mockResolvedValue({ industries: [], usedBefore: [], known: [] }) },
  pgaApi: { pastRefusals: async () => ({ since: null, upTo: null, firms: [] }), fdaChoices: vi.fn(async () => ({ choices: CHOICES })), check: api.check, fdaHints: vi.fn().mockResolvedValue({ hinted: [] }), firms: api.firms, products: { search: vi.fn().mockResolvedValue([]), add: vi.fn() } },
}));

import Step5Invoices from '../../Step5Invoices';
import { FdaReview } from '../FdaReview';

const role = (code: string, need: 'required' | 'oneOf' | 'conditional', processing?: string[]) => ({ code, description: code, need, ...(processing && { processing }) });
const units = { containers: [{ code: 'CS', description: 'Case' }, { code: 'BO', description: 'Bottle, cylindrical' }], base: [{ code: 'KG', description: 'Kilograms' }, { code: 'FOZ', description: 'Fluid ounces' }] };
const processing = [{ code: 'NSF', description: 'x' }, { code: 'PRO', description: 'x' }];
const COMMON = [
  { code: 'FCE', description: 'Food Canning Establishment', takesValue: true }, { code: 'VOL', description: 'Volume of container', takesValue: true },
  { code: 'FSX', description: 'FSVP exempt', takesValue: false }, { code: 'RNE', description: 'Research or evaluation', takesValue: false },
];
const CHOICES: FdaChoice[] = [
  {
    id: 'FOO_PN', program: 'FOO', processing, intendedUse: [], units, roles: [role('UC', 'required'), role('MF', 'oneOf', ['PRO']), role('DFI', 'oneOf', ['NSF']), role('FDC', 'oneOf', ['NSF']), role('FSV', 'conditional')],
    affirmations: [{ code: 'FME', description: 'Exemption', takesValue: true, role: 'MF', values: [{ code: 'C', description: 'Facility is a restaurant' }] }, { code: 'PFR', description: 'Food facility registration', takesValue: true, role: 'MF' }, ...COMMON],
    facts: [
      { fact: 'vesselName', label: 'Vessel name', modes: ['12'] }, { fact: 'voyageNumber', label: 'Voyage number', modes: ['10', '11', '12'], optional: true }, { fact: 'voyageNumber', label: 'Flight number', modes: ['40', '41'] },
      { fact: 'containers', label: 'Container numbers', modes: ['11', '21', '31', '41'] },
    ],
  },
  { id: 'FOO_NON_PN', program: 'FOO', processing, intendedUse: [], units, roles: [role('MF', 'required'), role('DP', 'required'), role('FSV', 'conditional')], affirmations: COMMON },
];
const FIRM = { id: 'f1', version: 1, name: 'Maker Ltd', address1: '1 Mill Rd', address2: null, aptSuite: null, city: 'Leeds', stateProvince: null, zip: null, country: 'GB', identifiers: [{ type: 'FFR', value: '12345678901' }], contact: { name: null, phone: null, email: null } };
const LINE = { sku: 'L1', htsNumber: '1704903550', description: 'Sweets', origin: { country: 'GB' }, quantity1: '500 KG' };
const issue = (field: string, message: string, over: Partial<PgaDraftIssue> = {}): PgaDraftIssue => ({ line: 0, declaration: 0, field, severity: 'error', code: 'X', message, ...over });
const maker = { role: 'MF', partyId: 'f1', party: { name: 'Maker Ltd', country: 'GB' } };
const food = (over: object = {}, processing_ = 'PRO') => ({ agency: 'FDA', program: 'FOO', processing: processing_, data: { productCode: '33LGT07', commonName: 'Sweets', countryOfProduction: 'GB', parties: [], priorNotice: { kind: 'inEntry' }, ...over } });

let latest: ABIDocumentDraft;
function show(items: object[], over: object = {}, review = false) {
  function Harness() {
    const [draft, setDraft] = useState({ entryType: '01', modeOfTransport: '11', manifest: [{ invoices: [{ countryOfExport: 'BE', items }] }], ...over } as unknown as ABIDocumentDraft);
    latest = draft;
    return review ? <FdaReview draft={draft} /> : <Step5Invoices value={draft} onChange={(patch) => setDraft((d) => ({ ...d, ...patch }))} />;
  }
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Harness /></QueryClientProvider>);
}
const data = (line = 0) => latest.manifest!.flatMap((m) => m!.invoices!.flatMap((i) => i!.items!))[line]!.pga![0].data as FdaLineData;
const press = (name: string | RegExp, n = 0) => fireEvent.click(screen.getAllByRole('button', { name })[n]);
const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
/** Focus goes back to the box once its list is closed; until then a next list would be closed by it. */
const choose = async (label: RegExp, option: RegExp) => {
  const box = screen.getByRole('combobox', { name: label });
  fireEvent.click(box);
  fireEvent.click((await screen.findAllByRole('option', { name: option }))[0]);
  await waitFor(() => expect(!box.isConnected || document.activeElement === box).toBe(true));
};
const open = async (items: object[], over: object = {}) => { show(items, over); press('Open'); await screen.findByText('Firms'); };

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never;
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
});
beforeEach(() => {
  vi.clearAllMocks();
  api.check.mockResolvedValue({ issues: [] });
  api.firms.search.mockResolvedValue([FIRM]);
  api.firms.get.mockResolvedValue(FIRM);
});

describe('Prior Notice', () => {
  it('goes with the entry when food is chosen, from the country the invoice was exported from', async () => {
    show([LINE]);
    press('Add FDA data');
    await screen.findByRole('combobox', { name: /Kind of product/ });
    await choose(/Kind of product/, /Food: processed/);
    expect(data()).toMatchObject({ priorNotice: { kind: 'inEntry' }, countryOfShipment: 'BE' });
    expect((await screen.findByRole('radio', { name: /File it with this entry/ })).getAttribute('aria-checked')).toBe('true');
  });

  it('asks for what the way the goods travel needs, and shares it with every line', async () => {
    await open([{ ...LINE, pga: [food()] }, { ...LINE, pga: [food()] }]);
    type(/Voyage number/, '82e');
    type(/Container numbers/, 'maeu 123456-7, tclu7654321');
    expect([data(0).priorNotice, data(1).priorNotice]).toEqual(Array(2).fill({ kind: 'inEntry', voyageNumber: '82E', containers: ['MAEU1234567', 'TCLU7654321'] }));
    expect((screen.getByLabelText(/Container numbers/) as HTMLInputElement).value).toBe('maeu 123456-7, tclu7654321');
    expect(screen.queryByLabelText(/Flight number/)).toBeNull();
    expect(screen.queryByLabelText(/Vessel name/)).toBeNull();
  });

  it('asks for the flight by air, and first for the way the goods travel when that is not known', async () => {
    await open([{ ...LINE, pga: [food()] }], { modeOfTransport: '40' });
    expect(screen.getByLabelText(/Flight number/)).toBeTruthy();
    expect(screen.queryByLabelText(/Container numbers/)).toBeNull();
  });
  it('says where to choose the way the goods travel', async () => {
    await open([{ ...LINE, pga: [food()] }], { modeOfTransport: undefined });
    expect(screen.getByText(/Choose the mode of transport/)).toBeTruthy();
  });

  it('takes the number of one already filed, digits only, and drops what went with the entry', async () => {
    await open([{ ...LINE, pga: [food({ countryOfShipment: 'GB' })] }]);
    fireEvent.click(screen.getByRole('radio', { name: /Already filed/ }));
    type(/Confirmation number/, '1234-5678-9012');
    expect(data().priorNotice).toEqual({ kind: 'filed', confirmationNumber: '123456789012' });
    expect(data()).not.toHaveProperty('countryOfShipment');
    expect(screen.queryByLabelText(/Container numbers/)).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: /not need one/ }));
    expect(data()).not.toHaveProperty('priorNotice');
    // A wrong click: what was typed is still there.
    fireEvent.click(screen.getByRole('radio', { name: /Already filed/ }));
    expect(data().priorNotice).toEqual({ kind: 'filed', confirmationNumber: '123456789012' });
  });

  it('warns about the timing without blocking, and says a problem that has no box here', async () => {
    api.check.mockResolvedValue({ issues: [issue('data.priorNotice', 'Arrival is in 3 hours.', { severity: 'warning' }), issue('data.priorNotice.vesselName', 'Prior Notice by water needs the vessel name.')] });
    await open([{ ...LINE, pga: [food()] }]);
    expect(await screen.findByText('Arrival is in 3 hours.')).toBeTruthy();
    expect(screen.getByText('Prior Notice by water needs the vessel name. Add it on the Manifest step.')).toBeTruthy();
  });

  it('is on the review with how it is filed, and its warning', async () => {
    api.check.mockResolvedValue({ issues: [issue('data.priorNotice', 'Arrival is in 3 hours.', { severity: 'warning' })] });
    show([{ ...LINE, pga: [food()] }, { ...LINE, pga: [food({ priorNotice: { kind: 'filed', confirmationNumber: '123456789012' } })] }], {}, true);
    expect(await screen.findByText('Prior Notice goes with this entry.')).toBeTruthy();
    expect(screen.getByText('Prior Notice already filed: 123456789012.')).toBeTruthy();
    expect(await screen.findByText('Arrival is in 3 hours.')).toBeTruthy();
  });
});

describe('who made it', () => {
  it('brings its registration along, once', async () => {
    await open([{ ...LINE, pga: [food()] }]);
    await choose(/Manufacturer/, /Maker Ltd/);
    expect(data().affirmations).toEqual([{ code: 'PFR', value: '12345678901', role: 'MF' }]);
    // The firm in the other role is offered once, not again among the saved ones.
    fireEvent.click(screen.getByRole('combobox', { name: /Delivered to/ }));
    expect(await screen.findAllByRole('option', { name: /Maker Ltd/ })).toHaveLength(1);
    expect(await screen.findByText('No other saved firms.')).toBeTruthy();
  });

  it('is the grower or the consolidator of food in its natural state, in place of a maker named before', async () => {
    await open([{ ...LINE, pga: [food({ parties: [maker] }, 'NSF')] }]);
    await choose(/Who grew it/, /Grower/);
    expect(data().parties).toEqual([]);
    await choose(/^Grower/, /Maker Ltd/);
    expect(data().parties.map((p) => p.role)).toEqual(['DFI']);
  });

  it('gives its registration or the reason it has none', async () => {
    api.check.mockResolvedValue({ issues: [issue('data.affirmations.PFR', 'Add the registration.')] });
    await open([{ ...LINE, pga: [food({ parties: [maker] })] }]);
    const pfr = await screen.findByLabelText(/PFR: Food facility registration/);
    expect(pfr.getAttribute('aria-invalid')).toBe('true');
    fireEvent.change(pfr, { target: { value: '1' } });
    expect(data().affirmations).toEqual([{ code: 'PFR', value: '1', role: 'MF' }]);
    expect(screen.getByLabelText(/PFR: Food facility registration/)).toBe(pfr);
    expect(screen.queryByRole('combobox', { name: /FME/ })).toBeNull();
    fireEvent.change(pfr, { target: { value: '' } });
    expect(data().affirmations).toEqual([]);
    await choose(/FME/, /restaurant/);
    expect(data().affirmations).toEqual([{ code: 'FME', value: 'C', role: 'MF' }]);
  });
});

describe('the FSVP importer', () => {
  it('is named, or the reason there is none is', async () => {
    api.check.mockResolvedValue({ issues: [issue('data.parties.FSV', 'Add the FSVP importer.')] });
    await open([{ ...LINE, pga: [food()] }]);
    expect(await screen.findByRole('combobox', { name: /^FSVP importer/ })).toBeTruthy();
    await choose(/Does the FSVP rule apply/, /exempt/i);
    expect(data().affirmations).toEqual([{ code: 'FSX' }]);
    expect(screen.queryByRole('combobox', { name: /^FSVP importer/ })).toBeNull();
    await choose(/Does the FSVP rule apply/, /Yes/);
    expect(data().affirmations).toEqual([]);
  });
});

describe('packaging', () => {
  it('takes the amount on the line, only when asked to', async () => {
    await open([{ ...LINE, pga: [food()] }]);
    expect(data().packaging).toBeUndefined();
    press('Use 500 KG from the line');
    expect(data().packaging).toEqual([{ quantityHundredths: 50000, uom: 'KG' }]);
  });

  it('goes from the largest package to the amount in the smallest', async () => {
    await open([{ ...LINE, pga: [food()] }]);
    type(/How many/, '1,000');
    await choose(/^Unit/, /Case/);
    type(/In each case/i, '24.5');
    await choose(/^Unit 2/, /Kilograms/);
    expect(data().packaging).toEqual([{ quantityHundredths: 100000, uom: 'CS' }, { quantityHundredths: 2450, uom: 'KG' }]);
    press('Remove level 1');
    expect(data().packaging).toEqual([{ quantityHundredths: 2450, uom: 'KG' }]);
  });

  it('does not bring a number to the line that moves up when one is removed', async () => {
    const filed = (n: string) => food({ priorNotice: { kind: 'filed', confirmationNumber: n } });
    await open([{ ...LINE, pga: [filed('111111111111')] }, { ...LINE, sku: 'L2', pga: [food()] }]);
    fireEvent.click(screen.getByRole('radio', { name: /File it with this entry/ }));
    press(/Remove item/);
    const yes = screen.queryByRole('alertdialog');
    if (yes) fireEvent.click(within(yes).getAllByRole('button').at(-1)!);
    await waitFor(() => expect(latest.manifest![0]!.invoices![0]!.items).toHaveLength(1));
    if (!screen.queryByText('Firms')) press('Open');
    fireEvent.click(await screen.findByRole('radio', { name: /Already filed/ }));
    expect(data().priorNotice).toEqual({ kind: 'filed', confirmationNumber: '' });
  });

  it('keeps the carrier box while it is blank for a moment, and ties a wrong choice to the choices', async () => {
    api.check.mockResolvedValue({ issues: [issue('data.priorNotice', 'This product needs a Prior Notice.')] });
    await open([{ ...LINE, pga: [food({ priorNotice: { kind: 'inEntry', carrierName: 'MAERSK' } })] }]);
    const box = screen.getByLabelText(/Carrier name/);
    type(/Carrier name/, '');
    expect(screen.getByLabelText(/Carrier name/)).toBe(box);
    await screen.findByText('This product needs a Prior Notice.');
    const group = screen.getByRole('radiogroup', { name: 'Prior Notice' });
    expect(group.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(group.getAttribute('aria-describedby')!)?.textContent).toContain('needs a Prior Notice');
  });

  it('finds everything as it was after a wrong kind of product', async () => {
    const was = food({ countryOfShipment: 'GB', parties: [{ ...maker, role: 'DFI' }], packaging: [{ quantityHundredths: 50000, uom: 'KG' }] }, 'NSF');
    await open([{ ...LINE, pga: [was] }]);
    await choose(/Kind of product/, /Food: processed/);
    expect(data().parties).toEqual([]);
    await choose(/Kind of product/, /Food: natural/);
    expect(data()).toEqual(was.data);
  });

  it('says at its first box that nothing is given', async () => {
    api.check.mockResolvedValue({ issues: [issue('data.packaging', 'Add the packaging.')] });
    await open([{ ...LINE, pga: [food()] }]);
    expect(await screen.findByText('Add the packaging.')).toBeTruthy();
    expect(screen.getByLabelText(/How many/).getAttribute('aria-invalid')).toBe('true');
  });

  it('keeps lot numbers as a list', async () => {
    await open([{ ...LINE, pga: [food()] }]);
    type(/Lot numbers/, 'Lot 1, Lot 2');
    expect(data().lotNumbers).toEqual(['Lot 1', 'Lot 2']);
    type(/Lot numbers/, '');
    expect(data()).not.toHaveProperty('lotNumbers', expect.anything());
  });
});

describe('canned food', () => {
  it('gives the volume of the can, or its size in inches and sixteenths', async () => {
    api.check.mockResolvedValue({ issues: [issue('data.affirmations.VOL', 'Needs the volume.'), issue('data.affirmations.FCE', 'Needs the establishment.')] });
    await open([{ ...LINE, pga: [food()] }]);
    expect(await screen.findByLabelText(/FCE: Food Canning Establishment/)).toBeTruthy();
    await choose(/Size of the container/, /Round/);
    type(/Diameter, inches/, '3');
    await choose(/Diameter, sixteenths/, /^7\/16/);
    type(/Height, inches/, '4');
    expect(data().containerDimensions).toEqual(['0307', '0400']);
    expect(screen.queryByLabelText(/VOL: Volume/)).toBeNull();
    await choose(/Size of the container/, /volume/i);
    expect(data().containerDimensions).toBeUndefined();
  });
});

it('says what a copy leaves behind', async () => {
  await open([{ ...LINE, pga: [food({ packaging: [{ quantityHundredths: 1, uom: 'KG' }] })] }, { ...LINE, sku: 'L2' }]);
  press('Copy to other lines');
  expect(within(await screen.findByRole('dialog')).getByText(/Packaging and lot numbers are not copied/)).toBeTruthy();
  await waitFor(() => expect(api.check).toHaveBeenCalled());
});
