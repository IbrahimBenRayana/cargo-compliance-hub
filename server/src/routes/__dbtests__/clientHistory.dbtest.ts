/** What a client's page shows of its past: filings, documents and changes. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { serve } from '../../__dbtests__/http.js';
import { makeEntry, makeInbond, makeIsf, makeOrg } from '../../__dbtests__/fixtures.js';
import { prisma } from '../../config/database.js';
import { CAPABILITIES } from '../../config/plans.js';
import * as entitlements from '../../services/entitlements.js';
import clients from '../clients.js';
import inbond from '../inbond.js';

vi.mock('../../middleware/rateLimiter.js', async (original) =>
  Object.fromEntries(Object.keys(await original<object>()).map((name) => [name, (_req: unknown, _res: unknown, next: () => void) => next()])));

let api: Awaited<ReturnType<typeof serve>>;
beforeAll(async () => {
  vi.spyOn(entitlements, 'getOrgEntitlements').mockResolvedValue({ hasActiveTier: true, canFile: true, entryPricingSet: true, capabilities: Object.values(CAPABILITIES) } as never);
  api = await serve({ '/clients': clients, '/inbond': inbond });
});
afterAll(async () => { await api.stop(); await prisma.$disconnect(); });

type Json = Record<string, any>;
const [ACME, OTHER, OURS] = ['12-3456789', '98-7654321', '55-5555555'];

async function broker() {
  const { org, user, filerCode } = await makeOrg();
  const [orgId, userId] = [org.id, user.id];
  await prisma.user.update({ where: { id: userId }, data: { role: 'owner', emailVerified: true, isPlatformAdmin: true } });
  const add = async (name: string, ...numbers: string[]) => {
    const { body, status } = await call('POST', '/clients', { client: { name, legalForm: 'CORPORATION', numbers: numbers.map((number) => ({ number })) } });
    expect(status).toBe(201);
    return body.client.id as string;
  };
  const call = (method: string, path: string, body?: Json): Promise<{ status: number; body: Json }> => api.call(userId, method as never, path, body) as never;
  const get = async (id: string, what: string) => (await call('GET', `/clients/${id}/${what}`)).body;
  const isf = (over: Json = {}) => makeIsf(orgId, userId, over);
  const entry = async (ior: Json, over: Json = {}) => {
    const e = await makeEntry(orgId, userId, filerCode, over);
    return prisma.abiDocument.update({ where: { id: e.id }, data: { payload: { ...(e.payload as Json), ior: { ...(e.payload as Json).ior, ...ior } } } });
  };
  return { orgId, userId, filerCode, add, call, get, isf, entry };
}
type Broker = Awaited<ReturnType<typeof broker>>;
const ids = (body: Json) => body.data.map((r: Json) => r.id).sort();
const sorted = (...rows: Array<{ id: string }>) => rows.map((r) => r.id).sort();

describe('the client of an in-bond', () => {
  it('is kept, changed, taken off, and is one of the broker\'s own', async () => {
    const [b, stranger] = [await broker(), await broker()];
    const [clientId, foreign] = await Promise.all([b.add('Acme'), stranger.add('Foreign')]);
    expect(await b.call('POST', '/inbond', { entryType: '61', clientId: foreign })).toMatchObject({ status: 422, body: { code: 'CLIENT_NOT_FOUND' } });
    const { filing } = (await b.call('POST', '/inbond', { entryType: '61', clientId })).body;
    expect(filing).toMatchObject({ clientId, version: 1 });
    const patch = async (body: Json) => (await b.call('PATCH', `/inbond/${filing.id}`, body));
    expect(await patch({ clientId: foreign })).toMatchObject({ status: 422 });
    // An older screen says nothing of a client.
    expect((await patch({ payload: { valueDollars: 5 } })).body.filing).toMatchObject({ clientId, version: 2 });
    expect((await patch({ clientId: null })).body.filing).toMatchObject({ clientId: null, version: 3, payload: { valueDollars: 5 } });
  });

  it('can be set after it was sent, without touching what was built, and the history says who did', async () => {
    const [b, stranger] = [await broker(), await broker()];
    const [clientId, foreign] = [await b.add('Acme'), await stranger.add('Foreign')];
    const sent = await makeInbond(b.orgId, b.userId, { status: 'AUTHORIZED', wireText: 'WIRE' });
    const put = (id: string | null, by = b) => by.call('PUT', `/inbond/${sent.id}/client`, { clientId: id });
    expect(await put(foreign)).toMatchObject({ status: 422 });
    expect(await put(foreign, stranger)).toMatchObject({ status: 404 });
    expect(await put(clientId)).toMatchObject({ status: 200, body: { filing: { clientId, status: 'AUTHORIZED', wireText: 'WIRE' } } });
    expect(ids(await b.get(clientId, 'filings'))).toEqual([sent.id]);
    await put(clientId);
    await put(null);
    const history = await prisma.auditLog.findMany({ where: { entityId: sent.id }, orderBy: { createdAt: 'asc' } });
    expect(history.map((h) => [h.action, h.userId, h.newValue])).toEqual([
      ['inbond.client_set', b.userId, { changes: [{ field: 'client_id', to: clientId }] }], ['inbond.client_set', b.userId, { changes: [{ field: 'client_id', from: clientId }] }],
    ]);
    await prisma.user.update({ where: { id: b.userId }, data: { role: 'viewer' } });
    expect((await put(clientId)).status).toBe(403);
  });
});

describe('filings', () => {
  it('are the ones under its numbers, however they are written, and the ones it was chosen for', async () => {
    const [b, stranger] = [await broker(), await broker()];
    await Promise.all([stranger.isf(), stranger.entry({ number: ACME })]); // the same importer, at another broker
    const acme = await b.add('ACME IMPORTS', ACME);
    const mine = await Promise.all([
      b.isf(), b.isf({ importerNumber: '12-345678900' }),
      b.isf({ importerNumber: '123456789' }), // the name says which nine digits these are
      b.isf({ importerNumber: OTHER, clientId: acme }),
      b.isf({ filingType: 'ISF-5', importerNumber: null, isf5Data: { ISFFilerNumber: ACME } }),
      b.entry({ number: ACME }), b.entry({ number: OURS, brokerActingAsIor: true, principalOnPoa: ACME }), b.entry({ number: OURS }, { clientId: acme }),
      b.entry({ number: OURS, brokerActingAsIor: true, principalOnPoa: '123456789' }), // sent to CBP as an EIN
      b.isf({ filingType: 'ISF-5', importerNumber: null, importerName: null, isf5Data: { ISFFilerName: 'Acme Imports', ISFFilerNumber: '123456789' } }),
      makeInbond(b.orgId, b.userId, { clientId: acme }),
    ]);
    await Promise.all([
      b.isf({ importerNumber: OTHER }), b.isf({ importerNumber: '123456789', importerName: 'SOMEBODY ELSE' }), b.isf({ importerNumber: null }),
      b.isf({ filingType: 'ISF-5', importerNumber: ACME, isf5Data: { ISFFilerNumber: OTHER } }),
      b.entry({ number: OTHER }), b.entry({ number: OTHER, brokerActingAsIor: false, principalOnPoa: ACME }),
      makeInbond(b.orgId, b.userId),
    ]);
    const body = await b.get(acme, 'filings');
    expect(ids(body)).toEqual(sorted(...mine));
    expect(body.counts).toEqual({ isf: 6, entry: 4, inbond: 1 });
    expect(ids(await b.get(acme, 'filings?kind=inbond'))).toEqual([mine.at(-1)!.id]);
    expect((await b.get(acme, 'filings?kind=entry')).pagination).toMatchObject({ total: 4 });
  });

  it('the broker\'s file on itself does not get what it files for others in its own name', async () => {
    const b = await broker();
    const [us, acme] = [await b.add('Our Brokerage', OURS), await b.add('Acme', ACME)];
    const own = await b.entry({ number: OURS });
    const forAcme = await b.entry({ number: OURS, brokerActingAsIor: true, principalOnPoa: ACME });
    await b.entry({ number: OURS, brokerActingAsIor: true }); // for somebody not named yet
    expect(ids(await b.get(us, 'filings'))).toEqual([own.id]);
    expect(ids(await b.get(acme, 'filings'))).toEqual([forAcme.id]);
  });

  it('say which other client was chosen, and stand with both', async () => {
    const b = await broker();
    const [acme, other] = [await b.add('Acme', ACME), await b.add('Other', OTHER)];
    const f = await b.isf({ clientId: other });
    expect((await b.get(acme, 'filings')).data).toEqual([expect.objectContaining({ id: f.id, kind: 'isf', type: 'ISF-10', ref: f.houseBol, status: 'draft', chosen: { id: other, name: 'Other' } })]);
    expect((await b.get(other, 'filings')).data[0]).not.toHaveProperty('chosen');
  });

  it('an entry of which only the release has gone is named by it', async () => {
    const b = await broker();
    const acme = await b.add('Acme', ACME);
    const at = (day: number) => new Date(Date.UTC(2026, 11, day));
    const status = async (release: Json, entry: Json = {}) => {
      const e = await b.entry({ number: ACME }, entry);
      await prisma.cargoRelease.create({ data: { orgId: b.orgId, abiDocumentId: e.id, entryNumber: e.entryNumber!.replace(/-/g, ''), status: 'ACCEPTED', cbpState: 'ON_FILE', acceptedAt: at(3), ...release } });
      return (await b.get(acme, 'filings')).data.find((f: Json) => f.id === e.id).status;
    };
    const [waiting, rejected] = [{ status: 'SENT', cbpState: 'NOT_ON_FILE', pendingAction: 'ADD', acceptedAt: null }, { status: 'REJECTED', cbpState: 'NOT_ON_FILE', acceptedAt: null }];
    expect(await status(waiting)).toBe('RELEASE_SENT');
    expect(await status(rejected)).toBe('RELEASE_REJECTED');
    expect(await status({ ...rejected, givenUpAt: at(4) })).toBe('DRAFT');
    expect(await status({})).toBe('RELEASE_ACCEPTED');
    expect(await status({ releaseDate: '20261204', summaryDue: '20261218' })).toBe('RELEASED');
    // Rejected together before the release; after it, that is the summary's own.
    expect(await status({}, { status: 'REJECTED', respondedAt: at(1) })).toBe('RELEASE_ACCEPTED');
    expect(await status({}, { status: 'REJECTED', respondedAt: at(5) })).toBe('REJECTED');
    expect(await status({}, { status: 'ACCEPTED', cbpState: 'ON_FILE' })).toBe('ACCEPTED');
  });

  it('a client without a number has only the chosen ones, not those without a number', async () => {
    const b = await broker();
    const id = await b.add('New Co');
    await b.isf({ importerNumber: null });
    expect(await b.get(id, 'filings')).toMatchObject({ data: [], pagination: { total: 0, totalPages: 1 } });
  });

  it('come newest first, twenty at a time, each once; a rejected replacement is not called accepted', async () => {
    const b = await broker();
    const acme = await b.add('Acme', ACME);
    const day = (n: number) => new Date(Date.UTC(2026, 0, n));
    // All from one moment: the order still has to be the same on every page.
    for (let n = 1; n <= 21; n++) await b.isf({ createdAt: day(2) });
    const sent = await b.entry({ number: ACME }, { createdAt: day(1), sentAt: day(28), status: 'ACCEPTED', cbpState: 'ON_FILE', onFileUncertain: true });
    const [first, second] = [await b.get(acme, 'filings'), await b.get(acme, 'filings?page=2')];
    expect(first.data[0]).toMatchObject({ id: sent.id, status: 'REPLACEMENT_REJECTED', ref: sent.entryNumber });
    expect(first.data).toHaveLength(20);
    expect(second.data).toHaveLength(2);
    expect(new Set([...ids(first), ...ids(second)]).size).toBe(22);
    expect(second.pagination).toEqual({ page: 2, pageSize: 20, total: 22, totalPages: 2 });
    expect((await b.get(acme, 'filings?page=x&kind=x')).data).toEqual(first.data);
  });
});

/** Adds a file as an upload does. */
async function file(b: Broker, entityType: string, entityId: string, fileName: string, over: Json = {}) {
  return prisma.document.create({ data: { orgId: b.orgId, fileName, fileType: 'application/pdf', fileSizeBytes: 10, storagePath: randomUUID(), documentType: entityType, links: { create: { entityType, entityId } }, ...over } });
}
const newSupplier = async (b: Broker, clientId: string, name: string) =>
  (await b.call('POST', `/clients/${clientId}/suppliers`, { id: randomUUID(), supplier: { name, country: 'CN' } })).body.supplier.id as string;

