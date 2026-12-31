/** Every way a filing goes to CBP, with approvals on: refused without one, let through with one (docs/specs/filing-approval.md). */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeAirBill, makeEntry, makeInbond, makeIsf, makeOrg } from '../../../__dbtests__/fixtures.js';
import { serve } from '../../../__dbtests__/http.js';
import { prisma } from '../../../config/database.js';
import filings from '../../../routes/filings.js';
import { sendAbiDocumentToCBP } from '../../abiWrite.js';
import { abiGateway } from '../../abi/gateway.js';
import * as entitlements from '../../entitlements.js';
import { submitFilingToCBP } from '../../filingWrite.js';
import { CbpTransportUnavailableError } from '../../cbp/guardedTransport.js';
import { transmitAirHouse } from '../../cbp/nativeAirAms.js';
import { transmitEntryNative } from '../../cbp/nativeEntry.js';
import { transmitInbondAdd, transmitInbondDelete, transmitInbondEvent } from '../../cbp/nativeInbond.js';
import { transmitIsfNative } from '../../cbp/nativeIsf.js';
import { transmitReleaseNative } from '../../cbp/nativeRelease.js';
import { transmitNative } from '../../cbp/nativeTransmit.js';
import { resolveSend } from '../../cbp/resolveSend.js';
import * as inboundJob from '../../cbp/inboundJob.js';
import { cbpAirTransport, cbpTransport } from '../../cbp/transport.js';
import type { SendAs } from '../gate.js';

let sends: Array<ReturnType<typeof vi.spyOn>>;
beforeEach(() => { sends = [vi.spyOn(cbpTransport, 'send'), vi.spyOn(cbpAirTransport, 'send')]; });
afterEach(() => { vi.restoreAllMocks(); });
afterAll(() => prisma.$disconnect());
const messages = () => sends.reduce((n, s) => n + s.mock.calls.length, 0);

type Made = Awaited<ReturnType<typeof makeOrg>>;
type Outcome = { httpStatus: number; body: Record<string, unknown> };
interface Way { id: string; now: () => Promise<unknown>; send: (userId: string, sendAs?: SendAs) => Promise<Outcome> }

const onFileIsf = { status: 'accepted', cbpState: 'ON_FILE', cbpTransactionId: 'ABC-12345678901', isfFilerCode: 'S7P' };
const isfWay = (action: 'ADD' | 'REPLACE' | 'DELETE') => async ({ org, user }: Made): Promise<Way> => {
  const { id } = await makeIsf(org.id, user.id, action === 'ADD' ? {} : onFileIsf);
  return {
    id, now: () => prisma.filing.findUniqueOrThrow({ where: { id } }),
    send: (userId, sendAs) => transmitIsfNative({ filingId: id, orgId: org.id, userId, action, edits: action === 'REPLACE' ? { vesselName: 'NEW VESSEL' } : undefined, acknowledgeWarnings: true, sendAs }),
  };
};
const entryWay = (action: 'ADD' | 'REPLACE' | 'DELETE') => async ({ org, user, filerCode }: Made): Promise<Way> => {
  const { id } = await makeEntry(org.id, user.id, filerCode, action === 'ADD' ? {} : { status: 'ACCEPTED', cbpState: 'ON_FILE', entrySummaryStatus: 'ACCEPTED' });
  return {
    id, now: () => prisma.abiDocument.findUniqueOrThrow({ where: { id } }),
    send: (userId, sendAs) => transmitEntryNative({ docId: id, orgId: org.id, userId, action, acknowledgeWarnings: true, sendAs }),
  };
};
const inbondOnFile = (made: Made) => ({ status: 'AUTHORIZED', cbpState: 'ON_FILE', filerCode: made.filerCode });

