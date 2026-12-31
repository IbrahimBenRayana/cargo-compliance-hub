/** Past import refusals of a firm, on a real database (docs/specs/fda-pga.md, "Past refusals of a firm"). */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { serve } from '../../__dbtests__/http.js';
import { makeOrg } from '../../__dbtests__/fixtures.js';
import { env } from '../../config/env.js';
import { prisma } from '../../config/database.js';
import { CAPABILITIES } from '../../config/plans.js';
import * as entitlements from '../../services/entitlements.js';
import { loadRefusals } from '../../services/pga/fda/refusals/load.js';
import pgaBook from '../pgaBook.js';

let api: Awaited<ReturnType<typeof serve>>;
beforeAll(async () => {
  vi.spyOn(entitlements, 'getOrgEntitlements').mockResolvedValue({ hasActiveTier: true, capabilities: Object.values(CAPABILITIES) } as never);
  api = await serve({ '/api/v1/pga': pgaBook });
});
beforeEach(async () => { env.FDA_PGA = 'all'; await prisma.fdaImportRefusal.deleteMany(); });
afterAll(async () => { await prisma.fdaImportRefusal.deleteMany(); await api.stop(); await prisma.$disconnect(); });

const NOW = new Date('2026-12-31T10:00:00Z');
let n = 0;
/** A refused line as FDA gives it, each on an entry of its own unless told otherwise. */
const refused = (over: object = {}) => ({
  FEINumber: '3001234567', FirmName: 'Seoul Seaweed Co., Ltd.', City: 'Seoul', CountryCode: 'KR',
  ProductCodeDescription: 'SEAWEED', RefusalDate: '2026-12-01', ShipmentID: `AAA-${++n}-1/1/1`, ...over,
});
type Row = ReturnType<typeof refused>;
const fda = (rows: Row[]) => async (from: string, to: string) => {
  const result = rows.filter((r) => r.RefusalDate >= from && r.RefusalDate <= to);
  return result.length > 0 ? { statuscode: 400, totalrecordcount: result.length, result } : { statuscode: 412 };
};
const load = (rows: Row[]) => loadRefusals({ ask: fda(rows), now: NOW, pause: 0, gaps: true });

async function broker(role = 'admin') {
  const { org, user } = await makeOrg();
  await prisma.user.update({ where: { id: user.id }, data: { role: role as never } });
  const call = (method: string, path: string, body?: unknown) => api.call(user.id, method, `/api/v1/pga${path}`, body);
  const firm = async (name = 'Seoul Seaweed') => (await call('POST', '/parties', { id: randomUUID(), party: { name, country: 'KR' } })).body.party.id as string;
  const past = async (...firms: object[]) => { const r = await call('POST', '/fda/refusals', { firms }); expect(r.status, r.text).toBe(200); return r.body; };
  return { orgId: org.id, userId: user.id, call, firm, past };
}

describe('loading', () => {
  it('replaces what was there, for three years back', async () => {
    expect(await load([refused(), refused({ RefusalDate: '2023-12-31' }), refused({ RefusalDate: '2023-12-30' })])).toMatchObject({ rows: 2, before: 0, from: '2023-12-31', to: '2026-12-31' });
    expect(await load([refused({ FirmName: 'Corrected Co' }), refused()])).toMatchObject({ rows: 2, before: 2 });
    expect((await prisma.fdaImportRefusal.findMany()).map((r) => r.nameKey).sort()).toEqual(['CORRECTED', 'SEOUL SEAWEED']);
  });

  it('keeps what it has when FDA gives nothing, much less, or an error', async () => {
    await load(Array.from({ length: 10 }, () => refused()));
    await expect(load([])).rejects.toThrow('we hold 10');
    await expect(load(Array.from({ length: 7 }, () => refused()))).rejects.toThrow('kept what we have');
    await expect(loadRefusals({ ask: async () => ({ statuscode: 401 }), now: NOW, pause: 0 })).rejects.toThrow();
    expect(await prisma.fdaImportRefusal.count()).toBe(10);
  });
});