describe('documents', () => {
  it('are the files on its records and on its ISFs, without the removed ones', async () => {
    const b = await broker();
    const [acme, other] = [await b.add('Acme', ACME), await b.add('Other', OTHER)];
    const [mine, theirs] = [await newSupplier(b, acme, 'Bob 123-45-6789 / 98-7654321'), await newSupplier(b, other, 'Maker 2')];
    const [isf, notMine] = [await b.isf(), await b.isf({ importerNumber: OTHER })];
    await file(b, 'supplier', mine, 'catalogue 123-45-6789.pdf');
    await file(b, 'supplier', mine, 'removed.pdf', { deletedAt: new Date() });
    await file(b, 'supplier', theirs, 'theirs.pdf');
    // ISF files come here through the database's own mirror.
    const upload = (filingId: string, fileName: string) => prisma.filingDocument.create({ data: { filingId, uploadedById: b.userId, fileName, fileType: 'application/pdf', fileSizeBytes: 7, storagePath: randomUUID(), documentType: 'bol' } });
    const bol = await upload(isf.id, 'bol 12-3456789.pdf');
    await upload(notMine.id, 'not mine.pdf');
    const { data, pagination } = await b.get(acme, 'documents');
    expect(pagination.total).toBe(2);
    expect(data).toEqual([
      expect.objectContaining({ id: bol.id, fileName: 'bol 12-3456789.pdf', documentType: 'bol', entity: 'filing', recordId: isf.id, about: isf.houseBol, size: 7 }),
      expect.objectContaining({ fileName: 'catalogue ***-**-6789.pdf', entity: 'supplier', recordId: mine, about: 'Bob ***-**-6789 / 98-7654321' }),
    ]);
    expect(data[0]).not.toHaveProperty('storagePath');
    await prisma.user.update({ where: { id: b.userId }, data: { role: 'viewer' } });
    const seen = (await b.get(acme, 'documents')).data;
    expect(seen[0].fileName).toBe('bol ••-•••6789.pdf');
    expect(seen[1].about).toBe('Bob ***-**-6789 / ••-•••4321');
  });
});

