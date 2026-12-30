/** The FDA party book and product memory, on a real database (docs/specs/fda-pga.md, task 5). */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { serve } from '../../__dbtests__/http.js';
import { makeOrg } from '../../__dbtests__/fixtures.js';
import { env } from '../../config/env.js';
import { prisma } from '../../config/database.js';
import { CAPABILITIES } from '../../config/plans.js';
import * as entitlements from '../../services/entitlements.js';
import pgaBook from '../pgaBook.js';

let api: Awaited<ReturnType<typeof serve>>;
beforeAll(async () => {
  vi.spyOn(entitlements, 'getOrgEntitlements').mockResolvedValue({ hasActiveTier: true, capabilities: Object.values(CAPABILITIES) } as never);
  api = await serve({ '/api/v1/pga': pgaBook });
});
beforeEach(() => { env.FDA_PGA = 'all'; });
afterAll(async () => { await api.stop(); await prisma.$disconnect(); });

type Json = Record<string, any>;
const MAKER = { name: 'Seoul Seaweed Co', address1: '1 Mapo-daero', city: 'Seoul', country: 'KR', identifiers: [{ type: 'FEI', value: '3001234567' }], contact: { name: 'Kim Min', phone: '(02)555-1234', email: 'KIM@EXAMPLE.TEST' } };
const SNACK = { description: 'Roasted seaweed snack', sku: 'SW-1', htsNumber: '2008996100', program: 'FOO', processing: 'PRO', productCode: '37KGT05', countryOfProduction: 'KR' };

async function broker(role = 'admin') {
  const made = await makeOrg();
  await prisma.user.update({ where: { id: made.user.id }, data: { role: role as never } });
  const call = (method: string, path: string, body?: unknown) => api.call(made.user.id, method, `/api/v1/pga${path}`, body);
  const add = async (kind: 'party' | 'product', input: Json, id = randomUUID()) => {
    const r = await call('POST', kind === 'party' ? '/parties' : '/products', { id, [kind]: input });
    expect(r.status, r.text).toBe(201);
    return r.body[kind];
  };
  const find = async (kind: 'parties' | 'products', search: Json = {}) => (await call('POST', `/${kind}/search`, search)).body[kind] as Json[];
  return { orgId: made.org.id, userId: made.user.id, call, add, find };
}

describe('who gets in', () => {
  it('answers 404 while FDA data is off, and to anyone but staff while it is for staff', async () => {
    const b = await broker();
    for (const setting of ['off', 'staff'] as const) {
      env.FDA_PGA = setting;
      expect((await b.call('POST', '/parties/search', {})).status).toBe(404);
      expect((await b.call('POST', '/products', { id: randomUUID(), product: SNACK })).status).toBe(404);
    }
  });

  it('lets a viewer read and change nothing', async () => {
    const b = await broker();
    const p = await b.add('party', MAKER);
    await prisma.user.update({ where: { id: b.userId }, data: { role: 'viewer' } });
    expect(await b.find('parties')).toHaveLength(1);
    expect((await b.call('PUT', `/parties/${p.id}`, { version: 1, party: MAKER })).status).toBe(403);
    expect((await b.call('DELETE', `/parties/${p.id}`)).status).toBe(403);
  });

  it('lets an operator add and change, and only an admin remove', async () => {
    const b = await broker('operator');
    const p = await b.add('party', MAKER);
    expect((await b.call('PUT', `/parties/${p.id}`, { version: 1, party: { ...MAKER, city: 'Busan' } })).status).toBe(200);
    expect((await b.call('DELETE', `/parties/${p.id}`)).status).toBe(403);
  });

  it("never shows, changes, removes or links another organization's records", async () => {
    const [a, b] = [await broker(), await broker()];
    const theirs = await a.add('party', MAKER);
    const product = await a.add('product', SNACK);
    expect(await b.find('parties')).toEqual([]);
    expect(await b.find('products')).toEqual([]);
    for (const [path, one, input] of [[`/parties/${theirs.id}`, 'party', MAKER], [`/products/${product.id}`, 'product', SNACK]] as const) {
      expect((await b.call('GET', path)).status).toBe(404);
      expect((await b.call('PUT', path, { version: 1, [one]: input })).status).toBe(404);
      expect((await b.call('DELETE', path)).status).toBe(404);
      // Naming a new one after theirs neither changes nor reveals it.
      expect((await b.call('POST', path.slice(0, path.lastIndexOf('/')), { id: path.split('/')[2], [one]: input })).status).toBe(404);
    }
    expect(await b.call('POST', '/products', { id: randomUUID(), product: { ...SNACK, parties: [{ role: 'MF', partyId: theirs.id }] } }))
      .toMatchObject({ status: 422, body: { issues: [{ field: 'product.parties.0.partyId' }] } });
    expect(await prisma.pgaParty.findUnique({ where: { id: theirs.id } })).toMatchObject({ version: 1, deletedAt: null });
  });
});

