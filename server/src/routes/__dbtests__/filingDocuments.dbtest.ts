/** Documents on an ISF, an entry, an in-bond and an air waybill: kept once the filing was sent. */
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { makeAirBill, makeEntry, makeInbond, makeIsf, makeOrg } from '../../__dbtests__/fixtures.js';
import { serve } from '../../__dbtests__/http.js';
import { prisma } from '../../config/database.js';
import { deleteDraft } from '../../services/deleteDraft.js';
import { recordDecisions, uploadsDir } from '../../services/docExtraction/store.js';
import documents, { recordDocuments } from '../documents.js';

vi.mock('../../middleware/rateLimiter.js', async (original) =>
  Object.fromEntries(Object.keys(await original<object>()).map((name) => [name, (_req: unknown, _res: unknown, next: () => void) => next()])));

type Json = Record<string, any>;
let api: Awaited<ReturnType<typeof serve>>;
beforeAll(async () => { api = await serve({ '/records': recordDocuments, '/documents': documents }); });
afterAll(async () => {
  // Only what these tests stored.
  for (const { storagePath } of await prisma.document.findMany({ where: { orgId: { in: orgs } }, select: { storagePath: true } })) fs.rmSync(path.join(uploadsDir(), storagePath), { force: true });
  await api.stop(); await prisma.$disconnect();
});
const orgs: string[] = [];

async function broker() {
  const { org, user, filerCode } = await makeOrg();
  orgs.push(org.id);
  const call = async (method: string, url: string, body?: unknown) => { const r = await api.call(user.id, method, url, body as never); return { status: r.status, body: r.body as Json }; };
  return { orgId: org.id, userId: user.id, filerCode, call };
}
type Broker = Awaited<ReturnType<typeof broker>>;
const PDF = Buffer.from('%PDF-1.4\n%%EOF\n');
function form(files: Array<[name: string, bytes: Buffer | string, type?: string]>, documentType = 'commercial_invoice') {
  const f = new FormData();
  f.append('documentType', documentType);
  for (const [name, bytes, type] of files) f.append('files', new Blob([bytes as never], { type: type ?? 'application/pdf' }), name);
  return f;
}
const KINDS = {
  filing: (b: Broker) => makeIsf(b.orgId, b.userId),
  abi_document: (b: Broker) => makeEntry(b.orgId, b.userId, b.filerCode),
  inbond_filing: (b: Broker) => makeInbond(b.orgId, b.userId, { filerCode: b.filerCode }),
  air_house_waybill: (b: Broker) => makeAirBill(b.orgId, b.userId),
};
type Kind = keyof typeof KINDS;
const sent = (b: Broker, kind: Kind, id: string) => prisma.cbpTransmission.create({ data: { orgId: b.orgId, environment: 'MOCK', application: 'AE', action: 'A', entityType: kind, entityId: id, filerCode: 'S7P', userDataTag: id.slice(0, 8), wireText: 'X', status: 'SENT' } as never });

