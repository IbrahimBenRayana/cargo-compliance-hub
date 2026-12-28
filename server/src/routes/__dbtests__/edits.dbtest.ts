/** An edit never overwrites what somebody else saved, and never lands on something that is on its way to CBP. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { serve } from '../../__dbtests__/http.js';
import { makeAirBill, makeEntry, makeInbond, makeIsf, makeOrg } from '../../__dbtests__/fixtures.js';
import { prisma } from '../../config/database.js';
import { CAPABILITIES } from '../../config/plans.js';
import { applyEntryVerdict } from '../../services/cbp/entryVerdicts.js';
import type { ResponseSummary } from '../../services/cbp/responses.js';
import { reapStuckAbiDocuments } from '../../services/backgroundJobs.js';
import { abiGateway } from '../../services/abi/gateway.js';
import * as entitlements from '../../services/entitlements.js';
import { updateFilingSchema } from '../../schemas/filing.js';
import abiDocuments from '../abiDocuments.js';
import airManifest from '../airManifest.js';
import filings from '../filings.js';
import inbond from '../inbond.js';

// The tests send more in a minute than a person may.
vi.mock('../../middleware/rateLimiter.js', async (original) =>
  Object.fromEntries(Object.keys(await original<object>()).map((name) => [name, (_req: unknown, _res: unknown, next: () => void) => next()])));

let api: Awaited<ReturnType<typeof serve>>;
beforeAll(async () => {
  vi.spyOn(entitlements, 'getOrgEntitlements').mockResolvedValue({ hasActiveTier: true, canFile: true, entryPricingSet: true, capabilities: Object.values(CAPABILITIES) } as never);
  api = await serve({ '/isf': filings, '/entry': abiDocuments, '/inbond': inbond, '/air': airManifest });
});
afterAll(async () => { await api.stop(); await prisma.$disconnect(); });

async function broker() {
  const made = await makeOrg();
  await prisma.user.update({ where: { id: made.user.id }, data: { role: 'owner', isPlatformAdmin: true, emailVerified: true } });
  return { ...made, orgId: made.org.id, userId: made.user.id };
}
type Broker = Awaited<ReturnType<typeof broker>>;
type Payload = Record<string, any>;

/** `edit` is what a screen saves; `value` reads it back from the record. */
const KINDS = {
  isf: {
    make: async (b: Broker) => makeIsf(b.orgId, b.userId),
    edit: (name: string) => ({ seller: { name, address1: '1 TEST RD', city: 'TESTVILLE', country: 'CN' } }),
    find: (id: string) => prisma.filing.findUniqueOrThrow({ where: { id } }),
    value: (r: Payload) => r.seller.name,
    send: '/submit',
  },
  entry: {
    make: async (b: Broker) => {
      const entry = await makeEntry(b.orgId, b.userId, b.filerCode);
      const payload = entry.payload as Payload;
      return prisma.abiDocument.update({ where: { id: entry.id }, data: { payload: { ...payload, ior: { ...payload.ior, usIorAttested: true } } } });
    },
    // The vessel is on the message to CBP. Not the importer: a change there takes back its confirmation.
    edit: (name: string, r: Payload) => ({ payload: { manifest: [{ ...r.payload.manifest[0], carrier: { code: 'MAEU', vesselName: name } }] } }),
    find: (id: string) => prisma.abiDocument.findUniqueOrThrow({ where: { id } }),
    value: (r: Payload) => r.payload.manifest[0].carrier.vesselName,
    send: '/send',
  },
  inbond: {
    make: async (b: Broker) => makeInbond(b.orgId, b.userId, { filerCode: b.filerCode }),
    edit: (name: string, r: Payload) => ({ payload: { ...r.payload, bills: [{ issuerCode: 'ABCD', billNumber: name }] } }),
    find: (id: string) => prisma.inbondFiling.findUniqueOrThrow({ where: { id } }),
    value: (r: Payload) => r.payload.bills[0].billNumber,
    send: '/transmit',
  },
  air: {
    make: async (b: Broker) => makeAirBill(b.orgId, b.userId),
    edit: (name: string, r: Payload) => ({ payload: { ...r.payload, description: name } }),
    find: (id: string) => prisma.airHouseWaybill.findUniqueOrThrow({ where: { id } }),
    value: (r: Payload) => r.payload.description,
    send: '/send',
  },
};
const kinds = Object.keys(KINDS) as Array<keyof typeof KINDS>;
const wireOf = async (id: string) => (await prisma.cbpTransmission.findFirstOrThrow({ where: { entityId: id }, orderBy: { createdAt: 'desc' } })).wireText;

