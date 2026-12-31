/** The audit pack of a filing: all that is ours, letter for letter, and nothing of anybody else. */
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import 'express-async-errors';
import jwt from 'jsonwebtoken';
import type { AddressInfo, Server } from 'node:net';
import { unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { makeAirBill, makeEntry, makeInbond, makeIsf, makeOrg } from '../../__dbtests__/fixtures.js';
import { env } from '../../config/env.js';
import { prisma } from '../../config/database.js';
import { clientOwner, sealPun } from '../../services/cbp/payer.js';
import { uploadsDir } from '../../services/docExtraction/store.js';
import auditPacks from '../auditPacks.js';

vi.mock('../../middleware/rateLimiter.js', async (original) =>
  Object.fromEntries(Object.keys(await original<object>()).map((name) => [name, (_req: unknown, _res: unknown, next: () => void) => next()])));

let base: string;
let server: Server & { closeAllConnections(): void };
beforeAll(async () => {
  const app = express().use('/audit-packs', auditPacks);
  app.use(((_err, _req, res, _next) => { res.status(500).json({ error: 'x' }); }) as express.ErrorRequestHandler);
  server = app.listen(0, '127.0.0.1') as never;
  await new Promise((done) => server.once('listening', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/audit-packs`;
});
const stored: string[] = [];
afterAll(async () => {
  for (const f of stored) fs.rmSync(path.join(uploadsDir(), f), { force: true });
  server.closeAllConnections(); server.close(); await prisma.$disconnect();
});

async function broker(role = 'owner') {
  const { org, user, filerCode } = await makeOrg();
  await prisma.user.update({ where: { id: user.id }, data: { role } });
  return { orgId: org.id, userId: user.id, filerCode };
}
type Broker = Awaited<ReturnType<typeof broker>>;
const ask = (b: Broker, kind: string, id: string) => fetch(`${base}/${kind}/${id}`, { headers: { authorization: `Bearer ${jwt.sign({ sub: b.userId }, env.JWT_ACCESS_SECRET)}` } });
async function pack(b: Broker, kind: string, id: string) {
  const res = await ask(b, kind, id);
  const bytes = new Uint8Array(await res.arrayBuffer());
  expect(res.status, Buffer.from(bytes).toString()).toBe(200);
  const files = Object.fromEntries(Object.entries(unzipSync(bytes)).map(([name, data]) => [name, Buffer.from(data)]));
  const page = (name: string) => files[name].toString('utf8');
  return { res, files, page, names: Object.keys(files), all: Object.entries(files).filter(([n]) => !n.endsWith('.pdf')).map(([, d]) => d.toString('utf8')).join('\n') };
}
const send = (b: Broker, entityType: string, entityId: string, over: Record<string, unknown> = {}) => prisma.cbpTransmission.create({
  data: { orgId: b.orgId, environment: 'MOCK', application: 'AE', action: 'A', entityType, entityId, filerCode: 'S7P', userDataTag: randomUUID().slice(0, 20), wireText: 'A1303S7PHUSHUP123126     AE\nB1303S7PAE\n10 OUR ENTRY\nZ1303S7P      123126', status: 'SENT', sentAt: new Date(), ...over } as never,
});
const answer = (over: Record<string, unknown>) => prisma.cbpInboundMessage.create({ data: { environment: 'MOCK', mqMessageId: randomUUID().replace(/-/g, ''), rawText: 'X', application: 'AX', ...over } as never });
async function file(b: Broker, kind: string, id: string, over: Record<string, unknown> = {}, content = '%PDF-1.4 mine') {
  const storagePath = `${randomUUID()}.pdf`;
  fs.mkdirSync(uploadsDir(), { recursive: true });
  fs.writeFileSync(path.join(uploadsDir(), storagePath), content); stored.push(storagePath);
  return prisma.document.create({ data: { orgId: b.orgId, uploadedById: b.userId, fileName: 'invoice.pdf', documentType: 'commercial_invoice', fileType: 'application/pdf', fileSizeBytes: content.length, storagePath, sha256: createHash('sha256').update(content).digest('hex'), links: { create: { entityType: kind, entityId: id } }, ...over } as never });
}
const KINDS = {
  filing: (b: Broker) => makeIsf(b.orgId, b.userId),
  abi_document: (b: Broker) => makeEntry(b.orgId, b.userId, b.filerCode),
  inbond_filing: (b: Broker) => makeInbond(b.orgId, b.userId, { filerCode: b.filerCode }),
  air_house_waybill: (b: Broker) => makeAirBill(b.orgId, b.userId),
};
type Kind = keyof typeof KINDS;

describe.each(Object.keys(KINDS) as Kind[])('%s', (kind) => {
  it('gives messages, documents, page and checksums, and records it', async () => {
    const b = await broker();
    const { id } = await KINDS[kind](b);
    const tx = await send(b, kind, id);
    await answer({ transmissionId: tx.id, rawText: 'A1303S7P      123126     AX\nE0 ACCEPTED' });
    await file(b, kind, id);
    const { res, files, names, page } = await pack(b, kind, id);
    expect(res.headers.get('content-disposition')).toMatch(/audit-pack-.*\.zip/);
    const folder = names.find((n) => /^filings\/[^/]+\/index\.html$/.test(n))!.replace('/index.html', '');
    expect(files[`${folder}/messages/01-sent-AE.txt`].toString()).toBe(tx.wireText.replace('HUSHUP', '******'));
    expect(files[`${folder}/messages/02-answer-AX.txt`].toString()).toBe('A1303S7P      123126     AX\nE0 ACCEPTED');
    expect(files[`${folder}/documents/01-invoice.pdf`].toString()).toBe('%PDF-1.4 mine');
    // Every link on every page leads to a file in the pack.
    for (const n of names.filter((x) => x.endsWith('.html'))) for (const [, to] of page(n).matchAll(/href="([^"]+)"/g)) expect(names).toContain(path.posix.join(path.posix.dirname(n), to));
    const sums = files['checksums.txt'].toString().trim().split('\n').map((l) => l.split('  '));
    expect(sums.map(([, n]) => n).sort()).toEqual(names.filter((n) => n !== 'checksums.txt').sort());
    for (const [sum, n] of sums) expect(createHash('sha256').update(files[n]).digest('hex')).toBe(sum);
    expect(page('index.html')).not.toContain('What is missing');
    const line = await prisma.auditLog.findFirstOrThrow({ where: { entityId: id, action: 'audit_pack.downloaded' } });
    expect(line).toMatchObject({ orgId: b.orgId, userId: b.userId, entityType: kind });
    expect(page(`${folder}/index.html`)).toContain('Audit pack downloaded');
  });

  it('is not there for another company', async () => {
    const [b, other] = [await broker(), await broker()];
    const { id } = await KINDS[kind](b);
    expect((await ask(other, kind, id)).status).toBe(404);
    expect(await prisma.auditLog.count({ where: { action: 'audit_pack.downloaded', entityId: id } })).toBe(0);
  });
});

it.each(['operator', 'viewer'])('is not for %ss', async (role) => {
  const b = await broker(role);
  expect((await ask(b, 'filing', (await makeIsf(b.orgId, b.userId)).id)).status).toBe(403);
});
it('refuses what is no filing', async () => {
  const b = await broker();
  expect((await ask(b, 'filing', 'x')).status).toBe(404);
  expect((await ask(b, 'user', b.userId)).status).toBe(404);
});

it('of a message with several answers, only the one of this filing', async () => {
  const b = await broker();
  const { id } = await makeIsf(b.orgId, b.userId);
  const tx = await send(b, 'filing', id, { application: 'SF' });
  const mqMessageId = randomUUID().replace(/-/g, '');
  await answer({ mqMessageId, application: 'SO', rawText: 'MINE AND THEIRS', matchedEntityType: 'several_answers' });
  await answer({ mqMessageId, part: 1, application: 'SO', rawText: 'MINE', transmissionId: tx.id });
  await answer({ mqMessageId, part: 2, application: 'SO', rawText: 'THEIRS', matchedEntityType: 'filing', matchedEntityId: randomUUID() });
  const { all } = await pack(b, 'filing', id);
  expect(all).toContain('MINE');
  expect(all).not.toContain('THEIRS');
  expect(all).toContain('Our part of a message');
});

it('an older message that was never cut gives up only our answer', async () => {
  const b = await broker();
  const { id } = await makeEntry(b.orgId, b.userId, b.filerCode);
  const tx = await send(b, 'abi_document', id, { application: 'SE', userDataTag: 'OURTAG0001' });
  const block = (tag: string, text: string) => [`B1303S7PSO${' '.repeat(80)}`.slice(0, 80), `SO10${text}`, 'Y1303S7PSO'].map((l) => (l.startsWith('B') ? l.slice(0, 59) + tag.padEnd(21) : l));
  await answer({ application: 'SO', transmissionId: tx.id, rawText: ['A1303S7P      123126     SO', ...block('OURTAG0001', 'MINE'), ...block('OTHERTAG01', 'THEIRS'), 'Z1303S7P      123126'].join('\n') });
  const { all } = await pack(b, 'abi_document', id);
  expect(all).not.toContain('THEIRS');
  expect(all).toContain('SO10MINE');
  expect(all).toContain('Our part of a message');
});

it('the entry brings its ISF, its release and the data copy', async () => {
  const b = await broker();
  const isf = await makeIsf(b.orgId, b.userId);
  const entry = await makeEntry(b.orgId, b.userId, b.filerCode, { filingId: isf.id });
  const { names, page } = await pack(b, 'abi_document', entry.id);
  expect(names.filter((n) => /^filings\/[^/]+\/index\.html$/.test(n))).toHaveLength(2);
  expect(names.some((n) => n.endsWith('/entry-summary.pdf'))).toBe(true);
  expect(page('index.html')).toContain('2 filings');
});

it('says which file is missing or was changed', async () => {
  const b = await broker();
  const { id } = await makeIsf(b.orgId, b.userId);
  await file(b, 'filing', id, { fileName: 'gone.pdf', storagePath: 'not-there.pdf' });
  await file(b, 'filing', id, { fileName: 'changed.pdf', sha256: 'f'.repeat(64) });
  await file(b, 'filing', id, { fileName: 'removed.pdf', deletedAt: new Date() });
  const { page, names, all } = await pack(b, 'filing', id);
  expect(page('index.html')).toContain('&quot;gone.pdf&quot; is missing');
  expect(page('index.html')).toContain('&quot;changed.pdf&quot; is not the file that was uploaded');
  expect(names.filter((n) => n.includes('/documents/'))).toHaveLength(1);
  expect(all).not.toContain('removed.pdf');
});

it('a name that is typed cannot leave the pack or run on the page', async () => {
  const b = await broker();
  const { id } = await makeIsf(b.orgId, b.userId, { houseBol: '../../<img src=x>', importerName: '<script>alert(1)</script>' });
  await file(b, 'filing', id, { fileName: '..\\..\\"><script>x</script>.pdf' });
  const { names, all } = await pack(b, 'filing', id);
  for (const n of names) expect(n).toMatch(/^[A-Za-z0-9-]+(\/[A-Za-z0-9-]+)*\.(html|txt|pdf)$/);
  expect(all).not.toMatch(/<script|<img/);
  expect(all).toContain('&lt;script&gt;alert(1)');
});

it('one at a time for a company, and again when it is done', async () => {
  const b = await broker();
  const { id } = await makeIsf(b.orgId, b.userId);
  const both = await Promise.all([ask(b, 'filing', id), ask(b, 'filing', id)]);
  await Promise.all(both.map((r) => r.arrayBuffer()));
  expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
  await pack(b, 'filing', id);
});

it('a pack that breaks halfway is a failed download, not a small pack', async () => {
  const b = await broker();
  const { id } = await makeIsf(b.orgId, b.userId);
  await file(b, 'filing', id);
  const broken = vi.spyOn(prisma.filingApproval, 'findMany').mockRejectedValueOnce(new Error('gone'));
  await expect(ask(b, 'filing', id).then((r) => r.arrayBuffer())).rejects.toThrow();
  broken.mockRestore();
  await pack(b, 'filing', id);
});

describe('says what is not as it seems', () => {
  const viaGateway = (b: Broker, over: Record<string, unknown>) => prisma.submissionLog.create({ data: { orgId: b.orgId, method: 'POST', url: '/api/documents', ...over } as never });

  it('an ISF that never left is not called sent because its entry was', async () => {
    const b = await broker();
    const isf = await makeIsf(b.orgId, b.userId);
    const entry = await makeEntry(b.orgId, b.userId, b.filerCode, { filingId: isf.id });
    await send(b, 'abi_document', entry.id);
    const { page, names } = await pack(b, 'abi_document', entry.id);
    expect(page('index.html')).not.toContain('What is missing');
    expect(page(names.find((n) => /^filings\/ISF.*index\.html$/.test(n))!)).toContain('This ISF was not sent');
  });

  it('a send through the gateway is named, also next to messages of our own', async () => {
    const b = await broker();
    const { id } = await makeIsf(b.orgId, b.userId);
    await viaGateway(b, { filingId: id, createdAt: new Date('2026-03-02T15:00:00Z') });
    await send(b, 'filing', id);
    expect((await pack(b, 'filing', id)).page('index.html')).toMatch(/through a gateway on Mar 2, 2026.*not here/);
  });

  it('an answer we could not handle yet is there, and is said to be', async () => {
    const b = await broker();
    const { id } = await makeEntry(b.orgId, b.userId, b.filerCode);
    const tx = await send(b, 'abi_document', id);
    await answer({ userDataTag: tx.userDataTag, rawText: 'A1303S7P      123126     AX\nE0 ODD', parseError: 'odd' });
    await answer({ userDataTag: 'SOMEBODYELSE', rawText: 'THEIRS' });
    const { all } = await pack(b, 'abi_document', id);
    expect(all).toContain('E0 ODD');
    expect(all).toContain('not handled by MyCargoLens yet');
    expect(all).not.toContain('THEIRS');
  });

  it('of an air message for several waybills, each gets its own answer only', async () => {
    const [b, other] = [await broker(), await broker()];
    const bills = [await makeAirBill(b.orgId, b.userId), await makeAirBill(other.orgId, other.userId), await makeAirBill(b.orgId, b.userId)];
    const key = (i: number) => `999-12345675-${bills[i].hawbNumber}`;
    const sent = [];
    for (const [i, bill] of bills.entries()) sent.push(await send(i === 1 ? other : b, 'air_house_waybill', bill.id, { application: 'FRI', awbKey: key(i) }));
    const row = await answer({ application: 'FSN', transmissionId: sent[0].id, matchedEntityType: 'air_house_waybill', matchedEntityId: bills[0].id, rawText: bills.map((x) => `FSN\n999-12345675-${x.hawbNumber}\nCSN/1C-10/31DEC1200`).join('\n') });
    for (const bill of bills) await prisma.airWaybillEvent.create({ data: { waybillId: bill.id, kind: 'FSN', inboundMessageId: row.id } });
    for (const [i, bill] of bills.entries()) {
      const { files, names } = await pack(i === 1 ? other : b, 'air_house_waybill', bill.id);
      const answers = names.filter((n) => n.includes('-answer-')).map((n) => files[n].toString());
      expect(answers).toHaveLength(1);
      for (const x of bills) expect(answers[0].includes(x.hawbNumber)).toBe(x.id === bill.id);
    }
  });

  it('a master gets the answers for its houses, but not for one that was filed itself', async () => {
    const [b, other] = [await broker(), await broker()];
    const serial = String(Math.floor(Math.random() * 9e7) + 1e7);
    const master = await makeAirBill(b.orgId, b.userId, { mawbSerial: serial });
    const house = await makeAirBill(other.orgId, other.userId, { mawbSerial: serial });
    const tx = await send(b, 'air_house_waybill', master.id, { application: 'FSQ', awbKey: `999-${serial}` });
    await send(other, 'air_house_waybill', house.id, { application: 'FRI', awbKey: `999-${serial}-${house.hawbNumber}` });
    await answer({ application: 'FSC', transmissionId: tx.id, rawText: ['UNFILED', house.hawbNumber].map((h) => `FSC\n999-${serial}-${h}\nFSC/10`).join('\n') });
    const { all } = await pack(b, 'air_house_waybill', master.id);
    expect(all).toContain('UNFILED');
    expect(all).not.toContain(house.hawbNumber);
  });

  it('the question about the manifest that a filing was made from', async () => {
    const b = await broker();
    const { id } = await makeIsf(b.orgId, b.userId);
    const q = await prisma.manifestQuery.create({ data: { orgId: b.orgId, userId: b.userId, bolNumber: 'X1', filingId: id } });
    await send(b, 'manifest_query', q.id, { application: 'CQ', wireText: 'CQ OURS' });
    expect((await pack(b, 'filing', id)).all).toContain('CQ OURS');
  });

  it('the test system of CBP, and a message that never left', async () => {
    const b = await broker();
    const { id } = await makeIsf(b.orgId, b.userId);
    await send(b, 'filing', id, { environment: 'CERT', status: 'ACCEPTED' });
    await send(b, 'filing', id, { status: 'FAILED' });
    await send(b, 'filing', id, { status: 'NOT_RECEIVED' });
    const { page, names } = await pack(b, 'filing', id);
    const filing = page(names.find((n) => /^filings\/.*index\.html$/.test(n))!);
    expect(filing).toContain('test system');
    expect(page('index.html')).toContain('test system');
    expect(names.filter((n) => n.includes('-not-received-'))).toHaveLength(2);
    expect(filing).not.toContain('NOT_RECEIVED');
  });

  it('a message we could only keep in part, with or without its original', async () => {
    const b = await broker();
    const { id } = await makeIsf(b.orgId, b.userId);
    const tx = await send(b, 'filing', id);
    const a = await answer({ transmissionId: tx.id });
    await prisma.cbpUnreadableMessage.create({ data: { environment: 'MOCK', mqMessageId: a.mqMessageId } });
    const { page, all } = await pack(b, 'filing', id);
    expect(page('index.html')).toContain('not here letter for letter');
    expect(all).not.toContain('MyCargoLens keeps what was received');
    expect(all).not.toContain('As sent and received, letter for letter');
  });

  it('a pack that fails before it starts is an error, not a zip', async () => {
    const b = await broker();
    const { id } = await makeIsf(b.orgId, b.userId);
    const broken = vi.spyOn(prisma.organization, 'findUniqueOrThrow').mockRejectedValueOnce(new Error('gone'));
    const res = await ask(b, 'filing', id);
    broken.mockRestore();
    expect(res.status).toBe(500);
    expect(res.headers.get('content-type')).toContain('json');
    expect(res.headers.get('content-disposition')).toBeNull();
  });
});

describe('many at once', () => {
  const many = (b: Broker, query: string) => fetch(`${base}${query}`, { headers: { authorization: `Bearer ${jwt.sign({ sub: b.userId }, env.JWT_ACCESS_SECRET)}` } });
  const read = async (res: Response) => { const bytes = new Uint8Array(await res.arrayBuffer()); expect(res.status, Buffer.from(bytes).toString().slice(0, 300)).toBe(200); return Object.fromEntries(Object.entries(unzipSync(bytes)).map(([n, d]) => [n, Buffer.from(d)])); };
  const folders = (files: Record<string, Buffer>) => Object.keys(files).filter((n) => /^filings\/[^/]+\/index\.html$/.test(n));
  const size = async (b: Broker, query: string) => (await many(b, `/size${query}`)).json();
  // CLIENT_FILES can be off here: MyCargoLens staff see it then.
  const withClient = async () => {
    const b = await broker();
    await prisma.user.update({ where: { id: b.userId }, data: { isPlatformAdmin: true } });
    env.CLIENT_FILES = 'staff';
    const client = await prisma.client.create({ data: { orgId: b.orgId, name: 'Acme <Foods>' } });
    await prisma.clientImporterNumber.create({ data: { orgId: b.orgId, clientId: client.id, number: '12-3456789', numberType: 'EIN' } });
    return { b, client };
  };

  it('takes what was first sent in the period, by the day in Washington', async () => {
    const b = await broker();
    const at = async (sentAt: string, over = {}) => { const f = await makeIsf(b.orgId, b.userId, { submittedAt: new Date(sentAt), ...over }); return f.houseBol!; };
    const [before, first, last, after] = [await at('2026-03-01T04:59:00Z'), await at('2026-03-01T05:01:00Z'), await at('2026-04-01T03:59:00Z'), await at('2026-04-01T04:01:00Z')];
    const draft = (await makeIsf(b.orgId, b.userId)).houseBol!;
    // Sent before the period, and corrected in it.
    const early = await makeIsf(b.orgId, b.userId, { submittedAt: new Date('2026-03-10T12:00:00Z') });
    await send(b, 'filing', early.id, { sentAt: new Date('2026-02-10T12:00:00Z') });
    const q = '?first=2026-03-01&last=2026-03-31';
    expect(await size(b, q)).toMatchObject({ filings: 2, problem: null });
    const index = (await read(await many(b, `/${q}`)))['index.html'].toString();
    for (const bill of [first, last]) expect(index).toContain(bill);
    for (const bill of [before, after, draft, early.houseBol!]) expect(index).not.toContain(bill);
    expect(await prisma.auditLog.findFirst({ where: { orgId: b.orgId, action: 'audit_pack.downloaded' } })).toMatchObject({ entityType: 'organization', entityId: b.orgId });
  });

  it('of all four kinds, each once, with the ISF of an entry and an entry of which only the release went', async () => {
    const b = await broker();
    const isf = await makeIsf(b.orgId, b.userId);
    const entry = await makeEntry(b.orgId, b.userId, b.filerCode, { filingId: isf.id });
    const inbond = await makeInbond(b.orgId, b.userId, { filerCode: b.filerCode });
    const air = await makeAirBill(b.orgId, b.userId);
    const released = await makeEntry(b.orgId, b.userId, b.filerCode);
    const release = await prisma.cargoRelease.create({ data: { orgId: b.orgId, abiDocumentId: released.id, entryNumber: released.entryNumber! } });
    for (const [kind, id] of [['cargo_release', release.id], ['abi_document', entry.id], ['abi_document', entry.id], ['inbond_filing', inbond.id], ['air_house_waybill', air.id], ['no_filing', randomUUID()]] as const) await send(b, kind, id);
    const files = await read(await many(b, '/?first=2020-01-01&last=2099-01-01'));
    expect(folders(files).map((n) => /^filings\/(Air-waybill|Entry|ISF|In-bond)-/.exec(n)?.[1]).sort()).toEqual(['Air-waybill', 'Entry', 'Entry', 'ISF', 'In-bond']);
  });

  it('counts a send through the gateway, also one with an unknown end or one that was sent again since', async () => {
    const b = await broker();
    const unknown = await makeIsf(b.orgId, b.userId);
    const again = await makeEntry(b.orgId, b.userId, b.filerCode, { sentAt: new Date('2026-05-10T12:00:00Z') });
    const createdAt = new Date('2026-03-10T12:00:00Z');
    const log = { orgId: b.orgId, method: 'POST', createdAt };
    await prisma.submissionLog.createMany({ data: [{ ...log, url: '/api/documents', filingId: unknown.id }, { ...log, url: '/api/abi/documents', correlationId: again.id }, { ...log, url: '/api/lookups', filingId: (await makeIsf(b.orgId, b.userId)).id }] });
    expect(await size(b, '?first=2026-03-01&last=2026-03-31')).toMatchObject({ filings: 2 });
    expect(await size(b, '?first=2026-05-01&last=2026-05-31')).toMatchObject({ filings: 0 });
    expect((await read(await many(b, '/?first=2026-03-01&last=2026-03-31')))['index.html'].toString()).toContain('never sent are not in it');
  });

  it('holds nothing of another company', async () => {
    const [b, other] = [await broker(), await broker()];
    const f = await makeIsf(other.orgId, other.userId, { submittedAt: new Date() });
    await send(other, 'filing', f.id);
    expect(await size(b, '?first=2020-01-01&last=2099-01-01')).toMatchObject({ filings: 0, problem: 'Nothing was sent in this period.' });
    expect((await many(b, '/?first=2020-01-01&last=2099-01-01')).status).toBe(422);
  });

  it('of a client: its file with papers, and the filings that are its own', async () => {
    const { b, client } = await withClient();
    const mine = await makeIsf(b.orgId, b.userId, { clientId: client.id, submittedAt: new Date('2026-03-10T12:00:00Z') });
    const theirs = await makeIsf(b.orgId, b.userId, { submittedAt: new Date('2026-03-10T12:00:00Z'), importerNumber: '98-7654321' });
    const power = await prisma.clientPowerOfAttorney.create({ data: { orgId: b.orgId, clientId: client.id, kind: 'GENERAL', signerName: 'Pat Doe', signedOn: new Date('2026-01-05') } as never });
    await file(b, 'power_of_attorney', power.id, { fileName: 'poa.pdf' }, '%PDF signed');
    await file(b, 'power_of_attorney', power.id, { fileName: 'old-poa.pdf', deletedAt: new Date() });
    expect(await size(b, `?client=${client.id}`)).toMatchObject({ filings: 1, documents: 1, bytes: 11, problem: null });
    const files = await read(await many(b, `/?client=${client.id}`));
    expect(files['client/power-of-attorney/01-poa.pdf'].toString()).toBe('%PDF signed');
    const page = files['client/index.html'].toString();
    expect(page).toMatch(/old-poa\.pdf.*was removed/);
    expect(page).toContain('Acme &lt;Foods&gt;');
    for (const w of ['12-3456789', 'Pat Doe', 'Jan 5, 2026', 'poa.pdf']) expect(page).toContain(w);
    expect(page).not.toMatch(new RegExp(`${client.id}|${b.orgId}`));
    expect(files['index.html'].toString()).toContain(mine.houseBol!);
    expect(files['index.html'].toString()).not.toContain(theirs.houseBol!);
    expect(await size(b, `?client=${client.id}&first=2026-04-01&last=2026-04-30`)).toMatchObject({ filings: 0, problem: null });
  });

  it('of a client: its payer unit number as ••••17, never the number or its sealed form', async () => {
    const { b, client } = await withClient();
    await prisma.client.update({ where: { id: client.id }, data: sealPun(clientOwner(client.id), '904417') });
    const sealed = (await prisma.client.findUniqueOrThrow({ where: { id: client.id } })).payerUnitNumberEnc!;
    const page = (await read(await many(b, `/?client=${client.id}`)))['client/index.html'].toString();
    expect(page).toContain('••••17');
    expect(page).not.toContain('904417');
    expect(page).not.toContain(sealed.split(':')[2]);
  });

  it('refuses another company’s client, a period without an end, and what is no day', async () => {
    const [{ client }, { b }] = [await withClient(), await withClient()];
    expect((await many(b, `/?client=${client.id}`)).status).toBe(404);
    expect((await many(b, `/size?client=${client.id}`)).status).toBe(404);
    for (const q of ['', '?first=2026-01-01', '?first=2026-02-30&last=2026-03-01', '?first=2026-03-02&last=2026-03-01', '?first=x&last=y']) expect((await many(b, `/${q}`)).status).toBe(400);
  });

  it('is refused when it is too much, before anything is made', async () => {
    const b = await broker();
    await prisma.filing.createMany({ data: Array.from({ length: 501 }, (_, i) => ({ orgId: b.orgId, createdById: b.userId, filingType: 'ISF-10', houseBol: `MANY${i}`, submittedAt: new Date() })) });
    expect((await size(b, '?first=2020-01-01&last=2099-01-01')).problem).toMatch(/501 filings.*up to 500/);
    expect((await many(b, '/?first=2020-01-01&last=2099-01-01')).status).toBe(422);
    expect(await prisma.auditLog.count({ where: { orgId: b.orgId, action: 'audit_pack.downloaded' } })).toBe(0);
  });
});