describe('parties', () => {
  it('are kept, found by name, city or number, and written to the history', async () => {
    const b = await broker();
    const p = await b.add('party', MAKER);
    expect(p).toMatchObject({ ...MAKER, version: 1, address2: null, stateProvince: null });
    for (const search of ['seaweed', 'SEOUL', '3001234567', '3001-234-567']) expect(await b.find('parties', { search }), search).toHaveLength(1);
    for (const search of ['300123', '%', 'busan']) expect(await b.find('parties', { search }), search).toHaveLength(0);
    expect(await prisma.auditLog.findFirst({ where: { orgId: b.orgId, action: 'pga_party.added' } })).toMatchObject({ entityId: p.id, userId: b.userId, newValue: { name: MAKER.name, identifiers: MAKER.identifiers } });
  });

  it('say which field is wrong', async () => {
    const b = await broker();
    expect(await b.call('POST', '/parties', { id: randomUUID(), party: { ...MAKER, identifiers: [{ type: 'DUNS', value: '12' }] } }))
      .toMatchObject({ status: 422, body: { error: expect.stringMatching(/9 digits/), issues: [{ field: 'party.identifiers.0.value' }] } });
  });

  it('point at another firm with the same number', async () => {
    const b = await broker();
    const first = await b.add('party', MAKER);
    const second = await b.call('POST', '/parties', { id: randomUUID(), party: { ...MAKER, name: 'Seoul Seaweed Company Ltd' } });
    expect(second.body).toMatchObject({ party: { name: 'Seoul Seaweed Company Ltd' }, sameNumber: [{ id: first.id, name: MAKER.name }] });
    expect((await b.call('GET', `/parties/${first.id}`)).body.sameNumber).toEqual([{ id: second.body.party.id, name: 'Seoul Seaweed Company Ltd' }]);
  });

  it('keep what stood before a change, and refuse one made on an old page', async () => {
    const b = await broker();
    const p = await b.add('party', MAKER);
    const put = (version: number, over: Json = {}) => b.call('PUT', `/parties/${p.id}`, { version, party: { ...MAKER, ...over } });
    expect((await put(1)).body.party.version).toBe(1); // nothing changed
    expect((await put(1, { city: 'Busan' })).body.party).toMatchObject({ version: 2, city: 'Busan' });
    expect(await put(1, { city: 'Daegu' })).toMatchObject({ status: 409, body: { code: 'STALE_VERSION' } });
    expect(await prisma.auditLog.findMany({ where: { orgId: b.orgId, action: 'pga_party.updated' } })).toMatchObject([{ oldValue: { city: 'Seoul' }, newValue: { city: 'Busan' } }]);
  });

  it('are added once when the answer to the first try got lost', async () => {
    const b = await broker();
    const [id, editor] = [randomUUID(), randomUUID()];
    const add = (city: string) => b.call('POST', '/parties', { id, editor, party: { ...MAKER, city } });
    const tries = await Promise.all([add('Seoul'), add('Seoul')]);
    expect(tries.map((t) => t.status).sort()).toEqual([200, 201]);
    expect((await add('Busan')).body.party).toMatchObject({ id, city: 'Busan' });
    expect(await b.find('parties')).toHaveLength(1);
  });

  it('leave the list when removed, and stay stored', async () => {
    const b = await broker();
    const p = await b.add('party', MAKER);
    expect((await b.call('DELETE', `/parties/${p.id}`)).body).toEqual({ removed: true });
    expect(await b.find('parties')).toEqual([]);
    expect((await b.call('GET', `/parties/${p.id}`)).status).toBe(404);
    expect((await prisma.pgaParty.findUnique({ where: { id: p.id } }))?.deletedAt).toBeInstanceOf(Date);
    expect(await prisma.auditLog.count({ where: { orgId: b.orgId, action: 'pga_party.removed' } })).toBe(1);
  });
});