const ways: Array<[name: string, scope: 'ENTRIES' | 'ALL', action: string, make: (made: Made) => Promise<Way>]> = [
  ['an entry', 'ENTRIES', 'SEND', entryWay('ADD')],
  ['a changed entry', 'ENTRIES', 'CORRECT', entryWay('REPLACE')],
  ['an entry deletion', 'ENTRIES', 'CANCEL', entryWay('DELETE')],
  ['a release', 'ENTRIES', 'RELEASE', async ({ org, user, filerCode }) => {
    const { id } = await makeEntry(org.id, user.id, filerCode);
    return {
      id, now: () => prisma.abiDocument.findUniqueOrThrow({ where: { id }, include: { cargoRelease: true } }),
      send: (userId, sendAs) => transmitReleaseNative({ docId: id, orgId: org.id, userId, acknowledgeWarnings: true, sendAs }),
    };
  }],
  ['an in-bond', 'ENTRIES', 'SEND', async ({ org, user }) => {
    const { id } = await makeInbond(org.id, user.id);
    return { id, now: () => prisma.inbondFiling.findUniqueOrThrow({ where: { id } }), send: (userId, sendAs) => transmitInbondAdd({ filingId: id, orgId: org.id, userId, isPlatformAdmin: true, sendAs }) };
  }],
  ['an in-bond cancellation', 'ENTRIES', 'CANCEL', async (made) => {
    const { id } = await makeInbond(made.org.id, made.user.id, inbondOnFile(made));
    return { id, now: () => prisma.inbondFiling.findUniqueOrThrow({ where: { id } }), send: (userId, sendAs) => transmitInbondDelete({ filingId: id, orgId: made.org.id, userId, isPlatformAdmin: true, sendAs }) };
  }],
  ['an in-bond event', 'ENTRIES', 'EVENT', async (made) => {
    const filing = await makeInbond(made.org.id, made.user.id, inbondOnFile(made));
    const { id } = await prisma.inbondEvent.create({ data: { filingId: filing.id, action: '1', payload: {}, wireText: 'WP10', occurredAt: new Date() } });
    return {
      id, now: () => prisma.inbondEvent.findUniqueOrThrow({ where: { id }, include: { filing: true } }),
      send: (userId, sendAs) => transmitInbondEvent({ filingId: filing.id, eventId: id, orgId: made.org.id, userId, isPlatformAdmin: true, sendAs }),
    };
  }],
  ['an ISF', 'ALL', 'SEND', isfWay('ADD')],
  ['a changed ISF', 'ALL', 'CORRECT', isfWay('REPLACE')],
  ['an ISF deletion', 'ALL', 'CANCEL', isfWay('DELETE')],
  ['an air waybill', 'ALL', 'SEND', async ({ org, user }) => {
    const { id } = await makeAirBill(org.id, user.id);
    return { id, now: () => prisma.airHouseWaybill.findUniqueOrThrow({ where: { id } }), send: (userId, sendAs) => transmitAirHouse({ waybillId: id, orgId: org.id, userId, isPlatformAdmin: true, sendAs }, 'FRI') };
  }],
];

const APP: SendAs = { by: 'APP' };
const API: SendAs = { by: 'API' };

async function setup(scope: 'OFF' | 'ENTRIES' | 'ALL', emergencySend = false) {
  const made = await makeOrg();
  await prisma.organization.update({ where: { id: made.org.id }, data: { approvalScope: scope, emergencySend } });
  const boss = await prisma.user.create({ data: { orgId: made.org.id, email: `${randomUUID()}@example.test`, passwordHash: 'x', firstName: 'Lee', lastName: 'Holder', mfaEnabled: true } });
  const right = await prisma.filingApprover.create({ data: { orgId: made.org.id, userId: boss.id, isLicenceHolder: true } });
  // A second licence holder: without one, nothing goes at all (team.dbtest.ts).
  const other = await prisma.user.create({ data: { orgId: made.org.id, email: `${randomUUID()}@example.test`, passwordHash: 'x', mfaEnabled: true } });
  await prisma.filingApprover.create({ data: { orgId: made.org.id, userId: other.id, isLicenceHolder: true } });
  return { ...made, boss, right };
}
const approvalsOf = (entityId: string) => prisma.filingApproval.findMany({ where: { entityId }, orderBy: { requestedAt: 'asc' } });
const transmissionsOf = (orgId: string) => prisma.cbpTransmission.findMany({ where: { orgId }, orderBy: { createdAt: 'asc' } });
/** Asked for by key, which leaves the request; then approved as the screen will do it. */
async function approved(way: Way, made: Awaited<ReturnType<typeof setup>>) {
  expect(await way.send(made.user.id, API)).toMatchObject({ httpStatus: 409, body: { code: 'APPROVAL_NEEDED' } });
  const request = (await approvalsOf(way.id)).at(-1)!;
  expect(request).toMatchObject({ status: 'REQUESTED', kind: 'REQUESTED' });
  return prisma.filingApproval.update({ where: { id: request.id }, data: { status: 'APPROVED', approverId: made.right.id, decidedById: made.boss.id, decidedByName: 'Lee Holder', decidedAt: new Date() } });
}