describe('changes', () => {
  it('say who changed what, and what stood there before; also of a record since removed', async () => {
    const b = await broker();
    const acme = await b.add('Acme', ACME);
    await newSupplier(b, await b.add('Other', OTHER), 'Not this one');
    const id = await newSupplier(b, acme, 'Maker');
    await b.call('PUT', `/clients/${acme}/suppliers/${id}`, { version: 1, supplier: { name: 'Maker Two', country: 'CN' } });
    await b.call('DELETE', `/clients/${acme}/suppliers/${id}`);
    await b.call('PUT', `/clients/${acme}`, { version: 1, client: { name: 'Acme', legalForm: 'LLC', numbers: [{ number: '66-6666666' }] } });
    const { data, pagination } = await b.get(acme, 'changes');
    expect(data.map((c: Json) => c.action)).toEqual(['client.updated', 'supplier.removed', 'supplier.updated', 'supplier.added', 'client.created']);
    expect(data[2]).toMatchObject({ by: 'Test Broker', details: { changed: ['name'], was: { name: 'Maker' }, name: 'Maker Two' } });
    expect(data[0].details).toMatchObject({ changed: expect.arrayContaining(['legalForm', 'numbers']), numbersAdded: ['••-•••6666'] });
    expect(JSON.stringify(data)).not.toContain(ACME);
    expect(data[2].details).not.toHaveProperty('clientId');
    expect(pagination.total).toBe(5);
  });
});

it('another broker\'s client is not found', async () => {
  const [b, stranger] = [await broker(), await broker()];
  const id = await b.add('Acme', ACME);
  for (const what of ['filings', 'documents', 'changes']) expect((await stranger.call('GET', `/clients/${id}/${what}`)).status).toBe(404);
});