describe('two people editing', () => {
  it.each(kinds)('%s: the second one is told, and overwrites nothing', async (kind) => {
    const { make, edit, find, value } = KINDS[kind];
    const b = await broker();
    const opened: Payload = await make(b);
    const { version } = await find(opened.id);
    const save = (name: string) => api.call(b.userId, 'PATCH', `/${kind}/${opened.id}`, { ...edit(name, opened), version });

    expect((await save('FIRST')).status).toBe(200);
    expect(await save('SECOND')).toMatchObject({ status: 409, body: { code: 'STALE_VERSION' } });
    expect(value(await find(opened.id))).toBe('FIRST');
  });

  it.each(kinds)('%s: one person can save again and again', async (kind) => {
    const { make, edit, find, value } = KINDS[kind];
    const b = await broker();
    const opened: Payload = await make(b);
    let { version } = await find(opened.id);
    for (const name of ['ONE', 'TWO', 'THREE']) {
      const saved = await api.call(b.userId, 'PATCH', `/${kind}/${opened.id}`, { ...edit(name, opened), version });
      expect(saved.status).toBe(200);
      const record = saved.body.data ?? saved.body.filing ?? saved.body;
      expect(record.version).toBe(version + 1);
      version = record.version;
    }
    expect(value(await find(opened.id))).toBe('THREE');
  });

  it.each(kinds)('%s: a tab whose answer got lost can go on, until somebody else saves', async (kind) => {
    const { make, edit, find, value } = KINDS[kind];
    const b = await broker();
    const opened: Payload = await make(b);
    const { version } = await find(opened.id);
    const [mine, theirs] = [randomUUID(), randomUUID()];
    const save = (name: string, editor: string, from: number) => api.call(b.userId, 'PATCH', `/${kind}/${opened.id}`, { ...edit(name, opened), version: from, editor });
    expect((await save('LOST', mine, version)).status).toBe(200);
    expect((await save('RETRIED', mine, version)).status).toBe(200); // it never heard of version + 1
    expect((await save('THEIRS', theirs, version + 2)).status).toBe(200);
    expect(await save('MINE AGAIN', mine, version)).toMatchObject({ status: 409, body: { code: 'STALE_VERSION' } });
    expect(value(await find(opened.id))).toBe('THEIRS');
  });

  it.each(kinds)('%s: a screen that does not say its version still saves', async (kind) => {
    const { make, edit, find, value } = KINDS[kind];
    const b = await broker();
    const opened: Payload = await make(b);
    expect((await api.call(b.userId, 'PATCH', `/${kind}/${opened.id}`, edit('PLAIN', opened))).status).toBe(200);
    expect(value(await find(opened.id))).toBe('PLAIN');
  });

  it('two different parts of an entry saved at once both stay', async () => {
    const b = await broker();
    const entry: Payload = await KINDS.entry.make(b);
    for (let i = 0; i < 10; i++) {
      const [x, y] = await Promise.all([
        api.call(b.userId, 'PATCH', `/entry/${entry.id}`, { payload: { ior: { ...entry.payload.ior, name: `IOR ${i}` } } }),
        api.call(b.userId, 'PATCH', `/entry/${entry.id}`, { payload: { bond: { ...entry.payload.bond, suretyCode: String(100 + i) } } }),
      ]);
      expect([x.status, y.status]).toEqual([200, 200]);
      expect((await KINDS.entry.find(entry.id)).payload).toMatchObject({ ior: { name: `IOR ${i}` }, bond: { suretyCode: String(100 + i) } });
    }
  });
});

