/** Asking for approval, approving, sending back, emergency sends and their review, over HTTP (docs/specs/filing-approval.md, rules 6 to 10). */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeAirBill, makeEntry, makeInbond, makeIsf, makeOrg } from '../../../__dbtests__/fixtures.js';
import { serve } from '../../../__dbtests__/http.js';
import { prisma } from '../../../config/database.js';
import { env } from '../../../config/env.js';
import { CAPABILITIES } from '../../../config/plans.js';
import abiDocuments from '../../../routes/abiDocuments.js';
import airManifest from '../../../routes/airManifest.js';
import approvals from '../../../routes/approvals.js';
import filings from '../../../routes/filings.js';
import inbond from '../../../routes/inbond.js';
import { abiGateway } from '../../abi/gateway.js';
import { sendAbiDocumentToCBP } from '../../abiWrite.js';
import { CbpTransportUnavailableError } from '../../cbp/guardedTransport.js';
import { transmitInbondEvent } from '../../cbp/nativeInbond.js';
import { cbpAirTransport, cbpTransport } from '../../cbp/transport.js';
import * as entitlements from '../../entitlements.js';
import { WHAT } from '../records.js';

let api: Awaited<ReturnType<typeof serve>>;
let sends: Array<ReturnType<typeof vi.spyOn>>;
beforeAll(async () => { api = await serve({ '/approvals': approvals, '/abi': abiDocuments, '/filings': filings, '/inbond': inbond, '/air': airManifest }); });
beforeEach(() => {
  sends = [vi.spyOn(cbpTransport, 'send'), vi.spyOn(cbpAirTransport, 'send')];
  for (const flag of ['APPROVALS', 'RELEASE_FIRST', 'INBOND_NATIVE', 'AIR_AMS_NATIVE'] as const) vi.spyOn(env, flag, 'get').mockReturnValue('all');
  vi.spyOn(entitlements, 'getOrgEntitlements').mockResolvedValue({ hasActiveTier: true, canFile: true, entryPricingSet: true, capabilities: Object.values(CAPABILITIES) } as never);
});
afterEach(() => { vi.restoreAllMocks(); });
afterAll(async () => { await api.stop(); await prisma.$disconnect(); });
const onFileIsf = { status: 'accepted', cbpState: 'ON_FILE', cbpTransactionId: 'ABC-12345678901', isfFilerCode: 'S7P' };
const messages = () => sends.reduce((n, s) => n + s.mock.calls.length, 0);

const person = (orgId: string, firstName: string, over: Record<string, unknown> = {}) => prisma.user.create({
  data: { orgId, email: `${randomUUID()}@example.test`, passwordHash: 'x', firstName, lastName: 'Member', role: 'operator', emailVerified: true, mfaEnabled: true, ...over } as never,
});
async function company(over: { approvalScope?: string; emergencySend?: boolean } = {}) {
  const { org, filerCode } = await makeOrg();
  await prisma.organization.update({ where: { id: org.id }, data: { approvalScope: 'ALL', emergencySend: true, ...over } });
  const [clerk, lee, ana] = [await person(org.id, 'Cleo'), await person(org.id, 'Lee'), await person(org.id, 'Ana')];
  const right = await prisma.filingApprover.create({ data: { orgId: org.id, userId: lee.id, isLicenceHolder: true } });
  await prisma.filingApprover.create({ data: { orgId: org.id, userId: ana.id } });
  return { orgId: org.id, filerCode, clerk, lee, ana, right };
}
type Company = Awaited<ReturnType<typeof company>>;

/** With the importer confirmed, as the wizard saves it: the app sends no other. */
const entry = async (c: Company, over: Record<string, unknown> = {}) => {
  const { id, payload } = await makeEntry(c.orgId, c.clerk.id, c.filerCode, over);
  await prisma.abiDocument.update({ where: { id }, data: { payload: { ...(payload as object), ior: { ...(payload as { ior: object }).ior, usIorAttested: true } } as never } });
  return id;
};
const sendEntry = (userId: string, id: string, body: object = {}) => api.call(userId, 'POST', `/abi/${id}/send`, { acknowledgeWarnings: true, ...body });
const rowsOf = (entityId: string) => prisma.filingApproval.findMany({ where: { entityId }, orderBy: { requestedAt: 'asc' } });
const ask = async (c: Company, id: string) => {
  expect(await sendEntry(c.clerk.id, id, { askApproval: true })).toMatchObject({ status: 409, body: { code: 'APPROVAL_REQUESTED' } });
  return (await rowsOf(id)).at(-1)!.id;
};
const decide = (userId: string, id: string, what: 'approve' | 'send-back' | 'review', body: object = {}) => api.call(userId, 'POST', `/approvals/requests/${id}/${what}`, body);
const queue = async (userId: string) => (await api.call(userId, 'GET', '/approvals/queue')).body.data as Array<{ id: string; label: string; status: string; kind: string; linkUrl: string }>;
const noticesOf = (orgId: string, type: string) => prisma.notification.findMany({ where: { orgId, type }, select: { userId: true, title: true, message: true, linkUrl: true } });
const audited = (orgId: string) => prisma.auditLog.findMany({ where: { orgId, action: { startsWith: 'approvals.' } }, orderBy: { createdAt: 'asc' } });