describe.each(Object.keys(KINDS) as Kind[])('%s', (kind) => {
  const start = async () => {
    const b = await broker();
    const { id } = await KINDS[kind](b);
    const url = `/records/${kind}/${id}/documents`;
    const added = await b.call('POST', url, form([['invoice.pdf', PDF]]));
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    return { b, id, url, doc: added.body.data[0].id as string };
  };
  const history = async (id: string) => (await prisma.auditLog.findMany({ where: { entityId: id }, orderBy: { seq: 'asc' } })).map((r) => [r.action, r.entityType]);

  it('holds, gives and removes a document while it is a draft', async () => {
    const { b, id, url, doc } = await start();
    const listed = (await b.call('GET', url)).body;
    expect(listed).toMatchObject({ sent: false, data: [{ id: doc, fileName: 'invoice.pdf', documentType: 'commercial_invoice', on: { kind, id }, replaced: null }] });
    expect((await b.call('GET', `${url}/${doc}/file`)).status).toBe(200);
    expect((await b.call('DELETE', `${url}/${doc}`)).status).toBe(200);
    expect((await b.call('GET', url)).body.data).toEqual([]);
    expect((await b.call('GET', `${url}/${doc}/file`)).status).toBe(404);
    const kept = await prisma.document.findUniqueOrThrow({ where: { id: doc } });
    expect(kept).toMatchObject({ deletedAt: expect.any(Date), sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(fs.existsSync(path.join(uploadsDir(), kept.storagePath))).toBe(true);
    expect(await history(id)).toEqual(['uploaded', 'downloaded', 'deleted'].map((a) => [`document.${a}`, kind]));
  });

  it('once it was sent, nothing is taken away, only marked as replaced', async () => {
    const { b, id, url, doc } = await start();
    await sent(b, kind, id);
    expect(await b.call('DELETE', `${url}/${doc}`)).toMatchObject({ status: 409, body: { code: 'WAS_SENT' } });
    expect((await b.call('POST', `${url}/${doc}/replaced`, { reason: ' ' })).status).toBe(422);
    expect((await b.call('POST', `${url}/${doc}/replaced`, { reason: 'Wrong invoice, EIN 12-3456789' })).status).toBe(200);
    expect((await b.call('POST', `${url}/${doc}/replaced`, { reason: 'Another reason' })).status).toBe(200);
    const { data, sent: was } = (await b.call('GET', url)).body;
    expect(was).toBe(true);
    expect(data[0].replaced.reason).toMatch(/^Wrong invoice/);
    expect(data[0].replaced.reason).not.toContain('3456789');
    expect((await b.call('GET', `${url}/${doc}/file`)).status).toBe(200);
    expect((await history(id)).map(([a]) => a)).toEqual(['document.uploaded', 'document.replaced', 'document.downloaded']);
  });

  it('is not there for another company', async () => {
    const { b, url, doc } = await start();
    const other = await broker();
    for (const [method, at, body] of [['GET', url], ['POST', url, form([['a.pdf', PDF]])], ['GET', `${url}/${doc}/file`], ['DELETE', `${url}/${doc}`], ['POST', `${url}/${doc}/replaced`, { reason: 'mine now' }]] as const) {
      expect((await other.call(method, at, body)).status, `${method} ${at}`).toBe(404);
    }
    expect((await b.call('GET', url)).body.data).toHaveLength(1);
  });

  it('a deleted draft takes its documents out of sight, and the files stay', async () => {
    const { b, id, doc } = await start();
    expect(await deleteDraft(kind, id, { orgId: b.orgId, userId: b.userId, via: 'APP' } as never)).toBe('deleted');
    const kept = await prisma.document.findUniqueOrThrow({ where: { id: doc } });
    expect(kept.deletedAt).toEqual(expect.any(Date));
    expect(fs.existsSync(path.join(uploadsDir(), kept.storagePath))).toBe(true);
  });
});

it('an entry shows what its ISF holds, and says where it hangs', async () => {
  const b = await broker();
  const isf = await makeIsf(b.orgId, b.userId);
  const entry = await makeEntry(b.orgId, b.userId, b.filerCode, { filingId: isf.id });
  await b.call('POST', `/records/filing/${isf.id}/documents`, form([['bill.pdf', PDF]], 'bol'));
  await b.call('POST', `/records/abi_document/${entry.id}/documents`, form([['invoice.pdf', PDF]]));
  const at = `/records/abi_document/${entry.id}/documents`;
  const { data } = (await b.call('GET', at)).body;
  expect(data.map((d: Json) => [d.fileName, d.on])).toEqual([['invoice.pdf', { kind: 'abi_document', id: entry.id }], ['bill.pdf', { kind: 'filing', id: isf.id }]]);
  // Changed where it hangs, not from the entry.
  expect((await b.call('DELETE', `${at}/${data[1].id}`)).status).toBe(404);
  // The entry went out with them, so those of the ISF stay as well: also after a send that failed, which leaves nothing on the entry.
  await sent(b, 'abi_document', entry.id);
  expect((await b.call('DELETE', `/records/filing/${isf.id}/documents/${data[1].id}`)).status).toBe(409);
  expect(await deleteDraft('filing', isf.id, { orgId: b.orgId, userId: b.userId, via: 'APP' })).toBe('entry_was_sent');
});

it('the older address of an ISF works on the same documents', async () => {
  const b = await broker();
  const isf = await makeIsf(b.orgId, b.userId);
  const { id } = (await b.call('POST', `/documents/${isf.id}`, form([['invoice.pdf', PDF]]))).body.data[0];
  expect((await b.call('GET', `/documents/${isf.id}`)).body.data).toHaveLength(1);
  expect((await b.call('GET', `/documents/${isf.id}/${id}/download`)).status).toBe(200);
  await sent(b, 'filing', isf.id);
  expect((await b.call('DELETE', `/documents/${isf.id}/${id}`)).status).toBe(409);
});

it('a download of a file that is gone is not in the history as one', async () => {
  const b = await broker();
  const { id } = await makeEntry(b.orgId, b.userId, b.filerCode);
  const url = `/records/abi_document/${id}/documents`;
  const doc = (await b.call('POST', url, form([['a.pdf', PDF]]))).body.data[0].id;
  fs.rmSync(path.join(uploadsDir(), (await prisma.document.findUniqueOrThrow({ where: { id: doc } })).storagePath));
  expect(await b.call('GET', `${url}/${doc}/file`)).toMatchObject({ status: 404, body: { error: expect.stringContaining('missing') } });
  expect(await prisma.auditLog.count({ where: { entityId: id, action: 'document.downloaded' } })).toBe(0);
});

it('a full filing takes the right document once the wrong one is marked', async () => {
  const b = await broker();
  const { id } = await makeEntry(b.orgId, b.userId, b.filerCode);
  const url = `/records/abi_document/${id}/documents`;
  for (let i = 0; i < 50; i += 1) await prisma.document.create({ data: { orgId: b.orgId, fileName: `${i}.pdf`, fileType: 'application/pdf', fileSizeBytes: 1, storagePath: `none-${id}-${i}`, documentType: 'other', links: { create: { entityType: 'abi_document', entityId: id } } } });
  expect((await b.call('POST', url, form([['right.pdf', PDF]]))).status).toBe(409);
  const { data } = (await b.call('GET', url)).body;
  await b.call('POST', `${url}/${data[0].id}/replaced`, { reason: 'Wrong one' });
  expect((await b.call('POST', url, form([['right.pdf', PDF]]))).status).toBe(201);
});

it('files taken over from the reading of documents are in the history of the ISF, with their checksum', async () => {
  const b = await broker();
  const isf = await makeIsf(b.orgId, b.userId);
  const read = await prisma.documentExtraction.create({ data: {
    orgId: b.orgId, userId: b.userId, filingType: 'ISF-10', status: 'done', pipelineVersion: 'x', expiresAt: new Date(Date.now() + 60_000),
    documents: { create: [{ orgId: b.orgId, fileName: 'bill.pdf', fileType: 'application/pdf', fileSizeBytes: 1, sha256: 'c'.repeat(64), storagePath: `none-${isf.id}`, detectedType: 'bill_of_lading' }] },
  } });
  const both = await Promise.all([1, 2].map(() => recordDecisions(read.id, { orgId: b.orgId, userId: b.userId }, { filingId: isf.id, decisions: [] })));
  expect(both.every(Boolean)).toBe(true);
  const [doc, ...more] = await prisma.document.findMany({ where: { orgId: b.orgId } });
  expect(more).toEqual([]);
  expect(doc).toMatchObject({ fileName: 'bill.pdf', documentType: 'bol', sha256: 'c'.repeat(64) });
  expect(await prisma.auditLog.count({ where: { entityId: isf.id, action: 'document.uploaded' } })).toBe(1);
});

it('the same file twice is one document, also at the same moment', async () => {
  const b = await broker();
  const { id } = await makeEntry(b.orgId, b.userId, b.filerCode);
  const url = `/records/abi_document/${id}/documents`;
  await Promise.all([1, 2, 3].map(() => b.call('POST', url, form([['a.pdf', PDF], ['b.pdf', PDF]]))));
  expect((await b.call('GET', url)).body.data).toHaveLength(1);
});

it('a send at the same moment as a removal: one of the two sees the other', async () => {
  const b = await broker();
  const { id } = await makeEntry(b.orgId, b.userId, b.filerCode);
  const url = `/records/abi_document/${id}/documents`;
  const doc = (await b.call('POST', url, form([['a.pdf', PDF]]))).body.data[0].id;
  let removed!: Promise<{ status: number }>;
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM abi_documents WHERE id = ${id}::uuid FOR UPDATE`;
    removed = b.call('DELETE', `${url}/${doc}`);
    await new Promise((r) => setTimeout(r, 300));
    await tx.abiDocument.update({ where: { id }, data: { sentAt: new Date() } });
  });
  expect((await removed).status).toBe(409);
});

describe('what is taken', () => {
  const OLD_OFFICE = Buffer.concat([Buffer.from('d0cf11e0a1b11ae1', 'hex'), Buffer.alloc(1024)]);
  it.each([
    ['an older Word file', 'letter.doc', OLD_OFFICE, 'application/msword', 'application/msword'],
    ['an older Excel file', 'list.xls', OLD_OFFICE, 'application/vnd.ms-excel', 'application/vnd.ms-excel'],
    ['a CSV file from Windows', 'list.csv', 'a,b\n1,2', 'application/vnd.ms-excel', 'text/csv'],
    ['a PDF that is called a picture', 'x.png', PDF, 'image/png', 'application/pdf'],
  ])('%s', async (_what, name, bytes, says, is) => {
    const b = await broker();
    const isf = await makeIsf(b.orgId, b.userId);
    const added = await b.call('POST', `/records/filing/${isf.id}/documents`, form([[name, bytes, says]]));
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    expect((await prisma.document.findUniqueOrThrow({ where: { id: added.body.data[0].id } })).fileType).toBe(is);
  });

  it.each([
    ['a program', 'x.exe', 'MZ', 'application/x-msdownload'],
    ['a program that is called a PDF', 'x.pdf', 'MZ\u0000\u0000', 'application/pdf'],
    ['bytes that are called text', 'x.txt', Buffer.from([1, 0, 2]), 'text/plain'],
  ])('not %s, nor what came with it', async (_what, name, bytes, says) => {
    const b = await broker();
    const isf = await makeIsf(b.orgId, b.userId);
    const before = fs.readdirSync(uploadsDir()).length;
    expect((await b.call('POST', `/records/filing/${isf.id}/documents`, form([['good.pdf', PDF], [name, bytes as never, says]]))).status).toBe(400);
    expect(await prisma.document.count({ where: { orgId: b.orgId } })).toBe(0);
    expect(fs.readdirSync(uploadsDir()).length).toBe(before);
  });
});

it('a viewer reads and changes nothing', async () => {
  const b = await broker();
  const { id } = await makeEntry(b.orgId, b.userId, b.filerCode);
  const url = `/records/abi_document/${id}/documents`;
  const doc = (await b.call('POST', url, form([['a.pdf', PDF]]))).body.data[0].id;
  await prisma.user.update({ where: { id: b.userId }, data: { role: 'viewer' } });
  expect((await b.call('GET', url)).status).toBe(200);
  expect((await b.call('POST', url, form([['b.pdf', PDF]]))).status).toBe(403);
  expect((await b.call('DELETE', `${url}/${doc}`)).status).toBe(403);
  expect((await b.call('POST', `${url}/${doc}/replaced`, { reason: 'because' })).status).toBe(403);
});

describe('until when they must be kept', () => {
  const until = async (b: Broker, kind: Kind, id: string) => (await b.call('GET', `/records/${kind}/${id}/documents`)).body.keepUntil;

  it('is not said before the filing was sent', async () => {
    const b = await broker();
    expect(await until(b, 'abi_document', (await makeEntry(b.orgId, b.userId, b.filerCode, { entryDate: '20260301' })).id)).toBeNull();
  });

  it('an entry: five years from the entry, or from the release when that is later', async () => {
    const b = await broker();
    const { id, entryNumber } = await makeEntry(b.orgId, b.userId, b.filerCode, { entryDate: '20240229', arrivalDate: '20240301', sentAt: new Date() });
    // Never a day short.
    expect(await until(b, 'abi_document', id)).toEqual({ on: '2029-03-01', from: 'entry' });
    await prisma.cargoRelease.create({ data: { orgId: b.orgId, abiDocumentId: id, entryNumber: entryNumber!.replace(/-/g, ''), releaseDate: '20240305', summaryDue: '20240319' } });
    expect(await until(b, 'abi_document', id)).toEqual({ on: '2029-03-05', from: 'entry' });
  });

  it('an entry without a usable date: from the arrival, then from the send in Washington', async () => {
    const b = await broker();
    const { id } = await makeEntry(b.orgId, b.userId, b.filerCode, { entryDate: '20261399', importDate: '20260401', arrivalDate: '20260502', sentAt: new Date('2026-05-02T02:00:00Z') });
    expect(await until(b, 'abi_document', id)).toEqual({ on: '2031-05-02', from: 'arrival' });
    await prisma.abiDocument.update({ where: { id }, data: { importDate: null, arrivalDate: null } });
    expect(await until(b, 'abi_document', id)).toEqual({ on: '2031-05-01', from: 'sent' });
  });

  it('an ISF: as long as the entry made from it', async () => {
    const b = await broker();
    const isf = await makeIsf(b.orgId, b.userId, { submittedAt: new Date('2026-01-10T12:00:00Z'), estimatedArrival: new Date('2025-02-01T00:00:00Z') });
    await sent(b, 'filing', isf.id);
    // The year was typed wrong: never less than from the send.
    expect(await until(b, 'filing', isf.id)).toEqual({ on: '2031-01-10', from: 'sent' });
    await prisma.filing.update({ where: { id: isf.id }, data: { estimatedArrival: new Date('2026-02-01T00:00:00Z') } });
    expect(await until(b, 'filing', isf.id)).toEqual({ on: '2031-02-01', from: 'arrival' });
    await makeEntry(b.orgId, b.userId, b.filerCode, { filingId: isf.id, entryDate: '20260210' });
    expect(await until(b, 'filing', isf.id)).toEqual({ on: '2031-02-10', from: 'entry' });
  });

  it('an in-bond and an air waybill, also when the send failed', async () => {
    const b = await broker();
    const inbond = await makeInbond(b.orgId, b.userId, { filerCode: b.filerCode, arrivedAt: new Date('2026-03-03T17:00:00Z') });
    const bill = await makeAirBill(b.orgId, b.userId);
    await sent(b, 'inbond_filing', inbond.id);
    await sent(b, 'air_house_waybill', bill.id);
    expect(await until(b, 'inbond_filing', inbond.id)).toEqual({ on: '2031-03-03', from: 'arrival' });
    expect(await until(b, 'air_house_waybill', bill.id)).toMatchObject({ from: 'sent' });
  });
});

it('an unknown kind is not found', async () => {
  const b = await broker();
  expect((await b.call('GET', `/records/user/${b.userId}/documents`)).status).toBe(404);
});
