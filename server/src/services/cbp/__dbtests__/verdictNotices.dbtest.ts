/** What people hear about CBP's answer is stored with the answer: a crash or a failure loses both or neither. */
import { randomUUID } from 'node:crypto';
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';

const { billShipment, emitWebhook } = vi.hoisted(() => ({ billShipment: vi.fn(), emitWebhook: vi.fn() }));
vi.mock('../../shipmentBilling.js', () => ({ billShipment, billShipmentForFiling: (filingId: string, orgId: string) => billShipment({ filingId }, orgId) }));
vi.mock('../../webhooks.js', () => ({ emitWebhook }));

import { prisma } from '../../../config/database.js';
import { makeEntry, makeInbond, makeIsf, makeOrg } from '../../../__dbtests__/fixtures.js';
import { applyEntryStatusNotice } from '../entryStatusNotices.js';
import { applyEntryVerdict } from '../entryVerdicts.js';
import { applyInbondVerdict } from '../inbondVerdicts.js';
import { applyIsfVerdict } from '../isfVerdicts.js';
import { notifyIn } from '../../notifications.js';
import type { ResponseSummary } from '../responses.js';
import { sweepStuckSends } from '../stuckSends.js';

let made: ReturnType<typeof makeOrg> | undefined;
const org = () => (made ??= makeOrg());
const verdict = (application: string, v: 'ACCEPTED' | 'REJECTED') =>
  ({ application, verdict: v, narrative: 'BAD PORT', conditions: v === 'REJECTED' ? [{ code: '1', narrative: 'BAD PORT', blocking: true }] : [], keys: {}, notices: [] }) as unknown as ResponseSummary;

async function sent(entityType: string, entityId: string, application: string) {
  const { org: o } = await org();
  const id = randomUUID();
  return prisma.cbpTransmission.create({
    data: { id, orgId: o.id, environment: 'MOCK', application, action: 'A', entityType, entityId, filerCode: 'S7P', userDataTag: `MCL${id.replace(/-/g, '').slice(0, 18)}`, wireText: 'x', status: 'SENT', sentAt: new Date(), sendProtocol: 2 },
  });
}

/** Each kind of filing, waiting for CBP's answer to its first send. */
const KINDS = {
  ISF: async (v: 'ACCEPTED' | 'REJECTED' = 'REJECTED') => {
    const { org: o, user } = await org();
    const { id } = await makeIsf(o.id, user.id);
    const tx = await sent('filing', id, 'SF');
    await prisma.filing.update({ where: { id }, data: { status: 'submitted', pendingAction: 'ADD', lastTransmissionId: tx.id } });
    return { id, tx, apply: () => applyIsfVerdict({ filingId: id, transmissionId: tx.id, filerCode: 'S7P', summary: verdict('SN', v) }), pending: async () => (await prisma.filing.findUniqueOrThrow({ where: { id } })).pendingAction };
  },
  entry: async () => {
    const { org: o, user, filerCode } = await org();
    const { id } = await makeEntry(o.id, user.id, filerCode);
    const tx = await sent('abi_document', id, 'AE');
    await prisma.abiDocument.update({ where: { id }, data: { status: 'SENT', pendingAction: 'ADD', lastTransmissionId: tx.id } });
    return { id, tx, apply: () => applyEntryVerdict({ docId: id, transmissionId: tx.id, summary: verdict('AX', 'REJECTED') }), pending: async () => (await prisma.abiDocument.findUniqueOrThrow({ where: { id } })).pendingAction };
  },
  'in-bond': async () => {
    const { org: o, user } = await org();
    const { id } = await makeInbond(o.id, user.id);
    const tx = await sent('inbond_filing', id, 'QP');
    await prisma.inbondFiling.update({ where: { id }, data: { status: 'SENT', pendingAction: 'ADD', lastTransmissionId: tx.id } });
    return { id, tx, apply: () => applyInbondVerdict({ entityType: 'inbond_filing', entityId: id, transmissionId: tx.id, summary: verdict('QT', 'REJECTED') }), pending: async () => (await prisma.inbondFiling.findUniqueOrThrow({ where: { id } })).pendingAction };
  },
};
const notices = async (id: string) => prisma.notification.findMany({ where: { linkUrl: { contains: id } }, include: { deliveries: true } });

