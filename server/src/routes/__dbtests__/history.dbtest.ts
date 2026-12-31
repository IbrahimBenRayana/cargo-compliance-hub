/** Who did what to a filing: every save leaves a row with what changed, in the same transaction. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { serve } from '../../__dbtests__/http.js';
import { makeAirBill, makeEntry, makeInbond, makeIsf, makeOrg } from '../../__dbtests__/fixtures.js';
import { prisma } from '../../config/database.js';
import { CAPABILITIES } from '../../config/plans.js';
import * as entitlements from '../../services/entitlements.js';
import { hashApiKey } from '../../middleware/apiKeyAuth.js';
import abiDocuments from '../abiDocuments.js';
import airManifest from '../airManifest.js';
import filings from '../filings.js';
import history from '../history.js';
import inbond from '../inbond.js';
import publicApi from '../publicApi.js';

vi.mock('../../middleware/rateLimiter.js', async (original) =>
  Object.fromEntries(Object.keys(await original<object>()).map((name) => [name, (_req: unknown, _res: unknown, next: () => void) => next()])));

let api: Awaited<ReturnType<typeof serve>>;
beforeAll(async () => {
  vi.spyOn(entitlements, 'getOrgEntitlements').mockResolvedValue({ hasActiveTier: true, canFile: true, entryPricingSet: true, capabilities: Object.values(CAPABILITIES) } as never);
  api = await serve({ '/isf': filings, '/entry': abiDocuments, '/inbond': inbond, '/air': airManifest, '/history': history });
});
afterAll(async () => { await api.stop(); await prisma.$disconnect(); });

type Json = Record<string, any>;
async function broker() {
  const made = await makeOrg();
  const user = await prisma.user.update({ where: { id: made.user.id }, data: { firstName: 'Ann', lastName: 'Broker', role: 'owner', isPlatformAdmin: true, emailVerified: true } });
  const call = (method: string, path: string, body?: Json) => api.call(user.id, method, path, body);
  return { ...made, orgId: made.org.id, userId: user.id, call };
}
type Broker = Awaited<ReturnType<typeof broker>>;
const rows = (entityId: string) => prisma.auditLog.findMany({ where: { entityId }, orderBy: { seq: 'asc' } }) as Promise<Json[]>;

const KINDS = {
  isf: { action: 'filing', make: (b: Broker) => makeIsf(b.orgId, b.userId), edit: () => ({ vesselName: 'OTHER NAME' }), field: 'vessel_name' },
  entry: {
    action: 'abi_document', make: (b: Broker) => makeEntry(b.orgId, b.userId, b.filerCode), field: 'payload.manifest.1.carrier.vesselName',
    edit: (r: Json) => ({ payload: { manifest: [{ ...r.payload.manifest[0], carrier: { ...r.payload.manifest[0].carrier, vesselName: 'OTHER NAME' } }] } }),
  },
  inbond: { action: 'inbond', make: (b: Broker) => makeInbond(b.orgId, b.userId, { filerCode: b.filerCode }), edit: (r: Json) => ({ payload: { ...r.payload, conveyance: 'OTHER NAME' } }), field: 'payload.conveyance' },
  air: { action: 'air_hawb', make: (b: Broker) => makeAirBill(b.orgId, b.userId), edit: (r: Json) => ({ payload: { ...r.payload, description: 'OTHER NAME' } }), field: 'payload.description' },
};

describe.each(Object.entries(KINDS))('%s', (path, kind) => {
  it('an edit says who, what stood there and what stands there now; the same save again says nothing', async () => {
    const b = await broker();
    const made = await kind.make(b) as Json;
    const edit = kind.edit(made);
    expect((await b.call('PATCH', `/${path}/${made.id}`, edit)).status).toBe(200);
    expect((await b.call('PATCH', `/${path}/${made.id}`, edit)).status).toBe(200);
    const [row, ...more] = await rows(made.id);
    expect(more).toEqual([]);
    expect(row).toMatchObject({ orgId: b.orgId, userId: b.userId, actorName: 'Ann Broker', via: 'APP', action: `${kind.action}.updated` });
    expect(row.newValue.changes).toContainEqual(expect.objectContaining({ field: kind.field, to: 'OTHER NAME' }));
  });

  it('a refused save leaves nothing', async () => {
    const b = await broker();
    const made = await kind.make(b) as Json;
    expect((await b.call('PATCH', `/${path}/${made.id}`, { ...kind.edit(made), version: 99 })).status).toBe(409);
    expect(await rows(made.id)).toEqual([]);
  });

  it('another company cannot leave a row on it', async () => {
    const [b, other] = [await broker(), await broker()];
    const made = await kind.make(b) as Json;
    expect((await other.call('PATCH', `/${path}/${made.id}`, kind.edit(made))).status).toBe(404);
    expect(await rows(made.id)).toEqual([]);
  });

  it('a deleted draft is still in the history', async () => {
    const b = await broker();
    const made = await kind.make(b) as Json;
    expect((await b.call('DELETE', `/${path}/${made.id}`)).status).toBeLessThan(300);
    expect(await rows(made.id)).toMatchObject([{ action: `${kind.action}.deleted`, via: 'APP', actorName: 'Ann Broker' }]);
  });
});

describe('a new filing', () => {
  it('is in the history, and so is where a copy came from', async () => {
    const b = await broker();
    const isf = await makeIsf(b.orgId, b.userId);
    const copy = await b.call('POST', `/isf/${isf.id}/duplicate`);
    expect(await rows(copy.body.id)).toMatchObject([{ action: 'filing.duplicated', newValue: { sourceFilingId: isf.id } }]);
    const entry = await b.call('POST', '/entry', { filingId: isf.id, payload: { entryType: '01' } });
    expect(await rows(entry.body.data.id)).toMatchObject([{ action: 'abi_document.created', newValue: { filingId: isf.id } }]);
  });

  it('is not made when its row cannot be written', async () => {
    const b = await broker();
    const isf = await makeIsf(b.orgId, b.userId);
    const before = await prisma.filing.count({ where: { orgId: b.orgId } });
    const name = `no_history_${b.orgId.replaceAll('-', '')}`;
    await prisma.$executeRawUnsafe(`ALTER TABLE audit_logs ADD CONSTRAINT ${name} CHECK (org_id <> '${b.orgId}') NOT VALID`);
    try {
      expect((await b.call('POST', `/isf/${isf.id}/duplicate`)).status).toBe(500);
    } finally {
      await prisma.$executeRawUnsafe(`ALTER TABLE audit_logs DROP CONSTRAINT ${name}`);
    }
    expect(await prisma.filing.count({ where: { orgId: b.orgId } })).toBe(before);
  });

  it('made with a key says which key', async () => {
    const b = await broker();
    const raw = `mcl_test_${b.orgId}`;
    const key = await prisma.apiKey.create({ data: { orgId: b.orgId, createdById: b.userId, name: 'ERP', keyHash: hashApiKey(raw), prefix: 'mcl_test', scopes: ['entries:write'] } });
    const server = await serve({ '/v1': publicApi });
    try {
      const made = await server.call(b.userId, 'POST', '/v1/entries', { payload: { entryType: '01' } }, { 'x-api-key': raw, authorization: `Bearer ${raw}` });
      expect(made.status).toBe(201);
      expect(await rows(made.body.data.id)).toMatchObject([{ via: 'API', apiKeyId: key.id, userId: b.userId }]);
    } finally { await server.stop(); }
  });
});

it('a day is kept as that day, whatever the time zone of the database', async () => {
  const b = await broker();
  const isf = await makeIsf(b.orgId, b.userId);
  const [{ name }] = await prisma.$queryRaw<[{ name: string }]>`SELECT current_database() AS name`;
  await prisma.$executeRawUnsafe(`ALTER DATABASE "${name}" SET TimeZone = 'America/Los_Angeles'`);
  await prisma.$disconnect();
  await b.call('PATCH', `/isf/${isf.id}`, { estimatedDeparture: '2027-01-10' });
  await prisma.$executeRawUnsafe(`ALTER DATABASE "${name}" RESET TimeZone`);
  await prisma.$disconnect();
  const [row] = await rows(isf.id);
  expect(row.newValue.changes).toContainEqual(expect.objectContaining({ field: 'estimated_departure', to: '2027-01-10T00:00:00+00:00' }));
});

describe('reading it on the filing', () => {
  const ENTITY = { isf: 'filing', entry: 'abi_document', inbond: 'inbond_filing', air: 'air_house_waybill' };
  const read = async (b: Broker, kind: keyof typeof KINDS, id: string, page = 1) => b.call('GET', `/history/${ENTITY[kind]}/${id}?page=${page}`);
  const add = (b: Broker, entityType: string, entityId: string, action: string, newValue: Json = {}, more: Json = {}) =>
    prisma.auditLog.create({ data: { orgId: b.orgId, userId: b.userId, via: 'APP', action, entityType, entityId, newValue, ...more } });

  it.each(Object.keys(KINDS) as Array<keyof typeof KINDS>)('%s: who changed what; not for another company', async (kind) => {
    const [b, other] = [await broker(), await broker()];
    const made = await KINDS[kind].make(b) as Json;
    await b.call('PATCH', `/${kind}/${made.id}`, KINDS[kind].edit(made));
    const { status, body } = await read(b, kind, made.id) as { status: number; body: Json };
    expect(status).toBe(200);
    expect(body.data).toHaveLength(1);
    expect(body.data[0]).toMatchObject({ by: 'Ann Broker', via: 'APP', changes: expect.arrayContaining([expect.objectContaining({ field: KINDS[kind].field, to: 'OTHER NAME' })]) });
    // Made by the test, not by the app: nothing says when it began.
    expect(body.whole).toBe(false);
    expect((await read(other, kind, made.id)).status).toBe(404);
  });

  it('holds what happened to the release and the events, newest first, a page at a time', async () => {
    const b = await broker();
    const entry = await makeEntry(b.orgId, b.userId, b.filerCode);
    const release = await prisma.cargoRelease.create({ data: { orgId: b.orgId, abiDocumentId: entry.id, entryNumber: 'X1' } });
    await add(b, 'abi_document', entry.id, 'abi_document.created');
    await add(b, 'cargo_release', release.id, 'release.native_add');
    for (let i = 0; i < 20; i += 1) await add(b, 'abi_document', entry.id, 'abi_document.updated');
    const [first, second] = [(await read(b, 'entry', entry.id)).body as Json, (await read(b, 'entry', entry.id, 2)).body as Json];
    expect([first.data.length, first.whole, first.pagination.total, first.pagination.totalPages]).toEqual([20, true, 22, 2]);
    expect(second.data.map((l: Json) => l.action)).toEqual(['release.native_add', 'abi_document.created']);

    const inbondFiling = await makeInbond(b.orgId, b.userId, { filerCode: b.filerCode });
    const event = await prisma.inbondEvent.create({ data: { filingId: inbondFiling.id, action: '1', payload: {}, occurredAt: new Date() } });
    await add(b, 'inbond_event', event.id, 'cbp.answered', { verdict: 'ACCEPTED' });
    expect(((await read(b, 'inbond', inbondFiling.id)).body as Json).data).toEqual([expect.objectContaining({ action: 'cbp.answered', facts: { verdict: 'ACCEPTED' } })]);
  });

  it('gives only what is meant to be read: names for clients and keys, no staff name, no whole number, one line per send', async () => {
    const b = await broker();
    const isf = await makeIsf(b.orgId, b.userId);
    const client = await prisma.client.create({ data: { orgId: b.orgId, name: 'ACME', createdById: b.userId } });
    const theirs = await prisma.client.create({ data: { orgId: (await broker()).orgId, name: 'SECRET CLIENT', createdById: b.userId } });
    const key = await prisma.apiKey.create({ data: { orgId: b.orgId, name: 'Warehouse', prefix: 'p', keyHash: isf.id, scopes: [], createdById: b.userId } });
    await add(b, 'filing', isf.id, 'filing.updated', { changes: [{ field: 'client_id', from: theirs.id, to: client.id }, { field: 'importer_name', to: 'A 12-3456789', secret: 1 }], more: 3 }, { via: 'API', apiKeyId: key.id });
    await add(b, 'filing', isf.id, 'filing.native_add', { transmissionId: 'T', approval: { id: 'x', how: 'EMERGENCY' }, sentDespite: ['A', 'B'] });
    await add(b, 'filing', isf.id, 'filing.submitted', { gateway: 'NATIVE', transmissionId: 'T' });
    await add(b, 'filing', isf.id, 'document.uploaded', { files: [{ id: '1', name: 'a.pdf' }] }, { via: 'STAFF' });
    const { data } = (await read(b, 'isf', isf.id)).body as Json;
    expect(data.map(({ id: _id, at: _at, ...l }: Json) => l)).toEqual([
      { action: 'document.uploaded', via: 'STAFF', by: null, apiKey: null, changes: [], more: 0, facts: { names: ['a.pdf'] } },
      { action: 'filing.native_add', via: 'APP', by: 'Ann Broker', apiKey: null, changes: [], more: 0, facts: { withWarnings: 2, sentAs: 'EMERGENCY' } },
      { action: 'filing.updated', via: 'API', by: 'Ann Broker', apiKey: 'Warehouse', more: 3, facts: {}, changes: [{ field: 'client_id', from: 'a client that is gone', to: 'ACME' }, { field: 'importer_name', to: expect.not.stringContaining('3456789') }] },
    ]);
  });

  it('an older send that left only one row is still there', async () => {
    const b = await broker();
    const isf = await makeIsf(b.orgId, b.userId);
    await add(b, 'filing', isf.id, 'filing.submitted', { gateway: 'NATIVE', transmissionId: 'OLD' }, { via: null });
    await add(b, 'filing', isf.id, 'filing.native_add', { transmissionId: 'NEW' });
    expect(((await read(b, 'isf', isf.id)).body as Json).data.map((l: Json) => l.action)).toEqual(['filing.native_add', 'filing.submitted']);
  });

  it('a send that was refused is not shown as sent, and one that was sent only once', async () => {
    const b = await broker();
    const inbond = await makeInbond(b.orgId, b.userId, { filerCode: b.filerCode });
    await add(b, 'inbond_filing', inbond.id, 'inbond.transmitted', { httpStatus: 202 });
    await add(b, 'inbond_filing', inbond.id, 'inbond.transmitted', { httpStatus: 409 });
    expect(((await read(b, 'inbond', inbond.id)).body as Json).data).toHaveLength(1);
    await add(b, 'inbond_filing', inbond.id, 'inbond.native_add', {});
    await add(b, 'inbond_filing', inbond.id, 'inbond.transmitted', { httpStatus: 202 });
    expect(((await read(b, 'inbond', inbond.id)).body as Json).data.map((l: Json) => l.action)).toEqual(['inbond.native_add', 'inbond.transmitted']);
    // Refused now: nothing is written at all.
    const before = (await rows(inbond.id)).length;
    expect((await b.call('POST', `/inbond/${inbond.id}/cancel`)).status).toBeGreaterThanOrEqual(400);
    expect(await rows(inbond.id)).toHaveLength(before);
  });

  it('an answer says which send it is about and what CBP wrote; an approval, what it is for', async () => {
    const b = await broker();
    const entry = await makeEntry(b.orgId, b.userId, b.filerCode);
    await add(b, 'abi_document', entry.id, 'approvals.approved', { approvalId: 'x', action: 'CANCEL', contentHash: 'h' });
    await add(b, 'abi_document', entry.id, 'cbp.answered', { application: 'SO', answerTo: { application: 'AE', action: 'A', more: 1 }, verdict: 'INFO', says: ['HOLD'] }, { via: 'SYSTEM', userId: null });
    expect(((await read(b, 'entry', entry.id)).body as Json).data.map((l: Json) => l.facts)).toEqual([
      { answer: 'SO', answerTo: { application: 'AE', action: 'A' }, verdict: 'INFO', says: ['HOLD'] }, { asked: 'CANCEL' },
    ]);
  });

  it('an unknown kind or a broken id is not found', async () => {
    const b = await broker();
    for (const path of ['/history/user/' + b.userId, '/history/filing/nonsense', '/history/filing/' + b.userId]) expect((await b.call('GET', path)).status).toBe(404);
  });
});
