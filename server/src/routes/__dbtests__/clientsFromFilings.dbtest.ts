/** Clients out of past filings: joined on a proven importer number only, and the same result however often it runs. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serve } from '../../__dbtests__/http.js';
import { makeEntry, makeIsf, makeOrg } from '../../__dbtests__/fixtures.js';
import { prisma } from '../../config/database.js';
import clients from '../clients.js';

let api: Awaited<ReturnType<typeof serve>>;
beforeAll(async () => { api = await serve({ '/api/v1/clients': clients }); });
afterAll(async () => { await api.stop(); await prisma.$disconnect(); });

type Json = Record<string, any>;
async function broker() {
  const made = await makeOrg();
  await prisma.user.update({ where: { id: made.user.id }, data: { role: 'operator' } });
  const [orgId, userId] = [made.org.id, made.user.id];
  const call = (method: string, body?: unknown, path = '/from-filings', as = userId) => api.call(as, method, `/api/v1/clients${path}`, body);
  return {
    orgId, userId, call,
    isf: (importerName: string | null, importerNumber: string | null, over: Json = {}) => makeIsf(orgId, userId, { importerName, importerNumber, status: 'accepted', cbpState: 'ON_FILE', ...over }),
    entry: async (ior: Json, over: Json = {}) => {
      const e = await makeEntry(orgId, userId, made.filerCode);
      const p = e.payload as Json;
      const payload = { ...p, ior: { ...p.ior, ...ior } };
      return prisma.abiDocument.update({ where: { id: e.id }, data: { status: 'ACCEPTED', cbpState: 'ON_FILE', payload, acceptedVersion: { payload }, ...over } as never });
    },
    plan: async () => (await call('GET')).body,
    add: (rows: Json[]) => call('POST', { picks: rows.map((r) => ({ ref: r.ref, number: r.number, name: r.names[0], reason: r.reason })) }),
    all: async () => (await prisma.client.findMany({ where: { orgId }, include: { numbers: true }, orderBy: { name: 'asc' } })).map((c) => [c.name, ...c.numbers.map((n) => n.number)]),
  };
}
const [A, B_, C] = ['12-3456789', '98-7654321', '260101-12345'];
const brief = (rows: Json[]) => rows.map((r) => [r.reason, r.number, ...r.names]).sort((x, y) => String(x).localeCompare(String(y)));

it('one client per importer number, and a second run changes nothing', async () => {
  const b = await broker();
  await b.isf('Acme Imports', A); await b.isf('ACME  IMPORTS.', '123456789'); await b.isf('Acme Imports', '12345 6789'); await b.entry({ name: 'Acme Imports', number: '12 3456789' });
  await b.isf('Zenith', C);
  const plan = await b.plan();
  expect(plan).toMatchObject({ unclear: [], totals: { ready: 2, unclear: 0 }, leftOut: 0 });
  expect(plan.ready.find((r: Json) => r.number === A)).toMatchObject({ isfs: 3, entries: 1, names: [expect.stringMatching(/acme/i)] });
  expect((await b.add(plan.ready)).body).toEqual({ added: 2, skipped: 0 });
  const after = await b.all();
  expect(after.map(([, ...numbers]) => numbers)).toEqual(expect.arrayContaining([[A], [C]]));
  // The same request again, another look, and an importer that files again.
  expect((await b.add(plan.ready)).body).toEqual({ added: 0, skipped: 2 });
  await b.isf('Acme Imports Inc', A);
  expect(await b.plan()).toMatchObject({ ready: [], unclear: [] });
  expect(await b.all()).toEqual(after);
  expect(await prisma.auditLog.findFirst({ where: { orgId: b.orgId, action: 'client.created' } })).toMatchObject({ userId: b.userId, newValue: { from: 'past filings', numbersAdded: [expect.stringContaining('•')] } });
});

it('two people adding at once make each client once', async () => {
  const b = await broker();
  await b.isf('Acme', A); await b.isf('Zenith', B_);
  const { ready } = await b.plan();
  const both = await Promise.all([b.add(ready), b.add([...ready].reverse())]);
  expect(both.map((r) => r.status)).toEqual([200, 200]);
  expect(both.reduce((n, r) => n + r.body.added, 0)).toBe(2);
  expect(await b.all()).toEqual([['Acme', A], ['Zenith', B_]]);
});

it('adds only the number the person saw, and one importer keeps its row while more filings come', async () => {
  const b = await broker();
  const first = await b.isf('Acme', A);
  const { ready: [seen] } = await b.plan();
  await b.entry({ name: 'Acme', number: A });
  expect((await b.plan()).ready[0].ref).toBe(seen.ref);
  // CBP accepted another number for that filing after the list was opened.
  await prisma.filing.update({ where: { id: first.id }, data: { importerNumber: B_ } });
  expect((await b.add([seen])).body).toEqual({ added: 0, skipped: 1 });
  expect(await b.all()).toEqual([]);
});

describe('left out', () => {
  it('whatever CBP did not accept, and what was changed after it did', async () => {
    const b = await broker();
    await b.isf('Draft', '11-1111111', { status: 'draft', cbpState: 'NOT_ON_FILE' });
    await b.isf('Rejected', '22-2222222', { status: 'rejected', cbpState: 'NOT_ON_FILE' });
    const e = await b.entry({ name: 'Then', number: A });
    await prisma.abiDocument.update({ where: { id: e.id }, data: { payload: { ...(e.payload as Json), ior: { name: 'Typing', number: B_ } } } as never });
    expect(brief((await b.plan()).ready)).toEqual([[undefined, A, 'Then']]);
  });

  it('filings where the broker is the importer, its own numbers however it uses them, and ISF-5s', async () => {
    const b = await broker();
    await prisma.organization.update({ where: { id: b.orgId }, data: { einNumber: '555555555' } });
    await b.entry({ name: 'Broker for one', number: '44-4444444', brokerActingAsIor: true });
    await b.entry({ name: 'Broker for another', number: '44-4444444', brokerActingAsIor: true });
    await b.entry({ name: 'Broker, number unreadable', number: '44-44', brokerActingAsIor: true });
    // The same number without the tick, and a part of the same company.
    await b.isf('Someone', '44-4444444'); await b.isf('Someone else', '55-5555555AB');
    await b.isf('Forwarder', A, { filingType: 'ISF-5' });
    await b.isf('Acme', B_);
    const plan = await b.plan();
    expect([brief(plan.ready), brief(plan.unclear), plan.leftOut]).toEqual([[[undefined, B_, 'Acme']], [], 5]);
  });
});

describe('for a person to look at', () => {
  it('says why, and never joins on a name', async () => {
    const b = await broker();
    await b.isf('Acme', A); await b.isf('Zenith', A);
    await b.isf(null, B_);
    await b.isf('Twin', C); await b.entry({ name: 'TWIN', number: '33-3333333' });
    await b.isf('Part', '66-6666666'); await b.isf('Whole', '66-6666666AB');
    const old = { status: 'accepted', cbpState: 'NOT_ON_FILE', ccFilingId: 'cc1' };
    await b.isf('Jane', '777889999', old); await b.isf('Odd', '12-34', old);
    const plan = await b.plan();
    expect(plan.ready).toEqual([]);
    expect(brief(plan.unclear)).toEqual([
      ['NAMES', A, 'Zenith', 'Acme'], ['NO_DASHES', null, 'Jane'], ['NO_NAME', B_], ['NOT_A_NUMBER', null, 'Odd'],
      ['RELATED', '33-3333333', 'TWIN'], ['RELATED', '66-6666666', 'Part'], ['RELATED', '66-6666666AB', 'Whole'], ['RELATED', C, 'Twin'],
    ].sort((x, y) => String(x).localeCompare(String(y))));
    // Confirmed one by one, under the name the person chose; what is not a number cannot be added.
    const pick = (number: string, name: string) => ({ ref: plan.unclear.find((r: Json) => r.number === number).ref, number, name, reason: plan.unclear.find((r: Json) => r.number === number).reason });
    const jane = { ref: plan.unclear.find((r: Json) => r.names[0] === 'Jane').ref, number: '77-7889999', name: 'Jane' };
    const { body } = await b.call('POST', { picks: [pick(A, 'Acme'), pick(B_, 'Named'), pick(C, 'Twin'), jane] });
    expect(body).toEqual({ added: 3, skipped: 1 });
    expect(await b.all()).toEqual([['Acme', A], ['Named', B_], ['Twin', C]]);
    const twin = (await prisma.client.findFirstOrThrow({ where: { orgId: b.orgId, name: 'Twin' } })).id;
    expect((await b.plan()).unclear.find((r: Json) => r.number === '33-3333333')).toMatchObject({ related: { id: twin, name: 'Twin' } });
  });

  it('nine digits alone are nobody\'s until the name fits too, also when CBP took them from us', async () => {
    const b = await broker();
    await b.isf('Acme', A); await b.add((await b.plan()).ready);
    await b.isf('Jane', '123456789'); await b.isf('Joe', '123 45 6789');
    expect(brief((await b.plan()).unclear)).toEqual([['NO_DASHES', null, 'Jane'], ['NO_DASHES', null, 'Joe']]);
  });

  it('a draft that names the broker as importer hides no client', async () => {
    const b = await broker();
    await b.isf('Acme', A);
    await b.entry({ name: 'Acme', number: A, brokerActingAsIor: true }, { status: 'DRAFT', cbpState: 'NOT_ON_FILE', acceptedVersion: undefined });
    expect(await b.plan()).toMatchObject({ ready: [{ number: A }], leftOut: 0 });
    // Nor does an accepted entry that may have been changed since.
    const e = await b.entry({ name: 'Acme', number: A, brokerActingAsIor: true });
    await prisma.$executeRaw`UPDATE abi_documents SET accepted_version = NULL WHERE id = ${e.id}::uuid`;
    expect(await b.plan()).toMatchObject({ ready: [{ number: A }], leftOut: 1 });
  });

  it('what may have been changed after CBP accepted it is not taken for granted', async () => {
    const b = await broker();
    await b.isf('Amended', A, { status: 'amended', cbpState: 'NOT_ON_FILE' });
    const e = await b.entry({ name: 'Old', number: B_ });
    await prisma.$executeRaw`UPDATE abi_documents SET accepted_version = NULL WHERE id = ${e.id}::uuid`;
    expect(brief((await b.plan()).unclear)).toEqual([['UNPROVEN', A, 'Amended'], ['UNPROVEN', B_, 'Old']]);
    await b.isf('Amended', A);
    expect(brief((await b.plan()).ready)).toEqual([[undefined, A, 'Amended']]);
  });

  it('adds nothing the person was not warned about, and names a related client whatever the reason', async () => {
    const b = await broker();
    await b.isf('Acme', A); await b.isf('Part', '66-6666666');
    const seen = (await b.plan()).ready;
    await b.isf('Zenith', A); await b.isf(null, '66-6666666AB');
    expect((await b.add(seen)).body).toEqual({ added: 0, skipped: 2 });
    expect((await b.plan()).unclear.find((r: Json) => r.reason === 'NO_NAME')).toMatchObject({ related: { name: 'Part' } });
  });

  it('nine digits alone count for the one number they fit', async () => {
    const b = await broker();
    const old = { status: 'accepted', cbpState: 'NOT_ON_FILE' };
    await b.isf('Jane', '777-88-9999'); await b.isf('Jane', '777889999', old);
    expect((await b.plan()).ready).toMatchObject([{ isfs: 2, names: ['Jane'] }]);
    await b.isf('Jane', '77-7889999');
    expect(brief((await b.plan()).unclear)).toContainEqual(['NO_DASHES', null, 'Jane']);
  });
});

it('no answer has a Social Security number, a viewer gets none of it, and another organization is untouched', async () => {
  const b = await broker(); const other = await broker();
  await b.isf('Jane', '123-45-6789');
  const { text, body } = await b.call('GET');
  expect(body.ready[0].number).toBe('•••-••-6789');
  expect(text).not.toMatch(/123-?45-?6789/);
  expect((await other.add(body.ready)).body).toEqual({ added: 0, skipped: 1 });
  expect((await other.plan()).ready).toEqual([]);
  const viewer = await prisma.user.create({ data: { orgId: b.orgId, role: 'viewer', email: `v-${b.orgId}@example.test`, passwordHash: 'x', firstName: 'V', lastName: 'T' } });
  for (const method of ['GET', 'POST']) expect((await b.call(method, method === 'POST' ? { picks: [] } : undefined, '/from-filings', viewer.id)).status).toBe(403);
  expect((await b.call('POST', { picks: [] })).status).toBe(422);
  await b.add(body.ready);
  expect(await b.all()).toEqual([['Jane', '123-45-6789']]);
});
