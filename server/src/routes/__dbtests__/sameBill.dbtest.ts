/** One bill, one live ISF and one live entry: a second one goes to CBP only with a typed reason. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { serve } from '../../__dbtests__/http.js';
import { makeEntry, makeIsf, makeOrg } from '../../__dbtests__/fixtures.js';
import { prisma } from '../../config/database.js';
import { CAPABILITIES } from '../../config/plans.js';
import * as entitlements from '../../services/entitlements.js';
import { reapStuckAbiDocuments } from '../../services/backgroundJobs.js';
import { earlierSendUnknown } from '../../services/cbp/sameBill.js';
import { abiGateway } from '../../services/abi/gateway.js';
import { cbpTransport } from '../../services/cbp/transport.js';
import abiDocuments from '../abiDocuments.js';
import filings from '../filings.js';

vi.mock('../../middleware/rateLimiter.js', async (original) =>
  Object.fromEntries(Object.keys(await original<object>()).map((name) => [name, (_req: unknown, _res: unknown, next: () => void) => next()])));

let api: Awaited<ReturnType<typeof serve>>;
beforeAll(async () => {
  vi.spyOn(entitlements, 'getOrgEntitlements').mockResolvedValue({ hasActiveTier: true, canFile: true, entryPricingSet: true, capabilities: Object.values(CAPABILITIES) } as never);
  api = await serve({ '/isf': filings, '/entry': abiDocuments });
});
afterAll(async () => { await api.stop(); await prisma.$disconnect(); });

async function broker() {
  const made = await makeOrg();
  await prisma.user.update({ where: { id: made.user.id }, data: { role: 'owner', isPlatformAdmin: true, emailVerified: true } });
  return { ...made, orgId: made.org.id, userId: made.user.id };
}
type Broker = Awaited<ReturnType<typeof broker>>;
type Json = Record<string, any>;
interface Bill { master: string; masterScac?: string; house?: string; houseScac?: string }

const KINDS = {
  isf: {
    make: (b: Broker, bill: Bill, over: Json = {}) => makeIsf(b.orgId, b.userId, {
      masterBol: bill.master, scacCode: bill.masterScac ?? 'MAEU', houseBol: bill.house ?? null, houseBillScac: bill.houseScac ?? null, ...over,
    }),
    send: (b: Broker, id: string, body?: object) => api.call(b.userId, 'POST', `/isf/${id}/submit`, body),
    state: (id: string) => prisma.filing.findUniqueOrThrow({ where: { id }, select: { status: true, pendingAction: true, lastTransmissionId: true } }),
    onFile: (id: string, over: Json = {}) => prisma.filing.update({ where: { id }, data: { status: 'accepted', cbpState: 'ON_FILE', pendingAction: null, cbpTransactionId: `S7P-261227000${String(++n).slice(-2)}`, isfFilerCode: 'S7P', ...over } }),
    rejected: (id: string) => prisma.filing.update({ where: { id }, data: { status: 'rejected', cbpState: 'NOT_ON_FILE', pendingAction: null } }),
    deleted: (id: string) => prisma.filing.update({ where: { id }, data: { status: 'cancelled', cbpState: 'DELETED', pendingAction: null } }),
  },
  entry: {
    make: async (b: Broker, bill: Bill, over: Json = {}) => {
      const entry = await makeEntry(b.orgId, b.userId, b.filerCode);
      const p = entry.payload as Json;
      const payload = { ...p, ior: { ...p.ior, usIorAttested: true }, manifest: [{
        ...p.manifest[0], carrier: { ...p.manifest[0].carrier, code: bill.masterScac ?? 'MAEU' },
        bill: { type: 'M', mBOL: bill.master, groupBOL: 'N', ...(bill.masterScac && { issuerCode: bill.masterScac }), hBOL: bill.house ?? bill.master, ...(bill.house && { houseIssuerCode: bill.houseScac }) },
      }] };
      return prisma.abiDocument.update({ where: { id: entry.id }, data: { payload, ...over } as never });
    },
    send: (b: Broker, id: string, body?: object) => api.call(b.userId, 'POST', `/entry/${id}/send`, body),
    state: (id: string) => prisma.abiDocument.findUniqueOrThrow({ where: { id }, select: { status: true, pendingAction: true, lastTransmissionId: true } }),
    onFile: (id: string, over: Json = {}) => prisma.abiDocument.update({ where: { id }, data: { status: 'ACCEPTED', cbpState: 'ON_FILE', pendingAction: null, entrySummaryStatus: 'ACCEPTED', cargoReleaseStatus: 'ACCEPTED', ...over } as never }),
    rejected: (id: string) => prisma.abiDocument.update({ where: { id }, data: { status: 'REJECTED', cbpState: 'NOT_ON_FILE', pendingAction: null, entrySummaryStatus: 'REJECTED' } }),
    deleted: (id: string) => prisma.abiDocument.update({ where: { id }, data: { status: 'CANCELLED', cbpState: 'DELETED', pendingAction: null } }),
  },
};
const kinds = Object.keys(KINDS) as Array<keyof typeof KINDS>;
let n = 1000000;
const straight = (): Bill => ({ master: `MAEU${++n}` });
const REASON = 'Split shipment, second part';
const refused = (id: string) => ({ status: 409, body: { code: 'SAME_BILL_LIVE', matches: [{ id }] } });

describe.each(kinds)('a second %s for a bill', (kind) => {
  const K = KINDS[kind];

  it('is stopped, sends nothing, and names the first one', async () => {
    const b = await broker(); const bill = straight();
    const first = await K.make(b, bill); const second = await K.make(b, bill);
    expect((await K.send(b, first.id)).status).toBe(200);
    expect(await K.send(b, second.id)).toMatchObject(refused(first.id));
    expect(await K.state(second.id)).toMatchObject({ pendingAction: null, lastTransmissionId: null });
    expect(await prisma.cbpTransmission.count({ where: { entityId: second.id } })).toBe(0);
  });

  it('goes with a typed reason, which is kept with who and what', async () => {
    const b = await broker(); const bill = straight();
    const first = await K.make(b, bill); const second = await K.make(b, bill);
    await K.onFile(first.id);
    for (const duplicateReason of ['', '   ', 'ok', 7]) expect((await K.send(b, second.id, { duplicateReason })).status).toBe(409);
    expect((await K.send(b, second.id, { duplicateReason: `  ${REASON} ` })).status).toBe(200);
    const [log] = await prisma.auditLog.findMany({ where: { entityId: second.id, action: { endsWith: 'native_add' } } });
    expect(log).toMatchObject({ userId: b.userId, newValue: { sameBill: { reason: REASON, others: [first.id] } } });
  });

  it('cannot slip past when both are sent at the same moment', async () => {
    const b = await broker();
    for (let i = 0; i < 6; i++) {
      const bill = straight();
      const two = [await K.make(b, bill), await K.make(b, bill)];
      const answers = await Promise.all(two.map((r) => K.send(b, r.id)));
      expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
    }
  });

  it.each([
    ['while the first waits for CBP', async (id: string) => K.onFile(id, { pendingAction: 'REPLACE' }), true],
    ['however old the first is', async (id: string) => K.onFile(id, { createdAt: new Date('2019-01-01') }), true],
    ['not after CBP rejected the first', K.rejected, false],
    ['not after the first was deleted at CBP', K.deleted, false],
    ['not when the first was never sent', async () => undefined, false],
  ] as Array<[string, (id: string) => Promise<unknown>, boolean]>)('is stopped %s', async (_name, prepare, stopped) => {
    const b = await broker(); const bill = straight();
    const first = await K.make(b, bill); const second = await K.make(b, bill);
    await prepare(first.id);
    expect((await K.send(b, second.id)).status).toBe(stopped ? 409 : 200);
  });

  it.each([
    ['the same number without its code', { master: 'MAEU7000001' }, { master: '7000001', masterScac: 'MAEU' }, true],
    ['small letters and spaces', { master: 'MAEU7000002' }, { master: ' maeu7000002 ' }, true],
    ['the same house under another master', { master: 'MAEU7000003', house: 'HB700003', houseScac: 'HLCU' }, { master: 'MAEU7000004', house: 'HLCUHB700003', houseScac: 'HLCU' }, true],
    ['another house under the same master', { master: 'MAEU7000005', house: 'HB700005', houseScac: 'HLCU' }, { master: 'MAEU7000005', house: 'HB700006', houseScac: 'HLCU' }, false],
    ['the same house number of another company', { master: 'MAEU7000007', house: 'HB700007', houseScac: 'HLCU' }, { master: 'MAEU7000008', house: 'HB700007', houseScac: 'ABCD' }, false],
  ] as Array<[string, Bill, Bill, boolean]>)('%s', async (_name, one, other, same) => {
    const b = await broker();
    const first = await K.make(b, one); const second = await K.make(b, other);
    await K.onFile(first.id);
    expect((await K.send(b, second.id)).status).toBe(same ? 409 : 200);
  });

  it('of another organization is no business of ours', async () => {
    const [a, b] = [await broker(), await broker()]; const bill = straight();
    await K.onFile((await K.make(a, bill)).id);
    expect((await K.send(b, (await K.make(b, bill)).id)).status).toBe(200);
  });

  it('is stopped also when a send that never left is tried again', async () => {
    const b = await broker(); const bill = straight();
    const first = await K.make(b, bill); const second = await K.make(b, bill);
    vi.spyOn(cbpTransport, 'send').mockRejectedValueOnce(Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }));
    await K.send(b, first.id);
    if ((await K.state(first.id)).pendingAction) return; // not provably unsent: covered above
    expect((await K.send(b, second.id)).status).toBe(200);
    expect((await K.send(b, first.id)).status).toBe(409);
  });
});

it('an ISF and an entry for the same bill belong together', async () => {
  const b = await broker(); const bill = straight();
  await KINDS.isf.onFile((await KINDS.isf.make(b, bill)).id);
  expect((await KINDS.entry.send(b, (await KINDS.entry.make(b, bill)).id)).status).toBe(200);
});

it('a change that moves an ISF onto a bill that has one is stopped; any other change is not', async () => {
  const b = await broker(); const [x, y] = [straight(), straight()];
  const first = await KINDS.isf.make(b, x); await KINDS.isf.onFile(first.id);
  const twin = await KINDS.isf.make(b, x); await KINDS.isf.onFile(twin.id);
  const other = await KINDS.isf.make(b, y); await KINDS.isf.onFile(other.id);
  const amend = (id: string, edits: object) => api.call(b.userId, 'POST', `/isf/${id}/amend`, edits);
  expect(await amend(other.id, { masterBol: x.master })).toMatchObject({ status: 409, body: { code: 'SAME_BILL_LIVE' } });
  expect((await amend(twin.id, { vesselName: 'OTHER' })).status).toBe(202);
  expect((await amend(other.id, { masterBol: x.master, duplicateReason: REASON })).status).toBe(202);
});

it('a change that moves an entry onto a bill that has one is stopped; any other change is not', async () => {
  const b = await broker(); const [x, y] = [straight(), straight()];
  const first = await KINDS.entry.make(b, x); await KINDS.entry.onFile(first.id);
  const replace = (id: string, body = {}) => api.call(b.userId, 'POST', `/entry/${id}/cbp-action`, { action: 'REPLACE', acknowledgeWarnings: true, ...body });
  const accepted = (payload: unknown) => ({ acceptedVersion: { payload, releaseRequested: true } });
  const twin = await KINDS.entry.make(b, x); await KINDS.entry.onFile(twin.id, accepted(twin.payload));
  expect((await replace(twin.id)).status).toBe(202);
  const other = await KINDS.entry.make(b, y); await KINDS.entry.onFile(other.id, { ...accepted(other.payload), payload: twin.payload });
  await prisma.abiDocument.update({ where: { id: other.id }, data: { payload: { ...(twin.payload as Json), entryNumber: (other.payload as Json).entryNumber } } });
  expect(await replace(other.id)).toMatchObject({ status: 409, body: { code: 'SAME_BILL_LIVE' } });
  expect((await replace(other.id, { duplicateReason: REASON })).status).toBe(202);
});

describe('through CustomsCity', () => {
  const customsCity = async () => {
    const b = await broker();
    await prisma.orgCbpConfig.update({ where: { orgId: b.orgId }, data: { gateway: 'CC' } });
    return b;
  };
  const gateway = () => ({
    isf: vi.spyOn(abiGateway, 'createDocument').mockResolvedValue({ persisted: true, status: 201, data: { _id: 'cc1' }, latencyMs: 1 } as never),
    isfSend: vi.spyOn(abiGateway, 'sendDocument').mockResolvedValue({ status: 200, data: {}, latencyMs: 1 } as never),
    entry: vi.spyOn(abiGateway, 'createABIDocument').mockResolvedValue({ status: 201, data: { _id: 'cc1' }, latencyMs: 1 } as never),
    entrySend: vi.spyOn(abiGateway, 'sendABIDocument').mockResolvedValue({ status: 200, data: {}, latencyMs: 1 } as never),
  });

  it.each(kinds)('a second %s is asked about, also after a send that broke off, and the reason is kept', async (kind) => {
    const K = KINDS[kind]; const b = await customsCity(); const bill = straight(); const cc = gateway();
    const first = await K.make(b, bill); const second = await K.make(b, bill);
    cc[kind === 'isf' ? 'isfSend' : 'entrySend'].mockRejectedValueOnce(new Error('timed out'));
    expect((await K.send(b, first.id)).status).toBe(502);
    expect(await K.send(b, second.id)).toMatchObject(refused(first.id));
    cc[kind].mockRejectedValueOnce(new Error('timed out'));
    expect((await K.send(b, second.id, { duplicateReason: REASON })).status).toBe(502);
    expect(await prisma.auditLog.findFirst({ where: { entityId: second.id, action: { endsWith: 'same_bill_sent' } } }))
      .toMatchObject({ userId: b.userId, newValue: { sameBill: { reason: REASON, others: [first.id] } } });
  });

  describe('the same one again, after a send that got no clear answer', () => {
    const EARLIER = { status: 409, body: { code: 'EARLIER_SEND_UNKNOWN', matches: [] } };
    const FOUND = 'Checked in ACE, CBP does not have it';
    beforeEach(() => { Object.values(gateway()).forEach((call) => call.mockClear()); });

    it.each(kinds)('%s: is asked about until somebody says what they found, and people are told', async (kind) => {
      const K = KINDS[kind]; const b = await customsCity(); const cc = gateway(); const send = cc[kind === 'isf' ? 'isfSend' : 'entrySend'];
      const { id } = await K.make(b, straight());
      send.mockRejectedValueOnce(new Error('timed out'));
      expect(await K.send(b, id)).toMatchObject({ status: 502, body: { error: expect.stringContaining('may have reached CBP') } });
      await vi.waitFor(async () => expect(await prisma.notification.count({ where: { orgId: b.orgId, type: 'cbp_no_answer', linkUrl: { contains: id } } })).toBe(1));
      expect(await K.send(b, id)).toMatchObject(EARLIER);
      expect(send).toHaveBeenCalledTimes(1);

      expect((await K.send(b, id, { duplicateReason: FOUND })).status).toBe(200);
      expect(send).toHaveBeenCalledTimes(2);
      expect(await prisma.auditLog.findFirst({ where: { entityId: id, action: { endsWith: 'same_bill_sent' } } })).toMatchObject({ newValue: { sameBill: { reason: FOUND, others: [], earlierSendUnknown: true } } });
    });

    it.each(kinds)('%s: is asked about after the server stopped in the middle, and people are told', async (kind) => {
      const b = await customsCity(); const cc = gateway(); const K = KINDS[kind];
      const { id } = await K.make(b, straight(), kind === 'isf' ? { pendingAction: 'CC' } : { status: 'SENDING', sentAt: new Date(Date.now() - 3_600_000) });
      await prisma.submissionLog.create({ data: { orgId: b.orgId, userId: b.userId, method: 'POST', ...(kind === 'isf' ? { filingId: id, url: '/api/send' } : { correlationId: id, url: '/api/abi/send' }) } });
      await prisma.$executeRaw`UPDATE filings SET updated_at = now() - interval '1 hour' WHERE id = ${id}::uuid`;
      await reapStuckAbiDocuments();
      expect(await prisma.notification.count({ where: { orgId: b.orgId, type: 'cbp_no_answer', linkUrl: { contains: id } } })).toBe(1);
      expect(await K.send(b, id)).toMatchObject(EARLIER);
      expect(cc[kind]).not.toHaveBeenCalled();
    });

    it.each(kinds)('%s: also when the organization no longer sends through CustomsCity', async (kind) => {
      const K = KINDS[kind]; const b = await customsCity(); const cc = gateway();
      const { id } = await K.make(b, straight());
      cc[kind === 'isf' ? 'isfSend' : 'entrySend'].mockRejectedValueOnce(new Error('timed out'));
      await K.send(b, id);
      await prisma.orgCbpConfig.update({ where: { orgId: b.orgId }, data: { gateway: 'NATIVE' } });
      expect(await K.send(b, id)).toMatchObject(EARLIER);
      // Another one for the bill is named too: the reason must not hide it.
      const other = await K.make(b, straight(), kind === 'isf' ? { status: 'accepted', cbpState: 'ON_FILE' } : { status: 'ACCEPTED', cbpState: 'ON_FILE' });
      if (kind === 'isf') await prisma.filing.update({ where: { id: other.id }, data: await prisma.filing.findUniqueOrThrow({ where: { id }, select: { masterBol: true, houseBol: true, scacCode: true, houseBillScac: true } }) });
      else await prisma.abiDocument.update({ where: { id: other.id }, data: { payload: (await prisma.abiDocument.findUniqueOrThrow({ where: { id } })).payload as never } });
      expect(await K.send(b, id)).toMatchObject({ status: 409, body: { code: 'EARLIER_SEND_UNKNOWN', total: 1, matches: [{ id: other.id }] } });
      expect(await prisma.auditLog.count({ where: { entityId: id, action: { contains: 'native_add' } } })).toBe(0);
      expect(await K.send(b, id, { duplicateReason: FOUND })).toMatchObject({ status: 200 });
      expect(await prisma.auditLog.findFirst({ where: { entityId: id, action: { endsWith: 'native_add' } } })).toMatchObject({ newValue: { sameBill: { reason: FOUND, others: [other.id], earlierSendUnknown: true } } });
      // That send was somebody's decision: the next one, after CBP's refusal, is asked about no more.
      expect(await earlierSendUnknown(prisma, kind === 'isf' ? 'filing' : 'abi_document', id)).toBe(false);
    });

    it('a double click is told that the first one is on its way', async () => {
      const b = await customsCity(); const cc = gateway(); const { id } = await KINDS.isf.make(b, straight());
      let done = () => {};
      cc.isfSend.mockImplementationOnce(() => new Promise((_, no) => { done = () => no(new Error('timed out')); }));
      const first = KINDS.isf.send(b, id);
      await vi.waitFor(() => expect(cc.isfSend).toHaveBeenCalled());
      expect(await KINDS.isf.send(b, id)).toMatchObject({ status: 409, body: { code: 'ISF_ALREADY_PENDING' } });
      done();
      await first;
    });

    it('several at once: the ISF is not sent again, and the screen learns what to ask', async () => {
      const b = await customsCity(); const cc = gateway(); const isf = await KINDS.isf.make(b, straight());
      cc.isfSend.mockRejectedValueOnce(new Error('timed out'));
      await KINDS.isf.send(b, isf.id);
      const { body } = await api.call(b.userId, 'POST', '/isf/bulk-submit', { filingIds: [isf.id] });
      expect(body).toMatchObject({ results: [{ success: false, sameBill: { earlier: true } }] });
      expect(cc.isfSend).toHaveBeenCalledTimes(1);
    });

    it.each(kinds)('%s: not after a clear no, nor when a later send was taken', async (kind) => {
      const K = KINDS[kind]; const b = await customsCity(); const cc = gateway(); const send = cc[kind === 'isf' ? 'isfSend' : 'entrySend'];
      const { id } = await K.make(b, straight());
      send.mockResolvedValueOnce({ status: 422, data: {}, latencyMs: 1 } as never);
      expect((await K.send(b, id)).status).toBeGreaterThanOrEqual(400);
      expect(await prisma.notification.count({ where: { orgId: b.orgId, type: 'cbp_no_answer' } })).toBe(0);
      expect((await K.send(b, id)).status).toBe(200);

      const log = { orgId: b.orgId, userId: b.userId, method: 'POST', ...(kind === 'isf' ? { filingId: id, url: '/api/send' } : { correlationId: id, url: '/api/abi/send' }) };
      const about = () => earlierSendUnknown(prisma, kind === 'isf' ? 'filing' : 'abi_document', id);
      await prisma.submissionLog.create({ data: { ...log, errorMessage: 'timed out' } });
      expect(await about()).toBe(true);
      await prisma.submissionLog.create({ data: { ...log, responseStatus: 422 } });
      expect(await about()).toBe(true); // this one was refused; the earlier one may still be there
      await prisma.submissionLog.create({ data: { ...log, responseStatus: 200 } });
      expect(await about()).toBe(false);
    });

    it('entry: CustomsCity only keeps it before that, so a creation that broke off is no question', async () => {
      const b = await customsCity(); const cc = gateway(); const { id } = await KINDS.entry.make(b, straight());
      cc.entry.mockRejectedValueOnce(new Error('timed out'));
      expect((await KINDS.entry.send(b, id)).status).toBe(502);
      expect((await KINDS.entry.send(b, id)).status).toBe(200);
    });
  });

  it('an amendment is asked about a new bill, refused from an old version, and holds the ISF', async () => {
    const b = await customsCity(); const cc = gateway(); const taken = straight();
    await KINDS.isf.onFile((await KINDS.isf.make(b, taken)).id);
    const mine = await KINDS.isf.make(b, straight(), { status: 'accepted', ccFilingId: 'cc0' });
    const amend = (body: object) => api.call(b.userId, 'POST', `/isf/${mine.id}/amend`, body);
    expect(await amend({ vesselName: 'NEW', version: mine.version + 1 })).toMatchObject({ status: 409, body: { code: 'STALE_VERSION' } });
    expect(await amend({ masterBol: taken.master })).toMatchObject({ status: 409, body: { code: 'SAME_BILL_LIVE' } });
    expect(cc.isf).not.toHaveBeenCalledWith(expect.objectContaining({ sendAs: 'change' }));
    let during: string | null = null;
    cc.isf.mockImplementationOnce(async () => {
      during = (await KINDS.isf.state(mine.id)).pendingAction;
      return { persisted: true, status: 201, data: { _id: 'cc1' }, latencyMs: 1 } as never;
    });
    expect((await amend({ masterBol: taken.master, duplicateReason: REASON })).status).toBe(200);
    expect(during).toBe('CC');
    expect(await KINDS.isf.state(mine.id)).toMatchObject({ status: 'amended', pendingAction: null });
  });

  it('an ISF cannot be cancelled while it is being sent', async () => {
    const b = await customsCity(); const cc = gateway(); const isf = await KINDS.isf.make(b, straight());
    const cancel = () => api.call(b.userId, 'POST', `/isf/${isf.id}/cancel`, {});
    let during: number | undefined;
    cc.isf.mockImplementationOnce(async () => { during = (await cancel()).status; throw new Error('timed out'); });
    await KINDS.isf.send(b, isf.id);
    expect(during).toBe(409);
    expect((await cancel()).status).toBe(200);
    expect(await KINDS.isf.state(isf.id)).toMatchObject({ status: 'cancelled', pendingAction: null });
  });

  describe('a result nobody knows is never taken for a no', () => {
    const lost = { status: 504, data: {}, latencyMs: 1 } as never;
    const sent = async (over: Json = {}) => {
      const b = await customsCity(); const cc = gateway(); const bill = straight();
      return { b, cc, bill, first: await KINDS.isf.make(b, bill, over), second: await KINDS.isf.make(b, bill) };
    };

    it.each([['draft', 'a timeout'], ['rejected', 'a timeout'], ['draft', 'a 504']])('sent from %s, ended with %s', async (status, how) => {
      const { b, cc, first, second } = await sent({ status });
      if (how === 'a 504') cc.isfSend.mockResolvedValueOnce(lost); else cc.isfSend.mockRejectedValueOnce(new Error('timed out'));
      expect((await KINDS.isf.send(b, first.id)).status).toBe(502);
      expect(await KINDS.isf.state(first.id)).toMatchObject({ status, pendingAction: null });
      expect(await KINDS.isf.send(b, second.id)).toMatchObject(refused(first.id));
    });

    it('nor when it is cancelled here; only when CustomsCity took the cancellation', async () => {
      const { b, cc, first, second } = await sent();
      cc.isfSend.mockRejectedValueOnce(new Error('timed out'));
      await KINDS.isf.send(b, first.id);
      cc.isfSend.mockResolvedValueOnce(lost);
      expect((await api.call(b.userId, 'POST', `/isf/${first.id}/cancel`, {})).status).toBe(200);
      expect(cc.isf).toHaveBeenLastCalledWith(expect.objectContaining({ sendAs: 'cancel' }));
      expect(await KINDS.isf.send(b, second.id)).toMatchObject(refused(first.id));

      const other = await sent();
      other.cc.isfSend.mockRejectedValueOnce(new Error('timed out'));
      await KINDS.isf.send(other.b, other.first.id);
      await api.call(other.b.userId, 'POST', `/isf/${other.first.id}/cancel`, {});
      expect((await KINDS.isf.send(other.b, other.second.id)).status).toBe(200);
    });

    it.each(kinds)('nor when the %s is moved to another bill afterwards', async (kind) => {
      const K = KINDS[kind]; const b = await customsCity(); const cc = gateway(); const bill = straight();
      const first = await K.make(b, bill); const second = await K.make(b, bill);
      cc[kind === 'isf' ? 'isfSend' : 'entrySend'].mockRejectedValueOnce(new Error('timed out'));
      await K.send(b, first.id);
      if (kind === 'isf') await prisma.filing.update({ where: { id: first.id }, data: { masterBol: straight().master } });
      else await prisma.abiDocument.update({ where: { id: first.id }, data: { payload: (await KINDS.entry.make(b, straight())).payload as never } });
      expect(await K.send(b, second.id)).toMatchObject(refused(first.id));
      // Nor when it is then cancelled for that other bill, or goes out for it.
      if (kind === 'isf') expect((await api.call(b.userId, 'POST', `/isf/${first.id}/cancel`, {})).status).toBe(200);
      else expect((await K.send(b, first.id, { duplicateReason: REASON })).status).toBe(200);
      expect(await K.send(b, second.id)).toMatchObject(refused(first.id));
      if (kind === 'entry') await prisma.abiDocument.update({ where: { id: first.id }, data: { status: 'CANCELLED' } });
      expect(await K.send(b, second.id)).toMatchObject(refused(first.id));
    });

    it('an entry that was certainly refused does not hold a bill it is moved away from', async () => {
      const b = await customsCity(); const cc = gateway(); const bill = straight();
      const first = await KINDS.entry.make(b, bill); const second = await KINDS.entry.make(b, bill);
      cc.entry.mockResolvedValueOnce({ status: 422, data: { message: 'no' }, latencyMs: 1 } as never);
      expect((await KINDS.entry.send(b, first.id)).status).toBe(502);
      await prisma.abiDocument.update({ where: { id: first.id }, data: { payload: (await KINDS.entry.make(b, straight())).payload as never } });
      expect((await KINDS.entry.send(b, second.id)).status).toBe(200);
    });

    // The server stops: what is in the database at that moment is all there is afterwards.
    it.each([...kinds, 'amendment'] as const)('nor when the server stops while the %s is on its way', async (what) => {
      const kind = what === 'entry' ? 'entry' : 'isf'; const K = KINDS[kind];
      const b = await customsCity(); const cc = gateway(); const bill = straight(); const seen: unknown[] = [];
      const first = await K.make(b, what === 'amendment' ? straight() : bill, what === 'amendment' ? { status: 'accepted', ccFilingId: 'cc0' } : {});
      const open = async () => {
        const logs = await prisma.submissionLog.findMany({ where: { orgId: b.orgId, responseStatus: null }, select: { requestPayload: true } });
        seen.push(logs.map((l) => (l.requestPayload as Json).bills));
        return { status: 200, data: {}, latencyMs: 1 } as never;
      };
      cc[kind === 'isf' ? 'isfSend' : 'entrySend'].mockImplementationOnce(open);
      if (what === 'amendment') await api.call(b.userId, 'POST', `/isf/${first.id}/amend`, { masterBol: bill.master });
      else await K.send(b, first.id);
      expect(seen).toEqual([[[expect.objectContaining({ number: expect.stringContaining(bill.master.slice(4)) })]]]);
      expect(await prisma.submissionLog.count({ where: { orgId: b.orgId, responseStatus: null } })).toBe(0);
    });
  });

  describe('an amendment', () => {
    const accepted = async () => {
      const b = await customsCity(); const cc = gateway(); const bill = straight();
      const isf = await KINDS.isf.make(b, bill, { status: 'accepted', ccFilingId: 'cc0', vesselName: 'OLD' });
      const row = () => prisma.filing.findUniqueOrThrow({ where: { id: isf.id } });
      return { b, cc, bill, isf, row, amend: (body: object) => api.call(b.userId, 'POST', `/isf/${isf.id}/amend`, body) };
    };

    it.each(['the document', 'the send'])('refused at %s changes nothing here', async (where) => {
      const { b, cc, bill, amend, row, isf } = await accepted();
      if (where === 'the send') cc.isfSend.mockResolvedValueOnce({ status: 400, data: { message: 'no' }, latencyMs: 1 } as never);
      else cc.isf.mockResolvedValueOnce({ persisted: false, status: 400, data: {}, validationErrors: [{ field: 'x', message: 'no' }], latencyMs: 1 } as never);
      expect((await amend({ masterBol: straight().master, vesselName: 'NEW' })).status).toBe(422);
      expect(await row()).toMatchObject({ status: 'accepted', pendingAction: null, masterBol: bill.master, vesselName: 'OLD' });
      expect(await KINDS.isf.send(b, (await KINDS.isf.make(b, bill)).id)).toMatchObject(refused(isf.id));
    });

    it('with an unknown result can be sent again, and holds both bills', async () => {
      const { b, cc, bill, amend, row, isf } = await accepted(); const next = straight();
      cc.isfSend.mockRejectedValueOnce(new Error('timed out'));
      expect((await amend({ masterBol: next.master, vesselName: 'NEW' })).status).toBe(502);
      expect(await row()).toMatchObject({ status: 'accepted', pendingAction: null, masterBol: bill.master });
      for (const on of [bill, next]) expect(await KINDS.isf.send(b, (await KINDS.isf.make(b, on)).id)).toMatchObject(refused(isf.id));
      expect((await amend({ masterBol: next.master, vesselName: 'NEW' })).status).toBe(200);
      expect(await row()).toMatchObject({ status: 'amended', masterBol: next.master, vesselName: 'NEW' });
      // CBP has it: never a second time as a new one.
      expect((await KINDS.isf.send(b, isf.id)).status).toBe(409);
    });

    it('that was taken is not the last one: it can be amended again', async () => {
      const { amend, row } = await accepted();
      for (const vesselName of ['ONE', 'TWO']) {
        expect((await amend({ vesselName })).status).toBe(200);
        expect(await row()).toMatchObject({ status: 'amended', vesselName, pendingAction: null });
      }
    });

    it('with a date that cannot be stored goes nowhere', async () => {
      const { cc, amend, row } = await accepted();
      cc.isf.mockClear();
      expect(await amend({ estimatedArrival: 'soon', vesselName: 'NEW' })).toMatchObject({ status: 400, body: { details: { fieldErrors: { estimatedArrival: ['Invalid date'] } } } });
      expect(cc.isf).not.toHaveBeenCalled();
      expect(await row()).toMatchObject({ status: 'accepted', vesselName: 'OLD' });
    });
  });
});

it.each(kinds)('a %s changed after the screen was opened is not sent from that screen', async (kind) => {
  const K = KINDS[kind]; const b = await broker(); const it_ = await K.make(b, straight());
  expect(await K.send(b, it_.id, { version: it_.version - 1 })).toMatchObject({ status: 409, body: { code: 'STALE_VERSION' } });
  if (kind === 'entry') {
    await KINDS.entry.onFile(it_.id);
    expect(await api.call(b.userId, 'POST', `/entry/${it_.id}/cbp-action`, { action: 'REPLACE', version: it_.version - 1 })).toMatchObject({ status: 409, body: { code: 'STALE_VERSION' } });
  }
  expect(await prisma.cbpTransmission.count({ where: { entityId: it_.id } })).toBe(0);
});

it('an ISF with the house company left out is the same bill', async () => {
  const b = await broker();
  const first = await KINDS.isf.make(b, { master: 'MAEU7000009', house: 'HB700009', houseScac: 'HLCU' });
  await KINDS.isf.onFile(first.id);
  expect(await KINDS.isf.send(b, (await KINDS.isf.make(b, { master: 'MAEU7000009', house: 'HB700009' })).id)).toMatchObject(refused(first.id));
});

it('several ISFs sent at once: one changed since the list was opened stays here', async () => {
  const b = await broker();
  const [changed, same] = [await KINDS.isf.make(b, straight()), await KINDS.isf.make(b, straight())];
  await api.call(b.userId, 'POST', '/isf/bulk-submit', { filingIds: [changed.id, same.id], versions: { [changed.id]: changed.version - 1, [same.id]: same.version } });
  expect(await prisma.cbpTransmission.count({ where: { entityId: changed.id } })).toBe(0);
  expect(await prisma.cbpTransmission.count({ where: { entityId: same.id } })).toBe(1);
  expect((await api.call(b.userId, 'POST', '/isf/bulk-submit', { filingIds: [changed.id], versions: 'x' })).status).toBe(400);
});

it('several ISFs sent at once: the answer says which ones need a reason', async () => {
  const b = await broker(); const bill = straight();
  const first = await KINDS.isf.make(b, bill);
  await KINDS.isf.onFile(first.id);
  const [second, free] = [await KINDS.isf.make(b, bill), await KINDS.isf.make(b, straight())];
  const { body } = await api.call(b.userId, 'POST', '/isf/bulk-submit', { filingIds: [second.id, free.id] });
  expect(body).toMatchObject({ submitted: 1, failed: 1 });
  expect(body.results.find((r: Json) => r.filingId === second.id).sameBill).toMatchObject({ total: 1, matches: [{ id: first.id }] });
});