describe('asking for approval', () => {
  const ways: Array<[string, string, (c: Company) => Promise<[path: string, body?: object]>]> = [
    ['an entry', 'SEND', async (c) => [`/abi/${await entry(c)}/send`]],
    ['a release', 'RELEASE', async (c) => [`/abi/${await entry(c)}/release`]],
    ['a changed entry', 'CORRECT', async (c) => [`/abi/${await entry(c, { status: 'ACCEPTED', cbpState: 'ON_FILE', entrySummaryStatus: 'ACCEPTED' })}/cbp-action`, { action: 'REPLACE' }]],
    ['an ISF', 'SEND', async (c) => [`/filings/${(await makeIsf(c.orgId, c.clerk.id)).id}/submit`]],
    ['an ISF deletion', 'CANCEL', async (c) => [`/filings/${(await makeIsf(c.orgId, c.clerk.id, onFileIsf)).id}/cancel`]],
    ['an in-bond', 'SEND', async (c) => [`/inbond/${(await makeInbond(c.orgId, c.clerk.id)).id}/transmit`]],
    ['an air waybill', 'SEND', async (c) => [`/air/${(await makeAirBill(c.orgId, c.clerk.id)).id}/send`, { action: 'FRI' }]],
  ];
  it.each(ways)('for %s sends nothing, puts it in the queue and tells the approvers', async (_name, action, make) => {
    const c = await company();
    const [path, body] = await make(c);
    const res = await api.call(c.clerk.id, 'POST', path, { acknowledgeWarnings: true, ...body, askApproval: true });
    expect(res).toMatchObject({ status: 409, body: { code: 'APPROVAL_REQUESTED' } });
    expect(messages()).toBe(0);
    expect(await prisma.cbpTransmission.count({ where: { orgId: c.orgId } })).toBe(0);
    const [waiting, ...rest] = await queue(c.lee.id);
    expect(rest).toEqual([]);
    expect(waiting).toMatchObject({ action, status: 'REQUESTED', requestedByName: 'Cleo Member' });
    const told = await noticesOf(c.orgId, 'approval_needed');
    expect(told.map((n) => n.userId).sort()).toEqual([c.lee.id, c.ana.id].sort());
    expect(told[0]).toMatchObject({ title: `${WHAT[action].of(waiting.label)} needs your approval`, linkUrl: waiting.linkUrl });
    expect(await audited(c.orgId)).toMatchObject([{ action: 'approvals.requested', userId: c.clerk.id }]);
  });

  it.each(ways)('for %s sends nothing when it needs none', async (_name, _action, make) => {
    const c = await company({ approvalScope: 'OFF' });
    const [path, body] = await make(c);
    expect(await api.call(c.clerk.id, 'POST', path, { acknowledgeWarnings: true, ...body, askApproval: true })).toMatchObject({ status: 409, body: { code: 'APPROVAL_NOT_NEEDED' } });
    expect(messages()).toBe(0);
    expect(await queue(c.lee.id)).toEqual([]);
  });

  it('keeps the proposed changes of an ISF, which are not on the ISF yet', async () => {
    const c = await company();
    const { id, vesselName } = await makeIsf(c.orgId, c.clerk.id, onFileIsf);
    expect(await api.call(c.clerk.id, 'POST', `/filings/${id}/amend`, { vesselName: 'NEW VESSEL', acknowledgeWarnings: true, askApproval: true })).toMatchObject({ status: 409, body: { code: 'APPROVAL_REQUESTED' } });
    const [{ id: requestId }] = await rowsOf(id);
    expect((await api.call(c.lee.id, 'GET', `/approvals/requests/${requestId}`)).body).toMatchObject({ content: { filing: { vesselName }, edits: { vesselName: 'NEW VESSEL' } } });
    expect(await prisma.filing.findUniqueOrThrow({ where: { id } })).toMatchObject({ vesselName, pendingAction: null });
  });

  it('shows an approver the correction next to what CBP holds, and sends it from there once approved', async () => {
    const c = await company();
    const { id, version, vesselName } = await makeIsf(c.orgId, c.clerk.id, onFileIsf);
    const typed = { vesselName: 'NEW VESSEL', estimatedArrival: '2026-09-15', commodities: [{ htsCode: '8507600030', countryOfOrigin: 'CN', description: 'Batteries' }], version };
    const correct = (edits: object) => api.call(c.clerk.id, 'POST', `/filings/${id}/amend`, { ...edits, version, acknowledgeWarnings: true });
    expect(await correct({ ...typed, askApproval: true })).toMatchObject({ status: 409, body: { code: 'APPROVAL_REQUESTED' } });
    const [row] = (await api.call(c.lee.id, 'GET', `/approvals/history/${id}`)).body.data;
    expect(row.proposed).toMatchObject({ edits: { vesselName: 'NEW VESSEL' }, held: { filingType: 'ISF-10', vesselName } });
    expect(await decide(c.lee.id, row.id, 'approve')).toMatchObject({ status: 200 });
    // The approval is for these edits: they come back from the history as they were typed.
    expect(await correct({ ...row.proposed.edits, vesselName: 'OTHER', commodities: [] })).toMatchObject({ status: expect.not.stringMatching('200') });
    expect((await correct(row.proposed.edits)).status).toBeLessThan(300);
    expect((await prisma.filing.findUniqueOrThrow({ where: { id } })).pendingAction).toBe('REPLACE');
    expect((await api.call(c.lee.id, 'GET', `/approvals/history/${id}`)).body.data[0]).toMatchObject({ status: 'USED', proposed: null });
  });

  it('never sends over the legacy route, and never throws a draft away', async () => {
    const c = await company({ approvalScope: 'OFF' });
    await prisma.orgCbpConfig.updateMany({ where: { orgId: c.orgId }, data: { gateway: 'CC' } });
    const out = [vi.spyOn(abiGateway, 'createDocument'), vi.spyOn(abiGateway, 'createABIDocument'), vi.spyOn(abiGateway, 'sendDocument')];
    const isf = await makeIsf(c.orgId, c.clerk.id);
    const held = await makeIsf(c.orgId, c.clerk.id, { status: 'accepted', ccFilingId: 'cc-1' });
    const none = { status: 409, body: { code: 'APPROVAL_NOT_NEEDED' } };
    expect(await sendEntry(c.clerk.id, await entry(c), { askApproval: true })).toMatchObject(none);
    expect(await api.call(c.clerk.id, 'POST', `/filings/${isf.id}/submit`, { askApproval: true })).toMatchObject(none);
    expect(await api.call(c.clerk.id, 'POST', `/filings/${isf.id}/cancel`, { askApproval: true })).toMatchObject(none);
    expect(await api.call(c.clerk.id, 'POST', `/filings/${held.id}/amend`, { vesselName: 'X', askApproval: true })).toMatchObject(none);
    out.forEach((call) => expect(call).not.toHaveBeenCalled());
    expect(await prisma.filing.findUniqueOrThrow({ where: { id: isf.id } })).toMatchObject({ status: 'draft' });
  });

  it('sends no question to CBP about an air waybill either', async () => {
    const c = await company();
    const { id } = await makeAirBill(c.orgId, c.clerk.id, { status: 'ON_FILE', aceRecord: true });
    expect(await api.call(c.clerk.id, 'POST', `/air/${id}/send`, { action: 'FSQ', askApproval: true })).toMatchObject({ status: 409, body: { code: 'APPROVAL_NOT_NEEDED' } });
    expect(messages()).toBe(0);
  });

  it.each([['the text "false"', 'false'], ['zero', 0], ['null', null]])('is also what %s means: a mistake does not send', async (_what, askApproval) => {
    const c = await company();
    expect(await sendEntry(c.lee.id, await entry(c), { askApproval })).toMatchObject({ status: 409, body: { code: 'APPROVAL_REQUESTED' } });
    expect(messages()).toBe(0);
  });

  it('twice makes one request and one notice each, and says when it is approved already', async () => {
    const c = await company();
    const id = await entry(c);
    const request = await ask(c, id);
    expect(await ask(c, id)).toBe(request);
    expect(await noticesOf(c.orgId, 'approval_needed')).toHaveLength(2);
    await decide(c.lee.id, request, 'approve');
    expect(await sendEntry(c.clerk.id, id, { askApproval: true })).toMatchObject({ status: 409, body: { code: 'ALREADY_APPROVED' } });
    expect(await rowsOf(id)).toMatchObject([{ status: 'APPROVED' }]);
  });
});