describe('products', () => {
  it('are kept with their firms and affirmations, and found by tariff, SKU, name or product code', async () => {
    const b = await broker();
    const maker = await b.add('party', MAKER);
    const affirmations = [{ code: 'PFR', value: '12345678901', role: 'MF' }];
    const p = await b.add('product', { ...SNACK, affirmations, parties: [{ role: 'MF', partyId: maker.id }] });
    expect(p).toMatchObject({ ...SNACK, agency: 'FDA', affirmations, parties: [{ role: 'MF', partyId: maker.id, removed: false, party: { name: MAKER.name, identifiers: MAKER.identifiers } }] });
    await b.add('product', { ...SNACK, description: 'Plain laver', sku: 'LV-9', htsNumber: '1212210000' });
    expect(await b.find('products')).toHaveLength(2);
    for (const q of [{ htsNumber: '2008.99.61.00' }, { search: 'sw-1' }, { search: 'roasted' }, { search: 'seaweed', htsNumber: '2008996100' }]) expect((await b.find('products', q)).map((x) => x.sku), JSON.stringify(q)).toEqual(['SW-1']);
    expect(await b.find('products', { search: '37kgt05' })).toHaveLength(2);
  });

  it('change their firms, with both sets in the history', async () => {
    const b = await broker();
    const [one, two] = [await b.add('party', MAKER), await b.add('party', { ...MAKER, name: 'Busan Laver Co', identifiers: [] })];
    const p = await b.add('product', { ...SNACK, parties: [{ role: 'MF', partyId: one.id }] });
    const put = (version: number, parties: Json[]) => b.call('PUT', `/products/${p.id}`, { version, product: { ...SNACK, parties } });
    expect((await put(1, [{ role: 'MF', partyId: one.id }])).body.product.version).toBe(1);
    const changed = (await put(1, [{ role: 'MF', partyId: two.id }, { role: 'DEQ', partyId: one.id }])).body.product;
    expect(changed.version).toBe(2);
    expect(changed.parties.map((x: Json) => [x.role, x.party.name])).toEqual([['DEQ', MAKER.name], ['MF', 'Busan Laver Co']]);
    expect(await prisma.auditLog.findFirst({ where: { orgId: b.orgId, action: 'pga_product.updated' } })).toMatchObject({ oldValue: { parties: [{ role: 'MF', partyId: one.id }] }, newValue: { parties: [{ role: 'DEQ', partyId: one.id }, { role: 'MF', partyId: two.id }] } });
  });

  it('say when a firm was removed since, and do not take it again', async () => {
    const b = await broker();
    const maker = await b.add('party', MAKER);
    const parties = [{ role: 'MF', partyId: maker.id }];
    const p = await b.add('product', { ...SNACK, parties });
    await b.call('DELETE', `/parties/${maker.id}`);
    expect((await b.call('GET', `/products/${p.id}`)).body.product.parties).toMatchObject([{ role: 'MF', removed: true }]);
    expect(await b.call('POST', '/products', { id: randomUUID(), product: { ...SNACK, parties } })).toMatchObject({ status: 422, body: { issues: [{ field: 'product.parties.0.partyId' }] } });
  });
});

describe('the FDA panel of the entry wizard', () => {
  it('gets its choices and an answer about a draft, and only where FDA data is on', async () => {
    const b = await broker('operator');
    const entry = { entryType: '01', ior: { number: '12-3456789' }, dates: { arrivalDate: null }, manifest: [{ carrier: null, invoices: [{ items: [{}, { pga: [{ agency: 'FDA', program: 'COS', data: { productCode: '', countryOfProduction: '', parties: [] } }] }] }] }] };
    expect((await b.call('GET', '/fda/choices')).body.choices.map((c: Json) => c.id)).toEqual(['COS', 'FOO_PN', 'FOO_NON_PN', 'DEV', 'RAD']);
    expect((await b.call('POST', '/check', { entry })).body.issues).toContainEqual(expect.objectContaining({ line: 1, declaration: 0, field: 'data.productCode', severity: 'error' }));
    expect((await b.call('POST', '/check', { entry: { manifest: 'x' } })).status).toBe(422);
    // A text no field takes comes back as too long, not as a slow check.
    const long = { manifest: [{ invoices: [{ items: [{ pga: [{ agency: 'FDA', program: 'COS', data: { productCode: '', countryOfProduction: 'GB', parties: [], affirmations: [{ code: `Z${' '.repeat(60_000)}Z` }] } }] }] }] }] };
    const said: Json[] = (await b.call('POST', '/check', { entry: long })).body.issues;
    expect(Math.max(...said.map((i) => i.message.length))).toBeLessThan(600);
    expect((await b.call('POST', '/fda/hints', { hts: ['3304100000', '8471300100'] })).body).toEqual({ hinted: ['3304100000'] });
    env.FDA_PGA = 'off';
    expect((await b.call('GET', '/fda/choices')).status).toBe(404);
    expect((await b.call('POST', '/check', { entry })).status).toBe(404);
    expect((await b.call('POST', '/fda/hints', { hts: [] })).status).toBe(404);
  });
});