describe.each(ways)('%s', (_name, scope, action, make) => {
  it('goes as before while approvals are off, and leaves no trace of them', async () => {
    const made = await setup('OFF');
    const way = await make(made);
    expect((await way.send(made.user.id)).httpStatus).toBe(202);
    const [tx] = await transmissionsOf(made.org.id);
    expect(tx.approvalId).toBeNull();
    expect(await approvalsOf(way.id)).toEqual([]);
    const [log] = await prisma.auditLog.findMany({ where: { orgId: made.org.id } });
    expect(log.newValue).not.toHaveProperty('approval');
  });

  it('is refused without an approval, and nothing changes', async () => {
    const made = await setup(scope);
    const way = await make(made);
    const before = await way.now();
    expect(await way.send(made.user.id, APP)).toMatchObject({ httpStatus: 409, body: { code: 'APPROVAL_NEEDED' } });
    expect(messages()).toBe(0);
    expect(await way.now()).toEqual(before);
    expect(await transmissionsOf(made.org.id)).toEqual([]);
    expect(await approvalsOf(way.id)).toEqual([]);
  });

  it('goes with an approval of this content, which is then used', async () => {
    const made = await setup(scope);
    const way = await make(made);
    const approval = await approved(way, made);
    expect(approval.action).toBe(action);
    expect(await way.send(made.user.id, APP)).toMatchObject({ httpStatus: 202 });
    expect(messages()).toBe(1);
    const [tx] = await transmissionsOf(made.org.id);
    expect(tx.approvalId).toBe(approval.id);
    expect(await approvalsOf(way.id)).toMatchObject([{ id: approval.id, status: 'USED' }]);
  });

  it('goes when an approver sends it, and says so', async () => {
    const made = await setup(scope);
    const way = await make(made);
    expect(await way.send(made.boss.id, APP)).toMatchObject({ httpStatus: 202 });
    const [tx] = await transmissionsOf(made.org.id);
    expect(await approvalsOf(way.id)).toMatchObject([{ id: tx.approvalId, action, kind: 'OWN_SEND', status: 'USED', decidedById: made.boss.id, decidedByName: 'Lee Holder', approverId: made.right.id }]);
  });
});

