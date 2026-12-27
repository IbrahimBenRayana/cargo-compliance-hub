/** What was ever sent to CBP cannot be deleted, not even when it is a draft again. A deleted document is hidden, not gone. */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { serve } from '../../__dbtests__/http.js';
import { makeAirBill, makeEntry, makeInbond, makeIsf, makeOrg } from '../../__dbtests__/fixtures.js';
import { prisma } from '../../config/database.js';
import { CAPABILITIES } from '../../config/plans.js';
import { CbpTransportUnavailableError } from '../../services/cbp/guardedTransport.js';
import { transmitAirHouse } from '../../services/cbp/nativeAirAms.js';
import { transmitEntryNative } from '../../services/cbp/nativeEntry.js';
import { transmitInbondAdd } from '../../services/cbp/nativeInbond.js';
import { transmitIsfNative } from '../../services/cbp/nativeIsf.js';
import { cbpAirTransport, cbpTransport } from '../../services/cbp/transport.js';
import * as entitlements from '../../services/entitlements.js';
import abiDocuments from '../abiDocuments.js';
import airManifest from '../airManifest.js';
import documents from '../documents.js';
import filings from '../filings.js';
import inbond from '../inbond.js';

let api: Awaited<ReturnType<typeof serve>>;
beforeAll(async () => {
  vi.spyOn(entitlements, 'getOrgEntitlements').mockResolvedValue({ hasActiveTier: true, capabilities: Object.values(CAPABILITIES) } as never);
  api = await serve({ '/isf': filings, '/entry': abiDocuments, '/inbond': inbond, '/air': airManifest, '/documents': documents });
});
afterAll(async () => { await api.stop(); await prisma.$disconnect(); });

async function broker() {
  const made = await makeOrg();
  await prisma.user.update({ where: { id: made.user.id }, data: { role: 'owner', isPlatformAdmin: true, emailVerified: true } });
  return { ...made, orgId: made.org.id, userId: made.user.id };
}
type Broker = Awaited<ReturnType<typeof broker>>;

const KINDS = {
  isf: {
    make: (b: Broker) => makeIsf(b.orgId, b.userId),
    send: (b: Broker, id: string) => transmitIsfNative({ filingId: id, orgId: b.orgId, userId: b.userId, action: 'ADD' } as never),
    find: (id: string) => prisma.filing.findUnique({ where: { id } }),
  },
  entry: {
    make: (b: Broker) => makeEntry(b.orgId, b.userId, b.filerCode),
    send: (b: Broker, id: string) => transmitEntryNative({ docId: id, orgId: b.orgId, userId: b.userId, action: 'ADD', acknowledgeWarnings: true }),
    find: (id: string) => prisma.abiDocument.findUnique({ where: { id } }),
  },
  inbond: {
    make: (b: Broker) => makeInbond(b.orgId, b.userId, { filerCode: b.filerCode }),
    send: (b: Broker, id: string) => transmitInbondAdd({ filingId: id, orgId: b.orgId, userId: b.userId, isPlatformAdmin: true }),
    find: (id: string) => prisma.inbondFiling.findUnique({ where: { id } }),
  },
  air: {
    make: (b: Broker) => makeAirBill(b.orgId, b.userId),
    send: (b: Broker, id: string) => transmitAirHouse({ waybillId: id, orgId: b.orgId, userId: b.userId, isPlatformAdmin: true }, 'FRI'),
    find: (id: string) => prisma.airHouseWaybill.findUnique({ where: { id } }),
  },
};
const kinds = Object.keys(KINDS) as Array<keyof typeof KINDS>;