/** The database refuses new notices, as when a write fails. */
async function withoutNotices(run: () => Promise<unknown>) {
  await prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION test_no_notices() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'no notices'; END $$ LANGUAGE plpgsql`);
  await prisma.$executeRawUnsafe('CREATE TRIGGER test_no_notices BEFORE INSERT ON notifications FOR EACH ROW EXECUTE FUNCTION test_no_notices()');
  try {
    return await run();
  } finally {
    await prisma.$executeRawUnsafe('DROP TRIGGER test_no_notices ON notifications');
  }
}

/** The database refuses the answer itself, only when it is committed. */
async function withoutCommit(run: () => Promise<unknown>) {
  const tables = ['filings', 'abi_documents', 'inbond_filings'];
  await prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION test_no_commit() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'no commit'; END $$ LANGUAGE plpgsql`);
  for (const t of tables) await prisma.$executeRawUnsafe(`CREATE CONSTRAINT TRIGGER test_no_commit AFTER UPDATE ON ${t} DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION test_no_commit()`);
  try {
    return await run();
  } finally {
    for (const t of tables) await prisma.$executeRawUnsafe(`DROP TRIGGER test_no_commit ON ${t}`);
  }
}

beforeEach(() => { vi.clearAllMocks(); });
afterAll(() => prisma.$disconnect());

describe.each(Object.entries(KINDS))('CBP rejects an %s', (_kind, make) => {
  it('the answer waits to be handled again when nobody could be told', async () => {
    const { id, apply, pending } = await make();
    await expect(withoutNotices(apply)).rejects.toThrow();
    expect(await pending()).toBe('ADD');
    expect(emitWebhook).not.toHaveBeenCalled();
    await apply();
    await apply();
    expect(await pending()).toBeNull();
    expect(await notices(id)).toMatchObject([{ message: expect.stringContaining('BAD PORT'), deliveries: [{ channel: 'email' }] }]);
  });
});

describe('an answer that could not be stored', () => {
  const cancelled = { application: 'SO', verdict: 'INFO', conditions: [], keys: {}, notices: [{ code: '23', narrative: 'ENTRY CANCELLED', date: '122526', time: '1000' }] } as unknown as ResponseSummary;
  it.each([
    ...Object.entries(KINDS),
    ['cancelled entry', async () => { const { id } = await KINDS.entry(); return { id, apply: () => applyEntryStatusNotice({ number: null, docId: id, summary: cancelled }) }; }] as const,
  ])('is not told to anyone: %s', async (_kind, make) => {
    const { id, apply } = await make();
    await expect(withoutCommit(apply)).rejects.toThrow();
    expect(await notices(id)).toEqual([]);
    expect(emitWebhook).not.toHaveBeenCalled();
  });
});

describe('two transactions telling the same thing at once', () => {
  it('the second one fails, so its other work is not lost without anyone knowing', async () => {
    const { org: o, user } = await org();
    const event = { kind: 'entry_rejected', audience: { orgId: o.id, userIds: [user.id] }, title: 'x', dedupeKey: `test_${randomUUID()}` };
    let second: Promise<unknown> | undefined;
    await prisma.$transaction(async (tx) => {
      await notifyIn(tx, event);
      second = prisma.$transaction((other) => notifyIn(other, event)).catch((err: unknown) => err);
      await new Promise((resolve) => { setTimeout(resolve, 300); });
    });
    expect(await second).toBeInstanceOf(Error);
  });
});

