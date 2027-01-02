/** A client's suppliers: the typed manufacturer ID beside the suggested one, and the past filings that name them. */
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serve } from '../../__dbtests__/http.js';
import { makeEntry, makeIsf, makeOrg } from '../../__dbtests__/fixtures.js';
import { prisma } from '../../config/database.js';
import clients from '../clients.js';

let api: Awaited<ReturnType<typeof serve>>;
beforeAll(async () => { api = await serve({ '/api/v1/clients': clients }); });
afterAll(async () => { await api.stop(); await prisma.$disconnect(); });

type Json = Record<string, any>;
const MAKER = { name: 'Shenzhen Battery Co', address: '123 Pudong Ave', city: 'Shanghai', state: null, postalCode: '200001', country: 'CN', mid: null };
const EIN = '12-3456789';

async function broker(number = EIN) {
  const made = await makeOrg();
  await prisma.user.update({ where: { id: made.user.id }, data: { role: 'operator' } });
  const [orgId, userId] = [made.org.id, made.user.id];
  const makeClient = (n: string) => prisma.client.create({ data: { orgId, name: `Importer ${n}`, numbers: { create: [{ number: n, numberType: n.length === 11 ? '34' : 'EI', isMain: true }] } } });
  const client = await makeClient(number);
  const call = (method: string, p = '/suppliers', body?: unknown, as = userId, of = client.id) => api.call(as, method, `/api/v1/clients/${of}${p}`, body);
  const post = (over: Json = {}) => call('POST', '/suppliers', { id: randomUUID(), supplier: { ...MAKER, ...over } });
  return {
    orgId, userId, client, makeClient, call, post,
    add: async (over: Json = {}) => { const r = await post(over); expect(r.status, r.text).toBe(201); return r.body.supplier; },
    seen: async (of = client.id) => (await call('GET', '/suppliers-seen', undefined, userId, of)).body.seen,
    suggest: (body: Json) => api.call(userId, 'POST', '/api/v1/clients/suggest-mid', body),
    isf: (manufacturer: unknown, over: Json = {}) => makeIsf(orgId, userId, { importerNumber: EIN, manufacturer, status: 'accepted', cbpState: 'ON_FILE', ...over }),
    entry: async (makers: Json[], over: Json = {}) => {
      const e = await makeEntry(orgId, userId, made.filerCode);
      const payload = JSON.parse(JSON.stringify(e.payload));
      payload.ior.number = EIN;
      payload.manifest[0].invoices[0].items[0].parties = [...makers.map((m) => ({ type: 'manufacturer', ...m })), { type: 'seller', name: 'Seller Co' }];
      return prisma.abiDocument.update({ where: { id: e.id }, data: { status: 'ACCEPTED', cbpState: 'ON_FILE', payload, acceptedVersion: { payload }, ...over } as never });
    },
  };
}

