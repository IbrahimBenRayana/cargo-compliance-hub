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
import inbond from '../inbond.js';
import publicApi from '../publicApi.js';

vi.mock('../../middleware/rateLimiter.js', async (original) =>
  Object.fromEntries(Object.keys(await original<object>()).map((name) => [name, (_req: unknown, _res: unknown, next: () => void) => next()])));

let api: Awaited<ReturnType<typeof serve>>;
beforeAll(async () => {
  vi.spyOn(entitlements, 'getOrgEntitlements').mockResolvedValue({ hasActiveTier: true, canFile: true, entryPricingSet: true, capabilities: Object.values(CAPABILITIES) } as never);
  api = await serve({ '/isf': filings, '/entry': abiDocuments, '/inbond': inbond, '/air': airManifest });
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