describe('an approver', () => {
  it('approves: the person who asked is told and can send it, once', async () => {
    const c = await company();
    const id = await entry(c);
    const request = await ask(c, id);
    expect(await decide(c.ana.id, request, 'approve')).toMatchObject({ status: 200, body: { status: 'APPROVED', decidedByName: 'Ana Member' } });
    expect(messages()).toBe(0);
    expect(await noticesOf(c.orgId, 'approval_given')).toMatchObject([{ userId: c.clerk.id, title: expect.stringContaining('is approved'), linkUrl: `/abi-documents/${id}` }]);
    expect((await audited(c.orgId)).at(-1)).toMatchObject({ action: 'approvals.approved', userId: c.ana.id, entityId: id });
    expect((await sendEntry(c.clerk.id, id)).status).toBe(200);
    expect(messages()).toBe(1);
    expect(await queue(c.lee.id)).toEqual([]);
    expect((await api.call(c.clerk.id, 'GET', `/approvals/history/${id}`)).body.data).toMatchObject([{ status: 'USED', decidedByName: 'Ana Member' }]);
  });

  it('sends it back with a note; asked again with the same data it is a new request', async () => {
    const c = await company();
    const id = await entry(c);
    const request = await ask(c, id);
    expect(await decide(c.lee.id, request, 'send-back')).toMatchObject({ status: 400, body: { code: 'NOTE_NEEDED' } });
    expect((await decide(c.lee.id, request, 'send-back', { note: 'Check the value of line 1' })).status).toBe(200);
    expect(await noticesOf(c.orgId, 'approval_returned')).toMatchObject([{ userId: c.clerk.id, message: 'Lee Member: Check the value of line 1' }]);
    expect(await queue(c.clerk.id)).toMatchObject([{ id: request, status: 'RETURNED' }]);
    expect(await sendEntry(c.clerk.id, id)).toMatchObject({ status: 409, body: { code: 'APPROVAL_NEEDED' } });
    const again = await ask(c, id);
    expect(again).not.toBe(request);
    expect(await queue(c.lee.id)).toMatchObject([{ id: again, status: 'REQUESTED' }]);
  });

  it('takes back an approval nobody used, and not one that was used', async () => {
    const c = await company();
    const id = await entry(c);
    const request = await ask(c, id);
    await decide(c.ana.id, request, 'approve');
    expect((await decide(c.lee.id, request, 'send-back', { note: 'Not this one yet' })).status).toBe(200);
    expect((await sendEntry(c.clerk.id, id)).status).toBe(409);
    const next = await ask(c, id);
    await decide(c.ana.id, next, 'approve');
    expect((await sendEntry(c.clerk.id, id)).status).toBe(200);
    expect(await decide(c.lee.id, next, 'send-back', { note: 'Too late now' })).toMatchObject({ status: 409, body: { code: 'ALREADY_DECIDED' } });
  });

  it('is somebody with a live right: nobody else decides, also not from another company', async () => {
    const [c, other] = [await company(), await company()];
    const id = await entry(c);
    const request = await ask(c, id);
    for (const [who, status] of [[c.clerk.id, 403], [other.lee.id, 404]] as const) {
      expect((await decide(who, request, 'approve')).status).toBe(status);
      expect((await decide(who, request, 'send-back', { note: 'I say no' })).status).toBe(status);
    }
    expect((await api.call(other.lee.id, 'GET', `/approvals/requests/${request}`)).status).toBe(404);
    expect((await api.call(other.lee.id, 'GET', `/approvals/history/${id}`)).body.data).toEqual([]);
    expect(await queue(other.lee.id)).toEqual([]);
    await prisma.filingApprover.updateMany({ where: { userId: c.lee.id }, data: { endedAt: new Date() } });
    expect((await decide(c.lee.id, request, 'approve')).status).toBe(403);
    expect(await rowsOf(id)).toMatchObject([{ status: 'REQUESTED' }]);
  });

  it('cannot decide what was asked for before the setting changed, or a deleted draft', async () => {
    const c = await company();
    const [first, second] = [await entry(c), await entry(c)];
    const [old, gone] = [await ask(c, first), await ask(c, second)];
    await prisma.abiDocument.delete({ where: { id: second } });
    expect((await decide(c.lee.id, gone, 'approve')).status).toBe(404);
    expect(await queue(c.lee.id)).toMatchObject([{ id: old }]);
    await prisma.organization.update({ where: { id: c.orgId }, data: { approvalScopeSince: new Date() } });
    expect(await decide(c.lee.id, old, 'approve')).toMatchObject({ status: 409, body: { code: 'ALREADY_DECIDED' } });
    expect(await queue(c.lee.id)).toEqual([]);
  });

  it('and another at the same moment: one of them decides', async () => {
    const c = await company();
    for (let round = 0; round < 5; round++) {
      const id = await entry(c);
      const request = await ask(c, id);
      const both = await Promise.all([decide(c.lee.id, request, 'approve'), decide(c.ana.id, request, 'approve')]);
      expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    }
  });

  it('taking it back while it is sent: sent with the approval, or not sent at all', async () => {
    const c = await company();
    for (let round = 0; round < 8; round++) {
      const id = await entry(c);
      const request = await ask(c, id);
      await decide(c.lee.id, request, 'approve');
      const before = messages();
      const [sent, back] = await Promise.all([sendEntry(c.clerk.id, id), decide(c.ana.id, request, 'send-back', { note: 'Wait, not yet' })]);
      expect([[200, 409], [409, 200]]).toContainEqual([sent.status, back.status]);
      expect(messages() - before).toBe(sent.status === 200 ? 1 : 0);
      expect((await rowsOf(id))[0].status).toBe(sent.status === 200 ? 'USED' : 'RETURNED');
    }
  });
});