describe('the manufacturer ID', () => {
  it('is kept as typed, beside the one the name and address give', async () => {
    const b = await broker();
    expect(await b.add({ mid: ' cnshebat 999sha ' })).toMatchObject({ name: 'Shenzhen Battery Co', mid: 'CNSHEBAT999SHA', suggested: { mid: 'CNSHEBAT123SHA', other: null } });
    expect(await b.add()).toMatchObject({ mid: null, suggested: { mid: 'CNSHEBAT123SHA' } });
    expect((await b.call('GET')).body.suppliers).toHaveLength(2);
    // Two suppliers were added; the history has a row for each, in no set order.
    const added = await prisma.auditLog.findMany({ where: { orgId: b.orgId, action: 'supplier.added' } });
    expect(added.map((row) => row.newValue)).toContainEqual(expect.objectContaining({ name: 'Shenzhen Battery Co', mid: 'CNSHEBAT999SHA' }));
  });

  it.each([
    [{ mid: 'CN' }, 'mid', /15 letters and digits/], [{ mid: 'CNSHEBAT1234SHAX' }, 'mid', /15 letters and digits/], [{ mid: 'CN-SHEBAT' }, 'mid', /15 letters and digits/],
    [{ mid: 'ZZSHEBAT123SHA' }, 'mid', /country/], [{ mid: 'CATORFUR815TOR' }, 'mid', /province/],
    [{ name: ' ' }, 'name', /name/], [{ country: 'ZZ' }, 'country', /country/], [{ country: '' }, 'country', /country/], [{ address: 'x'.repeat(256) }, 'address', /255/],
  ])('says what is wrong: %j', async (over: Json, field: string, message: RegExp) => {
    const b = await broker();
    expect(await b.post(over)).toMatchObject({ status: 422, body: { issues: [{ field: `supplier.${field}`, message: expect.stringMatching(message) }] } });
  });

  it('takes Kosovo, whichever code its ID starts with', async () => {
    const b = await broker();
    for (const mid of ['XKACME1PRI', 'KVACME1PRI']) expect(await b.add({ country: 'XK', mid })).toMatchObject({ mid, suggested: null });
  });

  it("takes a province's code for Canada", async () => {
    expect(await (await broker()).add({ country: 'CA', state: 'ON', mid: 'XOTORFUR815TOR' })).toMatchObject({ mid: 'XOTORFUR815TOR' });
  });

  it('is suggested while typing, with the other way CBP may have it', async () => {
    const b = await broker();
    const of = async (over: Json) => (await b.suggest({ ...MAKER, ...over })).body.suggested;
    expect(await of({})).toEqual({ mid: 'CNSHEBAT123SHA', other: null });
    expect(await of({ name: 'Bergstrom' })).toEqual({ mid: 'CNBER123SHA', other: 'CNBERGST123SHA' });
    expect(await of({ country: 'HK', city: 'Kowloon' })).toEqual({ mid: 'HKSHEBAT123HON', other: 'HKSHEBAT123KOW' });
    // Nothing is suggested on half of the details, nor when letters would be left out in silence.
    for (const over of [{ name: '' }, { city: '' }, { address: null }, { country: 'ZZ' }, { country: 'CA' }, { name: '深圳 Battery' }]) expect(await of(over), JSON.stringify(over)).toBeNull();
    expect((await api.call((await prisma.user.create({ data: { orgId: b.orgId, role: 'viewer', email: `${randomUUID()}@example.test`, passwordHash: 'x', firstName: 'V', lastName: 'T' } })).id, 'POST', '/api/v1/clients/suggest-mid', MAKER)).status).toBe(403);
  });
});