it('an in-bond changed while it is being built is not marked ready with the old data', async () => {
  const b = await broker();
  const opened: Payload = await KINDS.inbond.make(b);
  const read = prisma.inbondFiling.findFirst;
  vi.spyOn(prisma.inbondFiling, 'findFirst').mockImplementationOnce((async (args: never) => {
    const before = await read(args);
    await prisma.inbondFiling.update({ where: { id: opened.id }, data: { status: 'DRAFT', wireText: null, payload: KINDS.inbond.edit('CHANGED1', opened).payload } });
    return before;
  }) as never);
  await prisma.inbondFiling.update({ where: { id: opened.id }, data: { status: 'DRAFT' } });
  expect(await api.call(b.userId, 'POST', `/inbond/${opened.id}/build`)).toMatchObject({ status: 409, body: { code: 'STALE_VERSION' } });
  expect(await KINDS.inbond.find(opened.id)).toMatchObject({ status: 'DRAFT', wireText: null });
});

describe('an edit while it is being sent', () => {
  it.each(kinds)('%s: what is saved is what CBP got, or the edit is refused', async (kind) => {
    const { make, edit, find, value, send } = KINDS[kind];
    const b = await broker();
    let together = 0;
    for (let i = 0; i < 12; i++) {
      const opened: Payload = await make(b);
      const name = `EDIT${String(i).padStart(4, '0')}`;
      const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
      const [sent, saved] = await Promise.all([
        api.call(b.userId, 'POST', `/${kind}/${opened.id}${send}`, { action: 'FRI' }),
        wait(i * 3).then(() => api.call(b.userId, 'PATCH', `/${kind}/${opened.id}`, edit(name, opened))),
      ]);
      if (sent.status >= 300) { // the edit came first, and the send says so
        expect(sent).toMatchObject({ status: 409 });
        expect(await prisma.cbpTransmission.count({ where: { entityId: opened.id } })).toBe(0);
        continue;
      }
      together++;
      const [out, now] = [(await wireOf(opened.id)).includes(name), value(await find(opened.id)) === name];
      // An air bill can be changed again as soon as it is sent, to correct it with a new message.
      if (kind === 'air') expect(out && !now).toBe(false);
      else expect(out).toBe(now);
      if (saved.status === 200) expect(value(await find(opened.id))).toBe(name);
    }
    expect(together).toBeGreaterThan(0);
  });

  it('an ISF amendment that started from an older version is not sent', async () => {
    const b = await broker();
    const isf = await makeIsf(b.orgId, b.userId, { status: 'accepted', cbpState: 'ON_FILE', cbpTransactionId: 'S7P-26122700001', isfFilerCode: 'S7P' });
    await prisma.filing.update({ where: { id: isf.id }, data: { vesselName: 'BY SOMEBODY ELSE' } });
    const amend = (version: number) => api.call(b.userId, 'POST', `/isf/${isf.id}/amend`, { vesselName: 'MINE', version });
    expect(await amend(isf.version)).toMatchObject({ status: 409, body: { code: 'STALE_VERSION' } });
    expect((await amend(isf.version + 1)).status).toBe(202);
  });

  it('CustomsCity: an ISF cannot be edited, or sent again, while it is on its way, and is free after', async () => {
    const b = await broker();
    await prisma.orgCbpConfig.update({ where: { orgId: b.orgId }, data: { gateway: 'CC' } });
    const { id } = await KINDS.isf.make(b);
    const during: number[] = [];
    vi.spyOn(abiGateway, 'createDocument').mockImplementationOnce(async () => {
      during.push((await api.call(b.userId, 'PATCH', `/isf/${id}`, KINDS.isf.edit('LATE'))).status, (await api.call(b.userId, 'POST', `/isf/${id}/submit`)).status);
      throw new Error('timed out');
    });
    expect((await api.call(b.userId, 'POST', `/isf/${id}/submit`)).status).toBe(502);
    expect(during).toEqual([409, 409]);
    expect((await api.call(b.userId, 'PATCH', `/isf/${id}`, KINDS.isf.edit('AFTER'))).status).toBe(200);
  });

  it('CustomsCity: an ISF the server left behind mid-send is freed; one that waits for CBP is not', async () => {
    const b = await broker();
    // Also one that was sent natively before, and one whose answer was already saved.
    const left = [await makeIsf(b.orgId, b.userId, { pendingAction: 'CC', status: 'rejected', lastTransmissionId: randomUUID() }), await makeIsf(b.orgId, b.userId, { pendingAction: 'CC', status: 'submitted' })];
    const waiting = await makeIsf(b.orgId, b.userId, { pendingAction: 'ADD', status: 'submitted' });
    const justNow = await makeIsf(b.orgId, b.userId, { pendingAction: 'CC' });
    await prisma.$executeRaw`UPDATE filings SET updated_at = now() - interval '1 hour' WHERE org_id = ${b.orgId}::uuid AND id <> ${justNow.id}::uuid`;
    await reapStuckAbiDocuments();
    const pending = async ({ id }: { id: string }) => (await prisma.filing.findUniqueOrThrow({ where: { id } })).pendingAction;
    expect(await Promise.all([...left, waiting, justNow].map(pending))).toEqual([null, null, 'ADD', 'CC']);
  });

  it('NATIVE: an ISF changed while its data is being checked does not go out', async () => {
    const b = await broker();
    const isf: Payload = await KINDS.isf.make(b);
    const ent = await entitlements.getOrgEntitlements(b.orgId);
    let asked = 0;
    vi.mocked(entitlements.getOrgEntitlements).mockImplementation(async () => {
      asked += 1;
      expect((await api.call(b.userId, 'PATCH', `/isf/${isf.id}`, KINDS.isf.edit(`LATE ${asked}`))).status).toBe(200);
      return ent;
    });
    try {
      expect(await api.call(b.userId, 'POST', `/isf/${isf.id}/submit`)).toMatchObject({ status: 409, body: { code: 'CHANGED_WHILE_SENDING' } });
    } finally {
      vi.mocked(entitlements.getOrgEntitlements).mockReset().mockResolvedValue(ent);
    }
    expect(asked).toBeGreaterThan(0);
    expect(await prisma.cbpTransmission.count({ where: { entityId: isf.id } })).toBe(0);
  });

  it.each(['NATIVE', 'CC'])('%s: an entry changed while its data is being checked does not go out', async (gateway) => {
    const b = await broker();
    await prisma.orgCbpConfig.update({ where: { orgId: b.orgId }, data: { gateway } });
    const entry: Payload = await KINDS.entry.make(b);
    const create = vi.spyOn(abiGateway, 'createABIDocument').mockRejectedValue(new Error('not in tests'));
    const ent = await entitlements.getOrgEntitlements(b.orgId);
    // The first question is the route's, before the entry is read.
    vi.mocked(entitlements.getOrgEntitlements).mockResolvedValueOnce(ent).mockImplementationOnce(async () => {
      expect((await api.call(b.userId, 'PATCH', `/entry/${entry.id}`, KINDS.entry.edit('LATE', entry))).status).toBe(200);
      return ent;
    });
    expect(await api.call(b.userId, 'POST', `/entry/${entry.id}/send`)).toMatchObject({ status: 409, body: { code: 'CHANGED_WHILE_SENDING' } });
    expect(create).not.toHaveBeenCalled();
    expect(await prisma.cbpTransmission.count({ where: { entityId: entry.id } })).toBe(0);
  });

  it('an ISF changed between building and claiming does not go out', async () => {
    const b = await broker();
    const isf = await KINDS.isf.make(b);
    // The edit lands inside the send, right before it takes the ISF.
    const real = prisma.$transaction.bind(prisma);
    const spy = vi.spyOn(prisma, '$transaction').mockImplementationOnce((async (work: never) => {
      await prisma.filing.update({ where: { id: isf.id }, data: { vesselName: 'OTHER' } });
      return real(work);
    }) as never);
    const answer = await api.call(b.userId, 'POST', `/isf/${isf.id}/submit`);
    spy.mockRestore();
    expect(answer).toMatchObject({ status: 409, body: { code: 'CHANGED_WHILE_SENDING' } });
    expect(await prisma.cbpTransmission.count({ where: { entityId: isf.id } })).toBe(0);
  });
});