describe('the reason for a second entry on a bill', () => {
  const REASON = 'Split shipment, second entry';
  async function second(c: Company) {
    const live = await makeEntry(c.orgId, c.clerk.id, c.filerCode, { status: 'ACCEPTED', cbpState: 'ON_FILE' });
    const id = await entry(c);
    await prisma.abiDocument.update({ where: { id }, data: { payload: { ...((await prisma.abiDocument.findUniqueOrThrow({ where: { id } })).payload as object), manifest: (live.payload as { manifest: unknown }).manifest } as never } });
    return id;
  }

  it('is typed when approval is asked for, not again at the send', async () => {
    const c = await company();
    const id = await second(c);
    expect(await sendEntry(c.clerk.id, id, { askApproval: true })).toMatchObject({ status: 409, body: { code: 'SAME_BILL_LIVE' } });
    expect(await sendEntry(c.clerk.id, id, { askApproval: true, duplicateReason: REASON })).toMatchObject({ body: { code: 'APPROVAL_REQUESTED' } });
    // Not approved yet: the reason does not count for a send.
    expect(await sendEntry(c.clerk.id, id)).toMatchObject({ status: 409, body: { code: 'SAME_BILL_LIVE' } });
    await decide(c.lee.id, (await rowsOf(id))[0].id, 'approve');
    expect((await sendEntry(c.clerk.id, id)).status).toBe(200);
    expect(await prisma.auditLog.findFirst({ where: { entityId: id, action: 'entry.native_add' } })).toMatchObject({ newValue: { sameBill: { reason: REASON } } });
  });

  it('does not cover another entry for the bill that came later', async () => {
    const c = await company();
    const id = await second(c);
    await sendEntry(c.clerk.id, id, { askApproval: true, duplicateReason: REASON });
    await decide(c.lee.id, (await rowsOf(id))[0].id, 'approve');
    const { payload } = await prisma.abiDocument.findUniqueOrThrow({ where: { id } });
    const third = await makeEntry(c.orgId, c.clerk.id, c.filerCode, { status: 'ACCEPTED', cbpState: 'ON_FILE' });
    await prisma.abiDocument.update({ where: { id: third.id }, data: { payload: { ...(third.payload as object), manifest: (payload as { manifest: unknown }).manifest } as never } });
    for (const who of [c.clerk.id, c.lee.id]) expect(await sendEntry(who, id)).toMatchObject({ status: 409, body: { code: 'SAME_BILL_LIVE' } });
    expect(await sendEntry(c.clerk.id, id, { duplicateReason: REASON })).toMatchObject({ status: 409, body: { code: 'APPROVAL_NEW_WARNING' } });
    expect(messages()).toBe(0);
  });
});