describe('deleting', () => {
  it.each(kinds)('%s: a draft that was never sent goes, and that is on record', async (kind) => {
    const b = await broker();
    const { id } = await KINDS[kind].make(b);
    expect((await api.call(b.userId, 'DELETE', `/${kind}/${id}`)).status).toBeLessThan(300);
    expect(await KINDS[kind].find(id)).toBeNull();
    expect(await prisma.auditLog.findMany({ where: { entityId: id } })).toMatchObject([{ action: expect.stringMatching(/\.deleted$/), userId: b.userId }]);
  });

  it.each(kinds)('%s: a draft that came back after a failed send stays', async (kind) => {
    const b = await broker();
    const { id } = await KINDS[kind].make(b);
    vi.spyOn(kind === 'air' ? cbpAirTransport : cbpTransport, 'send').mockRejectedValueOnce(new CbpTransportUnavailableError('refused'));
    expect((await KINDS[kind].send(b, id)).httpStatus).toBeGreaterThanOrEqual(500);
    expect((await KINDS[kind].find(id))!.status.toLowerCase()).toMatch(/draft|ready/);
    const answer = await api.call(b.userId, 'DELETE', `/${kind}/${id}`);
    expect(answer).toMatchObject({ status: 409, body: { code: 'WAS_SENT' } });
    expect(await KINDS[kind].find(id)).not.toBeNull();
  });

  it.each(kinds)('%s: another organization cannot delete it, or learn that it exists', async (kind) => {
    const [b, other] = [await broker(), await broker()];
    const { id } = await KINDS[kind].make(b);
    expect((await api.call(other.userId, 'DELETE', `/${kind}/${id}`)).status).toBe(404);
    expect(await KINDS[kind].find(id)).not.toBeNull();
  });

  it('what is not a draft stays, whatever else we know of it', async () => {
    const b = await broker();
    const made = {
      isf: await makeIsf(b.orgId, b.userId, { status: 'accepted' }),
      entry: await makeEntry(b.orgId, b.userId, b.filerCode, { status: 'ACCEPTED' }),
      inbond: await makeInbond(b.orgId, b.userId, { status: 'AUTHORIZED' }),
      air: await makeAirBill(b.orgId, b.userId, { status: 'SENT' }),
    };
    for (const kind of kinds) {
      expect((await api.call(b.userId, 'DELETE', `/${kind}/${made[kind].id}`)).status).toBeGreaterThanOrEqual(400);
      expect(await KINDS[kind].find(made[kind].id)).not.toBeNull();
    }
  });

  it('an in-bond CBP cancelled, reopened as a draft, stays', async () => {
    const b = await broker();
    const { id } = await KINDS.inbond.make(b);
    await KINDS.inbond.send(b, id);
    await prisma.inbondFiling.update({ where: { id }, data: { status: 'CANCELLED', cbpState: 'DELETED', pendingAction: null } });
    expect((await api.call(b.userId, 'POST', `/inbond/${id}/reopen`)).status).toBe(200);
    expect(await api.call(b.userId, 'DELETE', `/inbond/${id}`)).toMatchObject({ status: 409, body: { code: 'WAS_SENT' } });
  });

  it('one that went out through CustomsCity stays', async () => {
    const b = await broker();
    const isf = await makeIsf(b.orgId, b.userId, { ccFilingId: 'cc1' });
    const entry = await makeEntry(b.orgId, b.userId, b.filerCode, { ccDocumentId: 'cc2' });
    expect((await api.call(b.userId, 'DELETE', `/isf/${isf.id}`)).status).toBe(409);
    expect((await api.call(b.userId, 'DELETE', `/entry/${entry.id}`)).status).toBe(409);
  });

  it('a send that starts at the same moment wins or loses, never both', async () => {
    for (let i = 0; i < 8; i++) {
      const b = await broker();
      const { id } = await KINDS.isf.make(b);
      const [sent, deleted] = await Promise.all([KINDS.isf.send(b, id), api.call(b.userId, 'DELETE', `/isf/${id}`)]);
      const gone = (await KINDS.isf.find(id)) === null;
      expect(gone).toBe(deleted.status === 200);
      expect(sent.httpStatus === 202).toBe(!gone);
    }
  });

  it('many at once: the sent ones stay, and the answer says how many', async () => {
    const [b, other] = [await broker(), await broker()];
    const [unsent, came, foreign] = [await KINDS.isf.make(b), await KINDS.isf.make(b), await KINDS.isf.make(other)];
    vi.spyOn(cbpTransport, 'send').mockRejectedValueOnce(new CbpTransportUnavailableError('refused'));
    await KINDS.isf.send(b, came.id);
    const answer = await api.call(b.userId, 'POST', '/isf/bulk-delete', { filingIds: [unsent.id, came.id, foreign.id, unsent.id, 'nonsense'] });
    expect(answer).toMatchObject({ status: 200, body: { deleted: 1, wereSent: 1 } });
    expect([await KINDS.isf.find(unsent.id), await KINDS.isf.find(came.id), await KINDS.isf.find(foreign.id)]).toMatchObject([null, { id: came.id }, { id: foreign.id }]);
  });
});

describe('a deleted document', () => {
  it('is hidden, and its file is kept', async () => {
    const b = await broker();
    const isf = await makeIsf(b.orgId, b.userId);
    const storagePath = `${randomUUID()}.txt`;
    const file = path.resolve(process.cwd(), 'uploads', storagePath);
    fs.writeFileSync(file, 'invoice');
    try {
      const doc = await prisma.filingDocument.create({ data: { filingId: isf.id, uploadedById: b.userId, fileName: 'invoice.txt', fileType: 'text/plain', fileSizeBytes: 7, storagePath, documentType: 'other' } });
      const url = `/documents/${isf.id}/${doc.id}`;
      expect((await api.call(b.userId, 'GET', `${url}/download`)).text).toBe('invoice');
      expect((await api.call(b.userId, 'DELETE', url)).status).toBe(200);
      expect((await api.call(b.userId, 'GET', `/documents/${isf.id}`)).body.data).toEqual([]);
      expect((await api.call(b.userId, 'GET', `${url}/download`)).status).toBe(404);
      expect((await api.call(b.userId, 'DELETE', url)).status).toBe(404);
      expect(fs.readFileSync(file, 'utf8')).toBe('invoice');
      expect(await prisma.filingDocument.findUnique({ where: { id: doc.id } })).toMatchObject({ deletedAt: expect.any(Date), deletedById: b.userId });
    } finally {
      fs.rmSync(file, { force: true });
    }
  });
});
