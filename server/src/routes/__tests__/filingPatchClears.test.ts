/** On a draft, a field left out keeps its value; an empty or null one is cleared. */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Prisma } from '@prisma/client';

const { prisma } = vi.hoisted(() => {
  const tables = { filing: { findFirst: vi.fn(), updateMany: vi.fn(async () => ({ count: 1 })) }, $queryRaw: vi.fn(async () => []) };
  return { prisma: { ...tables, $transaction: async (run: (tx: unknown) => unknown) => run(tables) } };
});
vi.mock('../../config/database.js', () => ({ prisma }));
vi.mock('../../config/logger.js', () => ({ default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

import router from '../filings.js';
import { isfEditsToRow } from '../../services/cbp/isfLifecycle.js';
import { buildIsf } from '../../abi-engine/isf/builder.js';
import { mapFilingToIsfInput, type PlatformIsfFiling } from '../../abi-engine/isf/fromFiling.js';

interface Layer { route?: { path: string; methods: Record<string, boolean>; stack: { handle: (...a: unknown[]) => unknown }[] } }
const patch = (router as unknown as { stack: Layer[] }).stack.find((l) => l.route?.path === '/:id' && l.route.methods.patch)!.route!.stack.at(-1)!.handle;
const res = () => ({ statusCode: 200, status(c: number) { this.statusCode = c; return this; }, json: vi.fn() });

const party = (name: string) => ({ name, address1: '1 Harbor Road', city: 'Ningbo', country: 'CN' });
const DEPARTURE = new Date('2026-12-10T00:00:00Z');
const LADING = new Date('2026-12-08T00:00:00Z');
const draft = {
  id: 'f1', orgId: 'o1', status: 'draft', filingType: 'ISF-10', importerNumber: '12-3456789', consigneeNumber: '12-3456789',
  masterBol: 'MAEU1234567', houseBol: 'HLCU7654321', houseBillScac: 'HLCU', scacCode: 'MAEU', bondType: 'continuous',
  buyer: party('Buyer'), seller: party('Seller'), shipToParty: party('Dock'), consolidator: party('Pack'), containerStuffingLocation: party('Stuff'), manufacturer: [party('Maker')],
  commodities: [{ htsCode: '847130', countryOfOrigin: 'CN' }], containers: [],
  estimatedDeparture: DEPARTURE, estimatedLading: LADING, filingDeadline: new Date('2026-12-07T00:00:00Z'),
};
/** What the PATCH writes; a key that is undefined leaves its column alone. */
const written = async (body: unknown) => {
  const r = res();
  await patch({ user: { id: 'u1', orgId: 'o1' }, headers: {}, params: { id: 'f1' }, body }, r, vi.fn());
  expect(r.statusCode).toBe(200);
  return (prisma.filing.updateMany.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0].data;
};
/** The draft as stored after the write. */
const after = (row: object, data: Record<string, unknown>) => ({ ...row, ...Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined)) });
const billLines = (row: unknown) => buildIsf(mapFilingToIsfInput(row as PlatformIsfFiling, { action: 'A' }))
  .filter((l) => /^SF(15|20)/.test(l)).map((l) => l.trimEnd());

beforeEach(() => { vi.clearAllMocks(); prisma.filing.findFirst.mockResolvedValue(draft); });

describe('PATCH /filings/:id', () => {
  it.each([[null], ['']])('clears a text field sent as %j', async (empty) => {
    expect(await written({ vesselName: empty, houseBol: empty, houseBillScac: empty })).toMatchObject({ vesselName: null, houseBol: null, houseBillScac: null });
  });

  it.each([[null], ['']])('clears a party sent as %j', async (empty) => {
    expect((await written({ seller: empty })).seller).toBe(Prisma.DbNull);
  });

  it.each([[null], ['']])('clears a date sent as %j and moves the cutoff with it', async (empty) => {
    // Without the lading date the cutoff is estimated from departure again.
    expect(await written({ estimatedLading: empty })).toMatchObject({ estimatedLading: null, filingDeadline: new Date('2026-12-08T00:00:00Z') });
    vi.clearAllMocks();
    expect(await written({ estimatedLading: empty, estimatedDeparture: empty })).toMatchObject({ estimatedDeparture: null, filingDeadline: null });
  });

  it('leaves what is not sent alone', async () => {
    const data = await written({ voyageNumber: '12E' });
    expect(Object.keys(data).filter((k) => data[k] !== undefined)).toEqual(['voyageNumber']);
  });

  it('drops the house bill from the draft and the CBP message when the bill becomes a regular one', async () => {
    expect(billLines(draft)[0]).toBe('SF15BMHLCU7654321');
    const row = after(draft, await written({ houseBol: null, houseBillScac: null }));
    expect(billLines(row)).toEqual(['SF15OBMAEU1234567']);
    // An amendment sends the removed bill as empty text.
    expect(billLines({ ...draft, houseBol: '', houseBillScac: '' })).toEqual(['SF15OBMAEU1234567']);
  });

  it('files the house bill, with the master as its reference, when a regular bill becomes a house bill', async () => {
    const regular = { ...draft, houseBol: null, houseBillScac: null };
    expect(billLines(regular)).toEqual(['SF15OBMAEU1234567']);
    prisma.filing.findFirst.mockResolvedValue(regular);
    const row = after(regular, await written({ houseBol: 'HLCU7654321' }));
    const lines = billLines(row);
    expect(lines[0]).toBe('SF15BMHLCU7654321');
    expect(lines[1]).toMatch(/^SF20.*MAEU1234567/);
    expect(lines.join()).not.toContain('SF15OB');
  });

  describe('a regular bill stored as both master and house', () => {
    const twice = { ...draft, masterBol: 'MAEU123456789', houseBol: 'MAEU123456789', houseBillScac: null };

    it('is filed under its new number once the draft is changed', async () => {
      prisma.filing.findFirst.mockResolvedValue(twice);
      const row = after(twice, await written({ masterBol: 'MAEU999999999', houseBol: null }));
      expect(billLines(row)).toEqual(['SF15OBMAEU999999999']);
    });

    it('is amended to its new number', () => {
      const edits = isfEditsToRow({ masterBol: 'MAEU999999999', houseBol: '' }, twice);
      expect(billLines({ ...twice, ...edits })).toEqual(['SF15OBMAEU999999999']);
    });
  });
});