describe('an emergency send', () => {
  const urgent = { emergencyReason: 'Vessel loads tonight' };

  it('goes, tells every approver at once, and waits for a review by one of them', async () => {
    const c = await company();
    const id = await entry(c);
    expect((await sendEntry(c.clerk.id, id, urgent)).status).toBe(200);
    expect(messages()).toBe(1);
    const told = await noticesOf(c.orgId, 'approval_emergency');
    expect(told.map((n) => n.userId).sort()).toEqual([c.lee.id, c.ana.id].sort());
    expect(told[0].message).toContain('Vessel loads tonight');
    const [waiting] = await queue(c.lee.id);
    expect(waiting).toMatchObject({ kind: 'EMERGENCY', status: 'USED', note: 'Vessel loads tonight' });
    expect((await decide(c.clerk.id, waiting.id, 'review')).status).toBe(403);
    expect(await decide(c.lee.id, waiting.id, 'review')).toMatchObject({ status: 200, body: { reviewedByName: 'Lee Member' } });
    expect((await decide(c.ana.id, waiting.id, 'review')).status).toBe(409);
    expect(await queue(c.lee.id)).toEqual([]);
    expect((await audited(c.orgId)).at(-1)).toMatchObject({ action: 'approvals.emergency_reviewed', userId: c.lee.id });
  });

  it('is not reviewed by whoever sent it, also when they became an approver', async () => {
    const c = await company();
    const id = await entry(c);
    await sendEntry(c.clerk.id, id, urgent);
    await prisma.filingApprover.create({ data: { orgId: c.orgId, userId: c.clerk.id } });
    expect(await decide(c.clerk.id, (await rowsOf(id))[0].id, 'review')).toMatchObject({ status: 403, body: { code: 'OWN_EMERGENCY' } });
  });

  it('needs the licence holder to have allowed it, and more than a tick as reason', async () => {
    const [c, strict] = [await company(), await company({ emergencySend: false })];
    expect(await sendEntry(c.clerk.id, await entry(c), { emergencyReason: 'ok' })).toMatchObject({ status: 409, body: { code: 'EMERGENCY_REASON' } });
    expect(await sendEntry(strict.clerk.id, await entry(strict), urgent)).toMatchObject({ status: 409, body: { code: 'EMERGENCY_NOT_ALLOWED' } });
    expect(messages()).toBe(0);
    expect(await noticesOf(strict.orgId, 'approval_emergency')).toEqual([]);
  });

  it('asked for together with approval only asks', async () => {
    const c = await company();
    expect(await sendEntry(c.clerk.id, await entry(c), { ...urgent, askApproval: true })).toMatchObject({ status: 409, body: { code: 'APPROVAL_REQUESTED' } });
    expect(messages()).toBe(0);
  });

  it('is not sent when the approvers cannot be told', async () => {
    const c = await company();
    const id = await entry(c);
    await prisma.$executeRawUnsafe(`CREATE FUNCTION no_emergency() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.type = 'approval_emergency' THEN RAISE EXCEPTION 'no notices'; END IF; RETURN NEW; END $$`);
    await prisma.$executeRawUnsafe('CREATE TRIGGER no_emergency BEFORE INSERT ON notifications FOR EACH ROW EXECUTE FUNCTION no_emergency()');
    try {
      expect((await sendEntry(c.clerk.id, id, urgent)).status).toBe(500);
    } finally {
      await prisma.$executeRawUnsafe('DROP TRIGGER no_emergency ON notifications');
      await prisma.$executeRawUnsafe('DROP FUNCTION no_emergency()');
    }
    expect(messages()).toBe(0);
    expect(await rowsOf(id)).toEqual([]);
  });
});

describe('people at the same moment', () => {
  it('asking while an approver sends it: no request is left on a filing that went', async () => {
    const c = await company();
    for (let round = 0; round < 10; round++) {
      const id = await entry(c);
      const [, sent] = await Promise.all([sendEntry(c.clerk.id, id, { askApproval: true }), sendEntry(c.lee.id, id)]);
      expect(sent.status).toBe(200);
      expect((await rowsOf(id)).filter((r) => ['REQUESTED', 'APPROVED'].includes(r.status))).toEqual([]);
    }
  });

  it.each(['approve', 'send-back'] as const)('a release that is sent while another approver answers with %s: nobody gets an error', async (what) => {
    const c = await company();
    for (let round = 0; round < 8; round++) {
      const id = await entry(c);
      const release = (userId: string, body: object = {}) => api.call(userId, 'POST', `/abi/${id}/release`, { acknowledgeWarnings: true, ...body });
      await release(c.clerk.id, { askApproval: true });
      const request = (await rowsOf(id))[0].id;
      const [sent, answer] = await Promise.all([release(c.lee.id), decide(c.ana.id, request, what, { note: 'Wait, not yet' })]);
      expect(sent.status).toBeLessThan(300);
      expect([200, 409]).toContain(answer.status);
    }
  });
});