describe('a firm on a line', () => {
  it('is known by its number, whatever its name, and a shipment counts once', async () => {
    await load([
      refused({ ShipmentID: 'AAA-1-1/1/1' }), refused({ ShipmentID: 'AAA-1-1/2/1', ProductCodeDescription: 'LAVER' }),
      refused({ RefusalDate: '2025-03-04', ProductCodeDescription: 'NOODLES' }),
    ]);
    const b = await broker();
    expect(await b.past({ name: 'Another Name', country: 'KR', fei: '03001234567' })).toEqual({
      since: '2025-03-04', upTo: '2026-12-01',
      firms: [{
        match: 'number', shipments: 2, latest: '2026-12-01', products: ['LAVER', 'SEAWEED', 'NOODLES'], dismissed: false,
        knownAs: [{ fei: '3001234567', name: 'Seoul Seaweed Co., Ltd.', city: 'Seoul' }], feis: ['3001234567'],
      }],
    });
  });

  it('is known by its name in its country, and only there', async () => {
    await load([refused(), refused({ FEINumber: '3009', City: 'Busan', RefusalDate: '2026-11-01' })]);
    const b = await broker();
    const { firms } = await b.past(
      { name: 'SEOUL SEAWEED LIMITED', country: 'KR' }, { name: 'Seoul Seaweed', country: 'CN' }, { name: 'Seoul Seaweeds', country: 'KR' },
      // FDA knows this number of nothing refused: the name still says something.
      { name: 'Seoul Seaweed', country: 'KR', fei: '3005555555' },
    );
    expect(firms[0]).toMatchObject({ match: 'name', shipments: 2, knownAs: [{ fei: '3001234567', city: 'Seoul' }, { fei: '3009', city: 'Busan' }] });
    expect(firms.slice(1, 3)).toEqual([null, null]);
    expect(firms[3]).toMatchObject({ match: 'name', shipments: 2 });
  });

  it('says nothing of a firm without refusals, and that we hold none when we do not', async () => {
    const b = await broker();
    expect(await b.past({ name: 'Seoul Seaweed', country: 'KR' })).toEqual({ since: null, upTo: null, firms: [null] });
  });

  it('is asked for as the line has it, half filled in too', async () => {
    await load([refused()]);
    const b = await broker();
    expect((await b.past({ name: '', country: '' }, { name: '...', country: 'KR' }, { name: 'x', country: 'KR', fei: 'pending' })).firms).toEqual([null, null, null]);
    // One that no form of ours makes does not keep the others from an answer.
    expect((await b.past({ name: 7, country: 'South Korea', partyId: 'x' }, { name: 'Seoul Seaweed', country: 'KR' })).firms).toMatchObject([null, { shipments: 1 }]);
    expect((await b.call('POST', '/fda/refusals', { firms: 'all' })).status).toBe(422);
  });
});

describe('"not the same firm"', () => {
  it('quiets a match by name until FDA has the name under a new number, and can be undone', async () => {
    await load([refused()]);
    const b = await broker('operator');
    const partyId = await b.firm();
    const line = { name: 'Seoul Seaweed', country: 'KR', partyId };
    expect((await b.call('POST', `/parties/${partyId}/not-same`, { feis: ['3001234567'] })).status).toBe(200);
    expect((await b.past(line)).firms).toMatchObject([{ dismissed: true, shipments: 1 }]);
    // The same name typed on a line without the saved firm says nothing of that choice.
    expect((await b.past({ ...line, partyId: undefined })).firms).toMatchObject([{ dismissed: false }]);
    // Its own number is not a matter of opinion.
    expect((await b.past({ ...line, fei: '3001234567' })).firms).toMatchObject([{ match: 'number', dismissed: false }]);

    await load([refused(), refused({ FEINumber: '3009' })]);
    expect((await b.past(line)).firms).toMatchObject([{ dismissed: false, shipments: 1, knownAs: [{ fei: '3009' }] }]);

    expect((await b.call('DELETE', `/parties/${partyId}/not-same`)).status).toBe(200);
    expect((await b.past(line)).firms).toMatchObject([{ dismissed: false, shipments: 2 }]);
    const log = await prisma.auditLog.findMany({ where: { orgId: b.orgId, entityId: partyId, action: { startsWith: 'pga_party.not_same' } }, orderBy: { createdAt: 'asc' } });
    expect(log.map((l) => [l.action, l.userId, l.newValue])).toEqual([
      ['pga_party.not_same_firm', b.userId, { name: 'Seoul Seaweed', feis: ['3001234567'] }],
      ['pga_party.not_same_firm_undone', b.userId, { name: 'Seoul Seaweed', feis: ['3001234567'] }],
    ]);
  });

  it("said twice is kept and recorded once", async () => {
    const b = await broker();
    const partyId = await b.firm();
    for (let i = 0; i < 2; i++) expect((await b.call('POST', `/parties/${partyId}/not-same`, { feis: ['3009', '3009'] })).status).toBe(200);
    expect(await prisma.pgaPartyNotSame.count({ where: { partyId } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { entityId: partyId, action: 'pga_party.not_same_firm' } })).toBe(1);
  });

  it("is not for a viewer, nor for another organization's firm", async () => {
    await load([refused()]);
    const [a, b] = [await broker(), await broker()];
    const theirs = await a.firm();
    expect((await b.call('POST', `/parties/${theirs}/not-same`, { feis: ['3001234567'] })).status).toBe(404);
    expect((await a.call('POST', `/parties/${theirs}/not-same`, { feis: ['3001234567'] })).status).toBe(200);
    expect((await b.call('DELETE', `/parties/${theirs}/not-same`)).status).toBe(404);
    // Naming their firm shows nothing of what they said about it.
    expect((await b.past({ name: 'Seoul Seaweed', country: 'KR', partyId: theirs })).firms).toMatchObject([{ dismissed: false }]);
    await prisma.user.update({ where: { id: a.userId }, data: { role: 'viewer' } });
    expect((await a.call('DELETE', `/parties/${theirs}/not-same`)).status).toBe(403);
    expect((await a.call('POST', '/fda/refusals', { firms: [] })).status).toBe(200);
  });

  it('is behind the same switch', async () => {
    const b = await broker();
    env.FDA_PGA = 'off';
    expect((await b.call('POST', '/fda/refusals', { firms: [] })).status).toBe(404);
  });
});