describe('CBP cancels an entry', () => {
  const cancel = { application: 'SO', verdict: 'INFO', conditions: [], keys: {}, notices: [{ code: '23', narrative: 'ENTRY CANCELLED', date: '122526', time: '1000' }] } as unknown as ResponseSummary;
  const hold = { ...cancel, notices: [{ code: '03', narrative: 'HOLD INTACT', date: '122526', time: '1000' }] } as unknown as ResponseSummary;

  it.each([['the cancellation', cancel, 'cancelled entry'], ['a hold', hold, 'hold on entry']])('%s is told when handled again', async (_what, summary, title) => {
    const { id } = await KINDS.entry();
    await expect(withoutNotices(() => applyEntryStatusNotice({ number: null, docId: id, summary }))).rejects.toThrow();
    await applyEntryStatusNotice({ number: null, docId: id, summary });
    await applyEntryStatusNotice({ number: null, docId: id, summary });
    expect(await notices(id)).toMatchObject([{ title: expect.stringContaining(title) }]);
  });
});

const sweepLater = async (txId: string) => {
  const ago = new Date(Date.now() - 3_600_000);
  await prisma.$executeRaw`UPDATE cbp_transmissions SET updated_at = ${ago} WHERE id = ${txId}::uuid`;
  await sweepStuckSends();
};
const billed = (key: 'filingId' | 'abiDocumentId', id: string) => billShipment.mock.calls.filter(([anchor]) => anchor[key] === id).length;

describe('CBP asks for two documents in the same minute', () => {
  it('each is told, once', async () => {
    const { id } = await KINDS.entry();
    const ask = (documentType: string) => ({ code: '84', narrative: 'DOCUMENTS REQUIRED', date: '122526', time: '1000', documentType });
    const summary = { application: 'SO', verdict: 'INFO', conditions: [], keys: {}, notices: [ask('AAA'), ask('BBB')] } as unknown as ResponseSummary;
    for (let i = 0; i < 2; i++) await applyEntryStatusNotice({ number: null, docId: id, summary });
    expect((await notices(id)).map((n) => n.message?.match(/AAA|BBB/)?.[0]).sort()).toEqual(['AAA', 'BBB']);
  });

  it('a hold CBP repeats next to a rejected request is not told again', async () => {
    const { id } = await KINDS.entry();
    const hold = { code: '03', narrative: 'HOLD INTACT', date: '122526', time: '1000' };
    const so = (notices: object[], reason?: string) => ({ application: 'SO', verdict: 'INFO', conditions: [], keys: {}, reason, notices }) as unknown as ResponseSummary;
    await applyEntryStatusNotice({ number: null, docId: id, summary: so([hold]) });
    await applyEntryStatusNotice({ number: null, docId: id, summary: so([hold, { ...hold, code: '86', narrative: 'REQUEST REJECTED' }], 'TOO LATE') });
    expect(await notices(id)).toHaveLength(2);
  });

  it.each([
    ['a hold with a document type', { code: '03', narrative: 'HOLD INTACT' }, { documentType: 'AAA' }],
    ['a coming cancellation in other words', { code: '25', narrative: 'WILL CANCEL' }, { narrative: 'WILL BE CANCELLED' }],
  ])('%s, which reads the same, is not told again', async (_what, first, change) => {
    const { id } = await KINDS.entry();
    const so = (n: object) => ({ application: 'SO', verdict: 'INFO', conditions: [], keys: {}, notices: [{ date: '122526', time: '1000', ...n }] }) as unknown as ResponseSummary;
    for (const n of [first, { ...first, ...change }]) await applyEntryStatusNotice({ number: null, docId: id, summary: so(n) });
    expect(await notices(id)).toHaveLength(1);
  });

  it('two rejected requests with different reasons are both told', async () => {
    const { id } = await KINDS.entry();
    const refuse = (reason: string) => ({ application: 'SO', verdict: 'INFO', conditions: [], keys: {}, reason, notices: [{ code: '86', narrative: 'REQUEST REJECTED', date: '122526', time: '1000' }] }) as unknown as ResponseSummary;
    for (const reason of ['TOO LATE', 'RELEASED', 'TOO LATE']) await applyEntryStatusNotice({ number: null, docId: id, summary: refuse(reason) });
    expect(await notices(id)).toHaveLength(2);
  });
});