describe('the reason typed for what was approved', () => {
  it('is not used for other content: an approver, and an emergency send, are asked for it', async () => {
    const c = await company();
    const live = await makeEntry(c.orgId, c.clerk.id, c.filerCode, { status: 'ACCEPTED', cbpState: 'ON_FILE' });
    const id = await entry(c);
    const { payload } = await prisma.abiDocument.findUniqueOrThrow({ where: { id } });
    const changed = { ...(payload as object), manifest: structuredClone((live.payload as { manifest: unknown }).manifest) as Array<{ invoices: Array<{ items: Array<{ values: { totalValueOfGoods: number } }> }> }> };
    await prisma.abiDocument.update({ where: { id }, data: { payload: changed as never } });
    await sendEntry(c.clerk.id, id, { askApproval: true, duplicateReason: 'Split shipment' });
    await decide(c.lee.id, (await rowsOf(id))[0].id, 'approve');
    changed.manifest[0].invoices[0].items[0].values.totalValueOfGoods += 1000;
    await prisma.abiDocument.update({ where: { id }, data: { payload: changed as never } });
    const why = { status: 409, body: { code: 'SAME_BILL_LIVE' } };
    expect(await sendEntry(c.lee.id, id)).toMatchObject(why);
    expect(await sendEntry(c.clerk.id, id, { emergencyReason: 'Vessel loads tonight' })).toMatchObject(why);
    expect(await sendEntry(c.clerk.id, id, { askApproval: true })).toMatchObject(why);
    expect(messages()).toBe(0);
    expect((await sendEntry(c.lee.id, id, { duplicateReason: 'Still split' })).status).toBe(200);
  });
});

describe('a request about something that was changed since', () => {
  const kinds: Array<[string, (c: Company) => Promise<{ id: string; path: string; change: () => Promise<unknown> }>]> = [
    ['an entry', async (c) => { const id = await entry(c); return { id, path: `/abi/${id}/send`, change: () => prisma.$executeRaw`UPDATE abi_documents SET payload = jsonb_set(payload, '{firms}', '"X999"') WHERE id = ${id}::uuid` }; }],
    ['an ISF', async (c) => { const { id } = await makeIsf(c.orgId, c.clerk.id); return { id, path: `/filings/${id}/submit`, change: () => prisma.filing.update({ where: { id }, data: { importerName: 'Somebody Else' } }) }; }],
    ['an in-bond', async (c) => { const { id } = await makeInbond(c.orgId, c.clerk.id); return { id, path: `/inbond/${id}/transmit`, change: () => prisma.$executeRaw`UPDATE inbond_filings SET payload = payload || '{"note":"x"}' WHERE id = ${id}::uuid` }; }],
  ];
  it.each(kinds)('%s: the page says so and nobody can approve it', async (_name, make) => {
    const c = await company();
    const { id, path, change } = await make(c);
    await api.call(c.clerk.id, 'POST', path, { acknowledgeWarnings: true, askApproval: true });
    const shown = async () => (await api.call(c.lee.id, 'GET', `/approvals/history/${id}`)).body.data[0];
    expect(await shown()).toMatchObject({ status: 'REQUESTED', problem: null });
    await change();
    expect(await shown()).toMatchObject({ problem: 'CHANGED' });
    expect(await decide(c.lee.id, (await shown()).id, 'approve')).toMatchObject({ status: 409, body: { code: 'CHANGED_SINCE' } });
  });

  it('or approved by somebody who no longer may', async () => {
    const c = await company();
    const id = await entry(c);
    await decide(c.ana.id, await ask(c, id), 'approve');
    await prisma.user.update({ where: { id: c.ana.id }, data: { mfaEnabled: false } });
    expect((await api.call(c.lee.id, 'GET', `/approvals/history/${id}`)).body.data[0]).toMatchObject({ status: 'APPROVED', problem: 'APPROVER_GONE' });
  });
});

describe('notices', () => {
  it('about one company never reach somebody who left it, and a deleted account does not block the answer', async () => {
    const [c, other] = [await company(), await company()];
    const [first, second] = [await ask(c, await entry(c)), await ask(c, await entry(c))];
    await prisma.user.update({ where: { id: c.clerk.id }, data: { orgId: other.orgId } });
    expect((await decide(c.lee.id, first, 'approve')).status).toBe(200);
    await prisma.filingApproval.update({ where: { id: second }, data: { requestedById: randomUUID() } });
    expect((await decide(c.lee.id, second, 'send-back', { note: 'Check the value' })).status).toBe(200);
    expect(await prisma.notification.count({ where: { type: { in: ['approval_given', 'approval_returned'] }, orgId: c.orgId } })).toBe(0);
  });

  it('of a request by key reach its creator too, who may be the only approver', async () => {
    const c = await company();
    await sendAbiDocumentToCBP({ docId: await entry(c), orgId: c.orgId, userId: c.lee.id, acknowledgeWarnings: true, sendAs: { by: 'API' } });
    expect((await noticesOf(c.orgId, 'approval_needed')).map((n) => n.userId)).toContain(c.lee.id);
  });

  it('say that it is a deletion', async () => {
    const c = await company();
    const id = await entry(c, { status: 'ACCEPTED', cbpState: 'ON_FILE', entrySummaryStatus: 'ACCEPTED' });
    await api.call(c.clerk.id, 'POST', `/abi/${id}/cbp-action`, { action: 'DELETE', acknowledgeWarnings: true, askApproval: true });
    expect((await noticesOf(c.orgId, 'approval_needed'))[0]).toMatchObject({ title: expect.stringMatching(/^The deletion of Entry .* needs your approval$/), message: expect.stringContaining('delete it at CBP') });
    await decide(c.lee.id, (await rowsOf(id))[0].id, 'approve');
    expect((await noticesOf(c.orgId, 'approval_given'))[0].title).toMatch(/^The deletion of Entry .* is approved$/);
  });
});