describe('the version', () => {
  it('goes up with every field a person can change on an ISF', async () => {
    const b = await broker();
    const isf = await KINDS.isf.make(b);
    const client = await prisma.client.create({ data: { orgId: b.orgId, name: 'Acme Imports' } });
    const fields = Object.keys((updateFilingSchema as unknown as { _def: { schema: { shape: object } } })._def.schema.shape);
    const columns = await prisma.$queryRaw<Array<{ name: string; type: string }>>`SELECT column_name AS name, data_type AS type FROM information_schema.columns WHERE table_name = 'filings' AND table_schema = current_schema()`;
    const missed: string[] = [];
    for (const field of fields) {
      const column = columns.find((c) => c.name === field.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`));
      expect(column, field).toBeDefined();
      const value = column!.type === 'jsonb' ? `'{"a":1}'` : column!.type.startsWith('timestamp') ? `'2001-01-01'` : field === 'isfFilerMode' ? `'CLIENT'` : field === 'clientId' ? `'${client.id}'` : `'X'`;
      const before = (await KINDS.isf.find(isf.id)).version;
      await prisma.$executeRawUnsafe(`UPDATE filings SET ${column!.name} = ${value} WHERE id = '${isf.id}'`);
      if ((await KINDS.isf.find(isf.id)).version !== before + 1) missed.push(field);
    }
    expect(missed).toEqual([]);
  });

  it.each(kinds)('%s: stays when only its status moves, and cannot be set by hand', async (kind) => {
    const b = await broker();
    const { id } = await KINDS[kind].make(b);
    const { version } = await KINDS[kind].find(id);
    const table = { isf: 'filings', entry: 'abi_documents', inbond: 'inbond_filings', air: 'air_house_waybills' }[kind];
    await prisma.$executeRawUnsafe(`UPDATE ${table} SET status = 'X', last_transmission_id = gen_random_uuid(), version = 99, updated_at = now() WHERE id = '${id}'`);
    expect((await KINDS[kind].find(id)).version).toBe(version);
  });
});

describe('the entry CBP accepted', () => {
  it('is the one that was sent, whatever the entry says by then', async () => {
    const b = await broker();
    const entry: Payload = await KINDS.entry.make(b);
    expect(await api.call(b.userId, 'POST', `/entry/${entry.id}/send`)).toMatchObject({ status: 200 });
    const sent = await prisma.cbpTransmission.findFirstOrThrow({ where: { entityId: entry.id } });
    // As the version of the app before this one could: written straight onto the entry.
    await prisma.abiDocument.update({ where: { id: entry.id }, data: { payload: { ...entry.payload, ior: { ...entry.payload.ior, name: 'NEVER SENT' } }, releaseRequested: false } });

    await applyEntryVerdict({ docId: entry.id, transmissionId: sent.id, summary: { application: 'AX', verdict: 'ACCEPTED', conditions: [], keys: {}, notices: [] } as unknown as ResponseSummary });

    const { acceptedVersion } = await KINDS.entry.find(entry.id);
    expect(acceptedVersion).toMatchObject({ transmissionId: sent.id, payload: { ior: { name: entry.payload.ior.name } } });
    await expect(prisma.cbpTransmission.update({ where: { id: sent.id }, data: { payloadSnapshot: {} } })).rejects.toThrow(/write-once/);
  });
});