describe('CBP accepts an ISF', () => {
  it.each([
    ['the server stopped', () => billShipment.mockRejectedValueOnce(new Error('stopped'))],
    ['the charge could not be recorded', () => billShipment.mockResolvedValueOnce(false)],
  ])('is billed later when %s', async (_why, fail) => {
    const { id, tx, apply } = await KINDS.ISF('ACCEPTED');
    fail();
    await apply().catch(() => {});
    expect(await notices(id)).toHaveLength(1);
    await sweepLater(tx.id);
    expect(billed('filingId', id)).toBe(2);
    await sweepLater(tx.id);
    expect(billed('filingId', id)).toBe(2);
  });
});

describe('CBP accepts a change to an ISF', () => {
  it.each(['REPLACE', 'DELETE'])('a %s is not billed', async (action) => {
    const { id, tx, apply } = await KINDS.ISF('ACCEPTED');
    await prisma.filing.update({ where: { id }, data: { status: 'amended', cbpState: 'ON_FILE', pendingAction: action } });
    await apply();
    await sweepLater(tx.id);
    expect(await notices(id)).toHaveLength(1);
    expect(billed('filingId', id)).toBe(0);
  });
});

describe('CBP accepts an entry', () => {
  const accepted = async () => {
    const { id, tx } = await KINDS.entry();
    await prisma.abiDocument.update({ where: { id }, data: { status: 'ACCEPTED', cbpState: 'ON_FILE', pendingAction: null, releaseRequested: false, acceptedVersion: { payload: {}, releaseRequested: false, transmissionId: tx.id } } });
    await prisma.cbpTransmission.update({ where: { id: tx.id }, data: { status: 'ACCEPTED', acceptanceOwed: true } });
    return { id, tx };
  };

  it.each([['', true], [' even with nobody to notify', false]])('is billed later, and announced once, when the charge could not be recorded%s', async (_who, isActive) => {
    const { id, tx } = await accepted();
    const { org: o } = await org();
    await prisma.user.updateMany({ where: { orgId: o.id }, data: { isActive } });
    try {
      billShipment.mockResolvedValueOnce(false).mockResolvedValueOnce(false);
      for (let i = 0; i < 4; i++) await sweepLater(tx.id);
      expect(billed('abiDocumentId', id)).toBe(3);
      expect((await notices(id)).map((n) => n.type)).toEqual(isActive ? ['entry_accepted'] : []);
      expect(emitWebhook).toHaveBeenCalledOnce();
    } finally {
      await prisma.user.updateMany({ where: { orgId: o.id }, data: { isActive: true } });
    }
  });

  it('sends its webhook once when a slow charge lets the sweeper overtake', async () => {
    const { id, tx } = await accepted();
    let finish = (_ok: boolean) => {};
    billShipment.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const other = await vi.importActual<typeof import('../entryVerdicts.js')>('../entryVerdicts.js');
    vi.resetModules();
    const sweeper = await import('../entryVerdicts.js'); // as another server: its own turns
    const slow = other.announceOwed(id);
    await vi.waitFor(() => expect(billed('abiDocumentId', id)).toBe(1));
    await sweeper.announceOwed(id);
    finish(true);
    await slow;
    expect(emitWebhook).toHaveBeenCalledOnce();
    expect((await prisma.cbpTransmission.findUniqueOrThrow({ where: { id: tx.id } })).acceptanceOwed).toBe(false);
  });

  it('is billed even when its notice cannot be stored, and the notice follows', async () => {
    const { id, tx } = await accepted();
    await withoutNotices(() => sweepLater(tx.id));
    expect(billed('abiDocumentId', id)).toBe(1);
    await sweepLater(tx.id);
    await sweepLater(tx.id);
    expect(await notices(id)).toHaveLength(1);
    expect(emitWebhook).toHaveBeenCalledOnce();
  });
});