describe('the queue', () => {
  it('lets go of a request that the person who asked, or an approver, withdraws', async () => {
    const c = await company();
    const outsider = await person(c.orgId, 'Oz');
    const [id, second] = [await entry(c), await entry(c)];
    const [mine, theirs] = [await ask(c, id), await ask(c, second)];
    expect((await api.call(outsider.id, 'POST', `/approvals/requests/${mine}/withdraw`)).status).toBe(403);
    expect((await api.call(c.clerk.id, 'POST', `/approvals/requests/${mine}/withdraw`)).status).toBe(200);
    await decide(c.lee.id, theirs, 'send-back', { note: 'Not needed any more' });
    expect((await api.call(c.ana.id, 'POST', `/approvals/requests/${theirs}/withdraw`)).status).toBe(200);
    // The history says who, not only that it ended.
    expect((await prisma.filingApproval.findUniqueOrThrow({ where: { id: mine } })).endedWhy).toMatch(/^Withdrawn by \S.*\.$/);
    expect(await queue(c.lee.id)).toEqual([]);
    expect(await decide(c.lee.id, mine, 'approve')).toMatchObject({ status: 409, body: { code: 'ALREADY_DECIDED' } });
    expect(await ask(c, id)).not.toBe(mine);
  });

  it('names the entry as people write it, and its importer', async () => {
    const c = await company();
    await ask(c, await entry(c));
    expect(await queue(c.lee.id)).toMatchObject([{ label: expect.stringMatching(/^Entry \w{3}-\d{7}-\d$/), importer: 'SIGMA TECHNOLOGY PARTNERS LLC' }]);
  });

  it('says when an emergency send never left', async () => {
    const c = await company();
    sends[0].mockRejectedValueOnce(new CbpTransportUnavailableError('no connection'));
    expect((await sendEntry(c.clerk.id, await entry(c), { emergencyReason: 'Vessel loads tonight' })).status).toBe(502);
    expect(await queue(c.lee.id)).toMatchObject([{ kind: 'EMERGENCY', outcome: 'FAILED' }]);
  });

  it('says when an approver sent it and it never left', async () => {
    const c = await company();
    const id = await entry(c);
    sends[0].mockRejectedValueOnce(new CbpTransportUnavailableError('no connection'));
    expect((await sendEntry(c.lee.id, id)).status).toBe(502);
    expect((await api.call(c.clerk.id, 'GET', `/approvals/history/${id}`)).body.data).toMatchObject([{ kind: 'OWN_SEND', outcome: 'FAILED' }]);
  });

  it('says what no longer counts', async () => {
    const c = await company();
    const id = await entry(c);
    await ask(c, id);
    const { payload } = await prisma.abiDocument.findUniqueOrThrow({ where: { id } });
    await prisma.abiDocument.update({ where: { id }, data: { payload: { ...(payload as object), note: 'x' } } });
    expect(await queue(c.lee.id)).toMatchObject([{ status: 'REQUESTED', problem: 'CHANGED' }]);
  });

  it('has the events of an in-bond in its history', async () => {
    const c = await company();
    const filing = await makeInbond(c.orgId, c.clerk.id, { status: 'AUTHORIZED', cbpState: 'ON_FILE', filerCode: c.filerCode });
    const event = await prisma.inbondEvent.create({ data: { filingId: filing.id, action: '1', payload: {}, wireText: 'WP10', occurredAt: new Date() } });
    await transmitInbondEvent({ filingId: filing.id, eventId: event.id, orgId: c.orgId, userId: c.clerk.id, isPlatformAdmin: true, sendAs: { by: 'APP', ask: true } });
    expect((await api.call(c.lee.id, 'GET', `/approvals/history/${filing.id}`)).body.data).toMatchObject([{ action: 'EVENT', status: 'REQUESTED' }]);
  });
});

describe('what the approver has on the screen', () => {
  it('is what is approved: not a newer version asked for meanwhile', async () => {
    const c = await company();
    const id = await entry(c);
    const { version, payload } = await prisma.abiDocument.findUniqueOrThrow({ where: { id } });
    await prisma.abiDocument.update({ where: { id }, data: { payload: { ...(payload as object), iorName: 'Somebody else' } } });
    const request = await ask(c, id);
    expect(await decide(c.lee.id, request, 'approve', { version })).toMatchObject({ status: 409, body: { code: 'STALE_VERSION' } });
    expect((await decide(c.lee.id, request, 'approve', { version: version + 1 })).status).toBe(200);
  });
});