describe('approvals', () => {
  const entry = async (scope: 'OFF' | 'ENTRIES' | 'ALL' = 'ENTRIES', emergencySend = false) => {
    const made = await setup(scope, emergencySend);
    return { made, way: await entryWay('ADD')(made) };
  };

  it('do not cover ISF and air with the scope ENTRIES', async () => {
    const made = await setup('ENTRIES');
    expect((await (await isfWay('ADD')(made)).send(made.user.id, APP)).httpStatus).toBe(202);
  });

  it('are void once the data changed; the next request by key replaces the old one', async () => {
    const { made, way } = await entry();
    const approval = await approved(way, made);
    const { payload } = await prisma.abiDocument.findUniqueOrThrow({ where: { id: way.id } });
    const changed = structuredClone(payload) as { manifest: Array<{ invoices: Array<{ items: Array<{ values: { totalValueOfGoods: number } }> }> }> };
    changed.manifest[0].invoices[0].items[0].values.totalValueOfGoods += 1000;
    await prisma.abiDocument.update({ where: { id: way.id }, data: { payload: changed as never } });
    expect(await way.send(made.user.id, APP)).toMatchObject({ httpStatus: 409, body: { code: 'APPROVAL_OUTDATED' } });
    expect(await way.send(made.user.id, API)).toMatchObject({ httpStatus: 409, body: { code: 'APPROVAL_NEEDED' } });
    expect(messages()).toBe(0);
    expect(await approvalsOf(way.id)).toMatchObject([{ id: approval.id, status: 'CANCELLED', endedWhy: expect.stringMatching(/ asked again\.$/) }, { status: 'REQUESTED' }]);
  });

  it('do not depend on who presses send', async () => {
    const { made, way } = await entry();
    await approved(way, made);
    const other = await prisma.user.create({ data: { orgId: made.org.id, email: `${randomUUID()}@example.test`, passwordHash: 'x', firstName: 'Somebody', lastName: 'Else' } });
    expect(await way.send(other.id, APP)).toMatchObject({ httpStatus: 202 });
  });

  it('are void when the approver may no longer approve, also when named again', async () => {
    const { made, way } = await entry();
    await approved(way, made);
    await prisma.filingApprover.update({ where: { id: made.right.id }, data: { endedAt: new Date() } });
    expect(await way.send(made.user.id, APP)).toMatchObject({ httpStatus: 409, body: { code: 'APPROVAL_VOID' } });
    await prisma.filingApprover.create({ data: { orgId: made.org.id, userId: made.boss.id } });
    expect(await way.send(made.user.id, APP)).toMatchObject({ httpStatus: 409, body: { code: 'APPROVAL_VOID' } });
    expect(messages()).toBe(0);
  });

  it.each([
    ['deactivated', { isActive: false }],
    ['without two-step sign-in', { mfaEnabled: false }],
  ])('cannot be given by sending when the approver is %s', async (_what, data) => {
    const { made, way } = await entry();
    await prisma.user.update({ where: { id: made.boss.id }, data });
    expect(await way.send(made.boss.id, APP)).toMatchObject({ httpStatus: 409, body: { code: 'APPROVAL_NEEDED' } });
  });

  it('cannot be given by an approver of another organization', async () => {
    const { made, way } = await entry();
    const elsewhere = await setup('ENTRIES');
    await prisma.filingApprover.create({ data: { orgId: made.org.id, userId: elsewhere.boss.id } });
    expect(await way.send(elsewhere.boss.id, APP)).toMatchObject({ httpStatus: 409, body: { code: 'APPROVAL_NEEDED' } });
  });

  it.each([['a key', API], ['a bulk send', { by: 'BULK' } as SendAs], ['a sender that does not say', undefined]])('are never given by %s', async (_what, sendAs) => {
    const { made, way } = await entry();
    expect(await way.send(made.boss.id, sendAs)).toMatchObject({ httpStatus: 409, body: { code: 'APPROVAL_NEEDED' } });
    expect(messages()).toBe(0);
  });

  it('are asked for once by a key, however often it calls, also at the same moment', async () => {
    const { made, way } = await entry();
    await Promise.all([1, 2, 3].map(() => way.send(made.user.id, API)));
    await way.send(made.user.id, API);
    expect(await approvalsOf(way.id)).toMatchObject([{ status: 'REQUESTED', requestedById: made.user.id, requestedByName: 'Test Broker' }]);
  });

  it('are not asked for again by a key when the same content was sent back', async () => {
    const { made, way } = await entry();
    await way.send(made.user.id, API);
    await prisma.filingApproval.updateMany({ where: { entityId: way.id }, data: { status: 'RETURNED', note: 'Wrong value' } });
    expect(await way.send(made.user.id, API)).toMatchObject({ httpStatus: 409, body: { code: 'APPROVAL_SENT_BACK', error: expect.stringContaining('Wrong value') } });
    expect(await approvalsOf(way.id)).toHaveLength(1);
  });

  it.each([
    ['approved', 'APPROVED', 'APPROVAL_NEEDED'],
    ['sent by an approver', 'USED', 'APPROVAL_NOT_NEEDED'],
  ])('are not asked for again when a key was refused and it is %s before the request is written', async (_what, status, code) => {
    const { made, way } = await entry();
    await way.send(made.user.id, API);
    const [{ id }] = await approvalsOf(way.id);
    // Between the refused send and its request: the first transaction that is not the send itself.
    const real = prisma.$transaction.bind(prisma);
    let n = 0;
    vi.spyOn(prisma, '$transaction').mockImplementation((async (...args: Parameters<typeof real>) => {
      if (++n === 2) await prisma.filingApproval.update({ where: { id }, data: { status, approverId: made.right.id, decidedAt: new Date() } });
      return real(...args);
    }) as never);
    expect(await way.send(made.user.id, API)).toMatchObject({ httpStatus: 409, body: { code } });
    expect(n).toBe(2);
    expect(await approvalsOf(way.id)).toMatchObject([{ id, status }]);
  });

  it('say that an earlier send may have reached CBP, and of what the deletion is', async () => {
    const { made, way } = await entry();
    await prisma.submissionLog.create({ data: { orgId: made.org.id, userId: made.user.id, correlationId: way.id, method: 'POST', url: '/api/abi/send', errorMessage: 'timeout' } });
    const send = () => transmitEntryNative({ docId: way.id, orgId: made.org.id, userId: made.user.id, action: 'ADD', acknowledgeWarnings: true, duplicateReason: 'Not in ACE', sendAs: API });
    expect(await send()).toMatchObject({ httpStatus: 409, body: { code: 'APPROVAL_NEEDED' } });
    expect(await approvalsOf(way.id)).toMatchObject([{ duplicateReason: 'Not in ACE', warnings: expect.arrayContaining([expect.objectContaining({ key: 'EARLIER_SEND_UNKNOWN' })]) }]);

    const held = await makeEntry(made.org.id, made.user.id, made.filerCode, { status: 'ACCEPTED', cbpState: 'ON_FILE', entrySummaryStatus: 'ACCEPTED' });
    const edited = { ...(held.payload as object), firms: 'EDIT' };
    await prisma.abiDocument.update({ where: { id: held.id }, data: { payload: edited, acceptedVersion: { payload: held.payload } as never } });
    await transmitEntryNative({ docId: held.id, orgId: made.org.id, userId: made.user.id, action: 'DELETE', acknowledgeWarnings: true, sendAs: API });
    expect((await approvalsOf(held.id))[0].content).toMatchObject({ payload: held.payload });
  });

  it('are void while the approver has two-step sign-in off', async () => {
    const { made, way } = await entry();
    await approved(way, made);
    await prisma.user.update({ where: { id: made.boss.id }, data: { mfaEnabled: false } });
    expect(await way.send(made.user.id, APP)).toMatchObject({ httpStatus: 409, body: { code: 'APPROVAL_VOID' } });
  });

  it('of an air waybill are for the originator code it goes out under', async () => {
    const made = await setup('ALL');
    const way = await ways.find(([name]) => name === 'an air waybill')![3](made);
    await approved(way, made);
    await prisma.orgCbpConfig.update({ where: { orgId: made.org.id }, data: { airAmsOriginator: `X${made.filerCode}999` } });
    expect(await way.send(made.user.id, APP)).toMatchObject({ httpStatus: 409, body: { code: 'APPROVAL_OUTDATED' } });
  });

  it('go through once when two send at the same moment', async () => {
    const { made, way } = await entry();
    await approved(way, made);
    const outcomes = await Promise.all([way.send(made.user.id, APP), way.send(made.user.id, APP)]);
    expect(outcomes.map((o) => o.httpStatus).sort()).toEqual([202, 409]);
    expect(messages()).toBe(1);
  });

  it('can be used again when the message provably never left', async () => {
    const { made, way } = await entry();
    const approval = await approved(way, made);
    sends[0].mockRejectedValueOnce(new CbpTransportUnavailableError('no connection'));
    expect(await way.send(made.user.id, APP)).toMatchObject({ httpStatus: 502 });
    expect(await approvalsOf(way.id)).toMatchObject([{ id: approval.id, status: 'APPROVED' }]);
    expect(await way.send(made.user.id, APP)).toMatchObject({ httpStatus: 202 });
    expect((await transmissionsOf(made.org.id)).map((t) => [t.status, t.approvalId])).toEqual([['FAILED', approval.id], ['SENT', approval.id]]);
  });

  it('given by sending are not used again when that message never left', async () => {
    const { made, way } = await entry();
    sends[0].mockRejectedValueOnce(new CbpTransportUnavailableError('no connection'));
    expect(await way.send(made.boss.id, APP)).toMatchObject({ httpStatus: 502 });
    expect(await way.send(made.user.id, APP)).toMatchObject({ httpStatus: 409, body: { code: 'APPROVAL_NEEDED' } });
  });

  it('stay used when CBP may have it, also when staff settle that it does not', async () => {
    const { made, way } = await entry();
    const approval = await approved(way, made);
    sends[0].mockRejectedValueOnce(new Error('socket hang up'));
    expect(await way.send(made.user.id, APP)).toMatchObject({ httpStatus: 202, body: { outcome: 'UNKNOWN' } });
    const [tx] = await transmissionsOf(made.org.id);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_600_000);
    vi.spyOn(inboundJob, 'processInbound').mockResolvedValue({} as never);
    vi.spyOn(inboundJob, 'answersRead').mockReturnValue({ abi: true, air: true });
    const settled = await resolveSend({ id: tx.id, outcome: 'NOT_RECEIVED', reason: 'Not there', checkedWhere: 'ACE', reviewed: [], userId: made.user.id });
    expect(settled).toMatchObject({ ok: true, status: 'NOT_RECEIVED' });
    expect(await approvalsOf(way.id)).toMatchObject([{ id: approval.id, status: 'USED' }]);
    expect(await way.send(made.user.id, APP)).toMatchObject({ httpStatus: 409, body: { code: 'APPROVAL_NEEDED' } });
  });

  it('close the request when an approver sends it without waiting', async () => {
    const { made, way } = await entry();
    await way.send(made.user.id, API);
    expect(await way.send(made.boss.id, APP)).toMatchObject({ httpStatus: 202 });
    expect((await approvalsOf(way.id)).map((a) => [a.kind, a.status, a.endedWhy])).toEqual([['REQUESTED', 'CANCELLED', 'Lee Holder approved and sent it.'], ['OWN_SEND', 'USED', null]]);
  });

  it('keep what was sent, for people to read, and who let it go in the audit log', async () => {
    const { made, way } = await entry();
    const approval = await approved(way, made);
    await way.send(made.user.id, APP);
    expect(approval.content).toMatchObject({ payload: (await prisma.abiDocument.findUniqueOrThrow({ where: { id: way.id } })).payload });
    expect((await prisma.auditLog.findFirstOrThrow({ where: { entityId: way.id, action: 'entry.native_add' } })).newValue).toMatchObject({ approval: { id: approval.id, how: 'APPROVAL' } });
  });

  it('wait for a change of the setting that is being made', async () => {
    const { made, way } = await entry('OFF');
    let sending!: Promise<Outcome>;
    await prisma.$transaction(async (tx) => {
      await tx.organization.update({ where: { id: made.org.id }, data: { approvalScope: 'ENTRIES' } });
      sending = way.send(made.user.id, APP);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(messages()).toBe(0);
    });
    expect(await sending).toMatchObject({ httpStatus: 409, body: { code: 'APPROVAL_NEEDED' } });
  });
});