describe('seen on past filings', () => {
  it('counts each filing once, whichever way it writes the name, and says what is not saved yet', async () => {
    const b = await broker();
    const s = await b.add();
    await b.isf([{ name: 'SHENZHEN BATTERY CO.', address1: '1 Old Rd', city: 'Shanghai', zip: '200001', country: 'CN' }]);
    await b.isf({ name: 'Shenzhen Battery Co', country: 'CN' });
    await b.entry([{ name: 'Shenzhen  Battery Co', address: '123 Pudong Ave' }, { name: 'SHENZHEN BATTERY CO', address: 'Elsewhere 5' }, { name: 'Taiwan Bolt Co', address: '3F, No. 1288', city: 'Taipei', postalCode: '100', country: 'TW' }]);
    const seen = await b.seen();
    expect(seen).toHaveLength(2);
    expect(seen.find((x: Json) => x.supplierIds.length > 0)).toMatchObject({ supplierIds: [s.id], isfs: 2, entries: 1 });
    expect(seen.find((x: Json) => x.supplierIds.length === 0)).toMatchObject({ name: 'Taiwan Bolt Co', address: '3F, No. 1288', city: 'Taipei', postalCode: '100', country: 'TW', isfs: 0, entries: 1, lastSeen: expect.any(String) });
  });

  it('one taken off the list is not saved any more', async () => {
    const b = await broker();
    const s = await b.add();
    await b.isf({ name: MAKER.name });
    await prisma.user.update({ where: { id: b.userId }, data: { role: 'admin' } });
    expect((await b.call('DELETE', `/suppliers/${s.id}`)).status).toBe(200);
    expect(await b.seen()).toMatchObject([{ name: MAKER.name, supplierIds: [] }]);
  });

  it('shows the details of the newest filing', async () => {
    const b = await broker();
    await b.isf({ name: 'Acme', address1: 'New Rd 2' });
    await b.isf({ name: 'Acme', address1: 'Old Rd 1' }, { createdAt: new Date('2025-01-01') });
    expect(await b.seen()).toMatchObject([{ name: 'Acme', address: 'New Rd 2', isfs: 2 }]);
  });

  it('takes a name written alone, and passes over what is not a name', async () => {
    const b = await broker();
    for (const odd of ['Plain Name Ltd', [], {}, { name: '  ' }, [null, 5]]) await b.isf(odd);
    await b.entry([{ address: 'no name' }]);
    expect(await b.seen()).toMatchObject([{ name: 'Plain Name Ltd', address: null, country: null, isfs: 1, entries: 0 }]);
  });

  it('reads one kept as text, or with its address inside', async () => {
    const b = await broker();
    await b.isf('{"name":"Acme Mills","address":{"street":"5 Mill Rd","city":"Ningbo"}}');
    await b.isf(JSON.stringify([{ name: 'ACME MILLS' }, { name: 'Bolts' }]));
    expect((await b.seen()).map((x: Json) => [x.name.toUpperCase(), x.isfs]).sort()).toEqual([['ACME MILLS', 2], ['BOLTS', 1]]);
  });

  it("only this client's filings that CBP has: not drafts, other importers or other companies", async () => {
    const b = await broker();
    const other = await b.makeClient('98-7654321');
    await b.isf({ name: 'Draft Co' }, { status: 'draft', cbpState: 'NOT_ON_FILE' });
    await b.isf({ name: 'Other Co' }, { importerNumber: '98-7654321' });
    await (await broker()).isf({ name: 'Stranger Co' });
    expect(await b.seen()).toEqual([]);
    expect(await b.seen(other.id)).toMatchObject([{ name: 'Other Co' }]);
    expect((await (await broker()).call('GET', '/suppliers-seen', undefined, undefined, b.client.id)).status).toBe(404);
  });

  it('reads what CBP accepted, not what was changed since', async () => {
    const b = await broker();
    const e = await b.entry([{ name: 'Accepted Maker' }]);
    const payload = JSON.parse(JSON.stringify(e.payload).replace('Accepted Maker', 'Changed Maker'));
    await prisma.abiDocument.update({ where: { id: e.id }, data: { payload } });
    expect(await b.seen()).toMatchObject([{ name: 'Accepted Maker' }]);
  });

  it('nine digits without dashes count only under a name this number goes by', async () => {
    const b = await broker();
    await b.isf({ name: 'Acme' }, { importerNumber: '123456789', importerName: 'Jane Doe' });
    expect(await b.seen()).toEqual([]);
    await b.isf({ name: 'Bolts' }, { importerNumber: '123456789', importerName: `Importer ${EIN}` });
    expect(await b.seen()).toMatchObject([{ name: 'Bolts' }]);
  });

  it("not a forwarder's ISF-5, an entry of the broker as importer, or one changed since without CBP's answer", async () => {
    const b = await broker();
    await b.isf({ name: 'Acme' }, { filingType: 'ISF-5' });
    await b.isf({ name: 'Acme' }, { status: 'amended', cbpState: 'NOT_ON_FILE' });
    const e = await b.entry([{ name: 'Acme' }]);
    const payload = { ...(e.payload as Json), ior: { ...(e.payload as Json).ior, brokerActingAsIor: true } };
    await prisma.abiDocument.update({ where: { id: e.id }, data: { payload, acceptedVersion: { payload } } });
    await b.entry([{ name: 'Acme' }], { acceptedVersion: Prisma.DbNull });
    expect(await b.seen()).toEqual([]);
  });

  it('says how many there are when not all are listed', async () => {
    const b = await broker();
    await b.isf(Array.from({ length: 205 }, (_, i) => ({ name: `Maker ${i}` })));
    const { seen, unsaved } = (await b.call('GET', '/suppliers-seen')).body;
    expect([seen.length, unsaved]).toEqual([200, 205]);
  });

  it('a viewer reads both lists without importer numbers in them, and changes nothing', async () => {
    const b = await broker();
    const s = await b.add({ name: `Maker ${EIN}` });
    await b.isf({ name: 'Bolts', address1: `EIN ${EIN}` });
    await prisma.user.update({ where: { id: b.userId }, data: { role: 'viewer' } });
    for (const p of ['/suppliers', '/suppliers-seen']) { const r = await b.call('GET', p); expect(r.status).toBe(200); expect(r.text).not.toContain(EIN); }
    expect((await b.post()).status).toBe(403);
    expect((await b.call('DELETE', `/suppliers/${s.id}`)).status).toBe(403);
  });

  it("another company cannot read or change this one's", async () => {
    const [a, b] = [await broker(), await broker()];
    const s = await a.add();
    expect((await b.call('GET', '/suppliers', undefined, undefined, a.client.id)).status).toBe(404);
    expect((await b.call('PUT', `/suppliers/${s.id}`, { version: 1, editor: randomUUID(), supplier: MAKER }, undefined, a.client.id)).status).toBe(404);
  });

  it('is empty for a client without numbers', async () => {
    const b = await broker();
    await b.isf({ name: 'Acme' }, { importerNumber: null });
    await prisma.clientImporterNumber.deleteMany({ where: { clientId: b.client.id } });
    expect(await b.seen()).toEqual([]);
  });
});