describe('an approval over time', () => {
  it('still counts when the ISF became late meanwhile', async () => {
    const c = await company();
    const { id } = await makeIsf(c.orgId, c.clerk.id, { filingDeadline: new Date(Date.now() + 60_000) });
    const send = (body: object = {}) => api.call(c.clerk.id, 'POST', `/filings/${id}/submit`, { acknowledgeWarnings: true, ...body });
    expect(await send({ askApproval: true })).toMatchObject({ body: { code: 'APPROVAL_REQUESTED' } });
    const [row] = await rowsOf(id);
    expect((await decide(c.lee.id, row.id, 'approve')).status).toBe(200);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 30 * 60_000 });
    try { expect((await send()).status).toBeLessThan(300); } finally { vi.useRealTimers(); }
    expect(messages()).toBe(1);
  });

  it('to delete it ends when a correction is sent', async () => {
    const c = await company();
    const { id, version } = await makeIsf(c.orgId, c.clerk.id, onFileIsf);
    expect(await api.call(c.clerk.id, 'POST', `/filings/${id}/cancel`, { reason: 'Not shipped', askApproval: true })).toMatchObject({ body: { code: 'APPROVAL_REQUESTED' } });
    expect((await decide(c.lee.id, (await rowsOf(id))[0].id, 'approve')).status).toBe(200);
    expect((await api.call(c.lee.id, 'POST', `/filings/${id}/amend`, { vesselName: 'NEW VESSEL', version, acknowledgeWarnings: true })).status).toBeLessThan(300);
    expect((await rowsOf(id))[0]).toMatchObject({ action: 'CANCEL', status: 'CANCELLED', endedWhy: 'A correction was sent since.' });
  });
});

describe('asking in other ways', () => {
  it('one of several is never an own approval, also when it is sent alone after a question', async () => {
    const c = await company();
    const { id: isf } = await makeIsf(c.orgId, c.clerk.id);
    expect(await api.call(c.lee.id, 'POST', `/filings/${isf}/submit`, { acknowledgeWarnings: true, several: true })).toMatchObject({ status: 409, body: { code: 'APPROVAL_NEEDED' } });
    expect(messages()).toBe(0);
  });

  it('in bulk says which filings need approval, and asks for them when told to', async () => {
    const c = await company();
    const { id, version } = await makeIsf(c.orgId, c.clerk.id);
    const bulk = async (more: object) => (await api.call(c.clerk.id, 'POST', '/filings/bulk-submit', { filingIds: [id], versions: { [id]: version }, ...more })).body.results;
    expect(await bulk({})).toMatchObject([{ success: false, code: 'APPROVAL_NEEDED' }]);
    expect(await queue(c.lee.id)).toEqual([]);
    expect(await bulk({ askApproval: true })).toMatchObject([{ success: false, code: 'APPROVAL_REQUESTED' }]);
    expect(await queue(c.lee.id)).toMatchObject([{ status: 'REQUESTED' }]);
    expect(messages()).toBe(0);
  });

  it('in bulk or by key also only asks', async () => {
    const c = await company({ approvalScope: 'OFF' });
    const { id, version } = await makeIsf(c.orgId, c.clerk.id);
    const bulk = await api.call(c.clerk.id, 'POST', '/filings/bulk-submit', { filingIds: [id], versions: { [id]: version }, askApproval: true });
    expect(bulk.text).toContain('does not need approval');
    expect(await sendAbiDocumentToCBP({ docId: await entry(c), orgId: c.orgId, userId: c.clerk.id, acknowledgeWarnings: true, sendAs: { by: 'API', ask: true } })).toMatchObject({ httpStatus: 409, body: { code: 'APPROVAL_NOT_NEEDED' } });
    expect(messages()).toBe(0);
  });

  it('about an entry that was sent already is not answered as a success', async () => {
    const c = await company();
    const id = await entry(c);
    await sendEntry(c.lee.id, id);
    expect(await sendEntry(c.clerk.id, id, { askApproval: true })).toMatchObject({ status: 409, body: { code: 'APPROVAL_NOT_NEEDED' } });
  });

  it('by key again after an approver sent it and CBP refused it is a new request, not the old note', async () => {
    const c = await company();
    const id = await entry(c);
    await decide(c.lee.id, await ask(c, id), 'send-back', { note: 'I will send it myself' });
    const { status, cbpState, entrySummaryStatus, pendingAction, lastTransmissionId } = await prisma.abiDocument.findUniqueOrThrow({ where: { id } });
    await sendEntry(c.lee.id, id);
    await prisma.abiDocument.update({ where: { id }, data: { status, cbpState, entrySummaryStatus, pendingAction, lastTransmissionId } });
    expect(await sendAbiDocumentToCBP({ docId: id, orgId: c.orgId, userId: c.clerk.id, acknowledgeWarnings: true, sendAs: { by: 'API' } })).toMatchObject({ httpStatus: 409, body: { code: 'APPROVAL_NEEDED' } });
    expect((await rowsOf(id)).at(-1)).toMatchObject({ status: 'REQUESTED' });
  });

  it('an emergency send needs somebody else who can review it', async () => {
    const c = await company();
    await prisma.filingApprover.deleteMany({ where: { userId: c.ana.id } });
    await prisma.user.update({ where: { id: c.lee.id }, data: { mfaEnabled: false } });
    expect(await sendEntry(c.lee.id, await entry(c), { emergencyReason: 'Vessel loads tonight' })).toMatchObject({ status: 409, body: { code: 'EMERGENCY_NOBODY' } });
    expect(messages()).toBe(0);
  });
});