describe('an emergency send', () => {
  const urgent: SendAs = { by: 'APP', emergencyReason: 'Vessel loads tonight' };
  it('goes when the broker allows it, with its reason', async () => {
    const made = await setup('ENTRIES', true);
    const way = await entryWay('ADD')(made);
    expect(await way.send(made.user.id, urgent)).toMatchObject({ httpStatus: 202 });
    expect(await approvalsOf(way.id)).toMatchObject([{ kind: 'EMERGENCY', status: 'USED', note: 'Vessel loads tonight', requestedById: made.user.id, approverId: null, reviewedAt: null }]);
  });
  it('is refused when the broker does not allow it, and never cancels', async () => {
    const off = await setup('ENTRIES');
    expect(await (await entryWay('ADD')(off)).send(off.user.id, urgent)).toMatchObject({ httpStatus: 409, body: { code: 'EMERGENCY_NOT_ALLOWED' } });
    const on = await setup('ENTRIES', true);
    expect(await (await entryWay('DELETE')(on)).send(on.user.id, urgent)).toMatchObject({ httpStatus: 409, body: { code: 'EMERGENCY_NOT_ALLOWED' } });
    expect(messages()).toBe(0);
  });
});

describe('the services in front', () => {
  beforeEach(() => {
    vi.spyOn(entitlements, 'getOrgEntitlements').mockResolvedValue({ hasActiveTier: true, canFile: true, entryPricingSet: true, capabilities: ['ISF_FILING', 'ABI_ENTRY'] } as never);
  });

  it('say how it was sent: an ISF and an entry by key leave a request', async () => {
    const made = await setup('ALL');
    const isf = await makeIsf(made.org.id, made.user.id);
    expect(await submitFilingToCBP({ filingId: isf.id, orgId: made.org.id, userId: made.boss.id, sendAs: API, acknowledgeWarnings: true })).toMatchObject({ httpStatus: 409, body: { code: 'APPROVAL_NEEDED' } });
    const entry = await makeEntry(made.org.id, made.user.id, made.filerCode);
    expect(await sendAbiDocumentToCBP({ docId: entry.id, orgId: made.org.id, userId: made.boss.id, sendAs: API, acknowledgeWarnings: true })).toMatchObject({ httpStatus: 409, body: { code: 'APPROVAL_NEEDED' } });
    expect([await approvalsOf(isf.id), await approvalsOf(entry.id)]).toMatchObject([[{ status: 'REQUESTED' }], [{ status: 'REQUESTED' }]]);
  });

  it('refuse the legacy route, which cannot carry an approval', async () => {
    const made = await setup('ALL');
    await prisma.orgCbpConfig.update({ where: { orgId: made.org.id }, data: { gateway: 'CC' } });
    const out = [vi.spyOn(abiGateway, 'createDocument'), vi.spyOn(abiGateway, 'createABIDocument')];
    const isf = await makeIsf(made.org.id, made.user.id);
    const entry = await makeEntry(made.org.id, made.user.id, made.filerCode);
    expect(await submitFilingToCBP({ filingId: isf.id, orgId: made.org.id, userId: made.boss.id, sendAs: APP })).toMatchObject({ httpStatus: 409, body: { code: 'APPROVAL_LEGACY_ROUTE' } });
    expect(await sendAbiDocumentToCBP({ docId: entry.id, orgId: made.org.id, userId: made.boss.id, sendAs: APP })).toMatchObject({ httpStatus: 409, body: { code: 'APPROVAL_LEGACY_ROUTE' } });
    for (const spy of out) expect(spy).not.toHaveBeenCalled();
    expect(await prisma.filing.findUniqueOrThrow({ where: { id: isf.id } })).toMatchObject({ status: 'draft', pendingAction: null });
    expect((await prisma.abiDocument.findUniqueOrThrow({ where: { id: entry.id } })).status).toBe('DRAFT');
  });

  it('refuse to change or cancel an old ISF on the legacy route; a draft it never had can be thrown away', async () => {
    const made = await setup('ALL');
    await prisma.user.update({ where: { id: made.boss.id }, data: { role: 'owner', emailVerified: true } });
    const api = await serve({ '/filings': filings });
    const create = vi.spyOn(abiGateway, 'createDocument');
    const old = await makeIsf(made.org.id, made.user.id, { ccFilingId: 'cc1' });
    // CustomsCity can have a draft whose send broke off. Cancelled there also after the organization moved to the native one.
    expect(await api.call(made.boss.id, 'POST', `/filings/${old.id}/cancel`)).toMatchObject({ status: 409, body: { code: 'APPROVAL_LEGACY_ROUTE' } });
    await prisma.orgCbpConfig.update({ where: { orgId: made.org.id }, data: { gateway: 'CC' } });
    await prisma.filing.update({ where: { id: old.id }, data: { status: 'accepted' } });
    expect(await api.call(made.boss.id, 'POST', `/filings/${old.id}/amend`, { vesselName: 'NEW VESSEL' })).toMatchObject({ status: 409, body: { code: 'APPROVAL_LEGACY_ROUTE' } });
    expect(create).not.toHaveBeenCalled();
    expect(await prisma.filing.findUniqueOrThrow({ where: { id: old.id } })).toMatchObject({ status: 'accepted', vesselName: old.vesselName, pendingAction: null });
    const draft = await makeIsf(made.org.id, made.user.id);
    expect((await api.call(made.boss.id, 'POST', `/filings/${draft.id}/cancel`)).status).toBe(200);
    await api.stop();
  });
});

describe('a message about no filing', () => {
  const message = (over: object) => transmitNative({
    transport: cbpTransport, orgId: null, environment: 'CERT', application: 'CQ', entityType: 'manifest_query', entityId: randomUUID(), filerCode: 'S7P', buildWire: () => ['X'], ...over,
  } as never);
  it('must be a query, or a test message outside production', async () => {
    await expect(message({})).rejects.toThrow();
    await expect(message({ noClaim: 'query', application: 'AE' })).rejects.toThrow();
    await expect(message({ noClaim: 'certification', application: 'FRI', environment: 'PROD' })).rejects.toThrow();
    expect(messages()).toBe(0);
    expect((await message({ noClaim: 'query' })).status).toBe('SENT');
  });
});
