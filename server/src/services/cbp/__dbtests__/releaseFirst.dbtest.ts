/** A cargo release sent before its entry summary: the send, its undo, CBP's answers and notices (docs/specs/release-first.md). */
import { randomUUID } from 'node:crypto';
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';

const { sendMail } = vi.hoisted(() => ({ sendMail: vi.fn(async (_mail: { text: string }) => true) }));
vi.mock('../../email.js', async (original) => ({ ...(await original<object>()), sendMail }));

import { buildBatch } from '../../../abi-engine/envelope/batch.js';
import { SO10, SO70 } from '../../../abi-engine/cargoRelease/recordDefs.js';
import { writeRecord as wire } from '../../../abi-engine/records/codec.js';
import { prisma } from '../../../config/database.js';
import { env } from '../../../config/env.js';
import { makeEntry, makeOrg } from '../../../__dbtests__/fixtures.js';
import { abiGateway } from '../../abi/gateway.js';
import { sendAbiDocumentToCBP } from '../../abiWrite.js';
import * as entitlements from '../../entitlements.js';
import { deleteDraft } from '../../deleteDraft.js';
import { transmitEntryNative } from '../nativeEntry.js';
import { giveUpRelease, transmitReleaseNative } from '../nativeRelease.js';
import { cbpTransport } from '../transport.js';
import { CbpTransportUnavailableError } from '../guardedTransport.js';
import * as inboundJob from '../inboundJob.js';
import { readRecord, writeRecord } from '../recordCopy.js';
import { resolveSend } from '../resolveSend.js';
import { STUCK_AFTER_MS, sweepStuckSends } from '../stuckSends.js';
import { loadTransmissionLog } from '../transmissionLog.js';
import { businessKeyHandler, taggedTransmissionHandler } from '../transmissionHandlers.js';
import { flagUnansweredTransmissions } from '../unanswered.js';
import * as responses from '../responses.js';
import type { StatusNotice } from '../responses.js';

type Json = Record<string, any>;

beforeEach(async () => {
  // A stored message holds its summary, so a test says what CBP answered in one line.
  vi.spyOn(responses, 'summarizeResponse').mockImplementation((_app, lines) => JSON.parse(lines.join('\n')));
  sendMail.mockClear();
  env.CBP_ALERT_CUSTOMERS = 'true';
  await prisma.$executeRaw`UPDATE cbp_inbound_messages SET dispatched_at = now(), matched_entity_type = coalesce(matched_entity_type, 'TEST_DONE')`;
  await prisma.$executeRaw`UPDATE cbp_transmissions SET alerted_for = 'LATE', status = 'FAILED', last_error = NULL`;
});
afterEach(() => { vi.restoreAllMocks(); });
afterAll(() => prisma.$disconnect());

async function draft(over: Json = {}) {
  const { org, user, filerCode } = await makeOrg();
  const entry = await makeEntry(org.id, user.id, filerCode, over);
  const args = { docId: entry.id, orgId: org.id, userId: user.id, acknowledgeWarnings: true };
  return { id: entry.id, orgId: org.id, userId: user.id, filerCode, args, bare: entry.entryNumber!.replace(/-/g, '') };
}
type Draft = Awaited<ReturnType<typeof draft>>;
const entryNow = (id: string) => prisma.abiDocument.findUniqueOrThrow({ where: { id } });
const releaseNow = (abiDocumentId: string) => prisma.cargoRelease.findUniqueOrThrow({ where: { abiDocumentId } });
const txNow = (id: string) => prisma.cbpTransmission.findUniqueOrThrow({ where: { id } });
const told = async (abiDocumentId: string) => (await prisma.notification.findMany({ where: { abiDocumentId }, orderBy: { createdAt: 'asc' } })).map((n) => n.title);
const edit = async (id: string, change: (payload: Json) => void) => {
  const payload = structuredClone((await entryNow(id)).payload) as Json;
  change(payload);
  await prisma.abiDocument.update({ where: { id }, data: { payload } });
};

async function sent() {
  const d = await draft();
  const out = await transmitReleaseNative(d.args);
  expect(out.httpStatus).toBe(202);
  return { ...d, tx: (await releaseNow(d.id)).lastTransmissionId! };
}

interface Message { app: string; verdict?: string; entryNumber: string; tag?: string | null; reason?: string; notices?: StatusNotice[]; receivedAt?: Date }
async function arrives(m: Message) {
  const summary = {
    application: m.app, verdict: m.verdict ?? 'INFO', keys: { entryNumber: m.entryNumber }, narrative: m.reason ?? '',
    conditions: m.reason ? [{ code: '001', narrative: m.reason, blocking: true }] : [], ...(m.notices && { notices: m.notices }),
  };
  return prisma.cbpInboundMessage.create({
    data: { environment: 'MOCK', application: m.app, rawText: JSON.stringify(summary), mqMessageId: randomUUID(), userDataTag: m.tag ?? null, ...(m.receivedAt && { receivedAt: m.receivedAt }) },
  });
}
async function handle(id: string) {
  const m = await prisma.cbpInboundMessage.findUniqueOrThrow({ where: { id } });
  const row = { id, environment: m.environment, application: m.application, userDataTag: m.userDataTag, lines: m.rawText.split('\n'), receivedAt: m.receivedAt };
  const match = (await taggedTransmissionHandler(row)) ?? (await businessKeyHandler(row));
  await prisma.cbpInboundMessage.update({ where: { id }, data: { dispatchedAt: new Date(), transmissionId: match?.transmissionId, matchedEntityType: match?.entityType, matchedEntityId: match?.entityId, parsed: match?.parsed as never } });
  return match;
}
const says = async (m: Message) => handle((await arrives(m)).id);
const answers = async (d: { bare: string; tx: string }, verdict: string, over: Partial<Message> = {}) =>
  says({ app: 'SX', verdict, entryNumber: d.bare, tag: (await txNow(d.tx)).userDataTag, ...over });
const notice = (code: string, date: string, more: Partial<StatusNotice> = {}): StatusNotice => ({ code, date, time: '1000', narrative: `NOTICE ${code}`, ...more });
const notices = (d: { bare: string }, ...list: StatusNotice[]) => says({ app: 'SO', entryNumber: d.bare, notices: list });
const RELEASED = notice('98', '030127', { releaseDate: '030127' });

async function accepted() {
  const d = await sent();
  await answers(d, 'ACCEPTED');
  return d;
}

const unsent = () => vi.spyOn(cbpTransport, 'send').mockRejectedValue(new CbpTransportUnavailableError('refused'));

describe('sending', () => {
  it('goes to CBP as a release of its own and leaves the summary a draft', async () => {
    const d = await sent();
    expect(await releaseNow(d.id)).toMatchObject({ status: 'SENT', cbpState: 'NOT_ON_FILE', pendingAction: 'ADD', entryNumber: d.bare, acceptedVersion: null });
    expect(await entryNow(d.id)).toMatchObject({ status: 'DRAFT', pendingAction: null, lastTransmissionId: null, cargoReleaseStatus: null });
    const tx = await txNow(d.tx);
    expect(tx).toMatchObject({ application: 'SE', action: 'A', entityType: 'cargo_release', entityId: (await releaseNow(d.id)).id, entryNumber: d.bare, status: 'SENT' });
    expect(tx.wireText).toMatch(/^SE10/m);
    expect((tx.payloadSnapshot as Json).payload.entryNumber).toBe(((await entryNow(d.id)).payload as Json).entryNumber);
    expect(await prisma.auditLog.findMany({ where: { entityId: tx.entityId!, action: 'release.native_add' } })).toMatchObject([{ userId: d.userId, newValue: { transmissionId: d.tx } }]);
  });

  it('does not ask for what only the summary needs', async () => {
    const d = await draft();
    await edit(d.id, (p) => {
      delete p.payment; delete p.dates;
      const invoice = p.manifest[0].invoices[0];
      delete invoice.invoiceNumber; delete invoice.relatedParties;
      delete invoice.items[0].quantity1; delete invoice.items[0].weight; delete invoice.items[0].sku;
    });
    expect((await transmitReleaseNative(d.args)).httpStatus).toBe(202);
  });

  it('names what is missing and sends nothing', async () => {
    const send = vi.spyOn(cbpTransport, 'send');
    const halfTyped = await draft();
    await edit(halfTyped.id, (p) => { delete p.manifest[0].bill; p.manifest[0].invoices[0].items = [{ description: 'X' }]; });
    const noSeller = await draft();
    await edit(noSeller.id, (p) => { p.manifest[0].invoices[0].items[0].parties.pop(); });
    for (const d of [halfTyped, noSeller]) {
      expect(await transmitReleaseNative(d.args)).toMatchObject({ httpStatus: 422, body: { code: 'ENTRY_DATA_INCOMPLETE' } });
      expect(await prisma.cargoRelease.count({ where: { abiDocumentId: d.id } })).toBe(0);
    }
    expect(send).not.toHaveBeenCalled();
  });

  it('refuses a line with agency data, which it would drop, and asks first when a tariff may need some', async () => {
    const d = await draft();
    await edit(d.id, (p) => { p.manifest[0].invoices[0].items[0].pga = [{ agency: 'FDA' }]; });
    expect(await transmitReleaseNative(d.args)).toMatchObject({ httpStatus: 422, body: { code: 'RELEASE_AGENCY_DATA' } });
    const food = await draft();
    await prisma.htsRateLine.upsert({ where: { htsNumber: '2009110020' }, update: {}, create: { htsNumber: '2009110020', description: 'Juice', indent: 1, isRateLine: true, generalRate: 'Free', specialRate: '', otherRate: '', units: ['l'], revision: 'test' } });
    await edit(food.id, (p) => { p.manifest[0].invoices[0].items[0].htsNumber = '2009110020'; });
    const asked = await transmitReleaseNative({ ...food.args, acknowledgeWarnings: undefined });
    expect(asked).toMatchObject({ httpStatus: 409, body: { code: 'CBP_WARNINGS_UNACKNOWLEDGED' } });
    expect((asked.body.warnings as Json[]).find((w) => w.code === 'RELEASE_AGENCY_DATA_MAYBE')?.message).toMatch(/line 1.*FDA/i);
  });

  it('goes once, however often it is asked for at the same moment', async () => {
    const d = await draft();
    const results = await Promise.all([1, 2, 3].map(() => transmitReleaseNative(d.args)));
    expect(results.map((r) => r.httpStatus).sort()).toEqual([202, 409, 409]);
    expect(await prisma.cbpTransmission.count({ where: { orgId: d.orgId } })).toBe(1);
  });

  it('of a release and a summary sent at the same moment, only one goes', async () => {
    for (let i = 0; i < 4; i++) {
      const d = await draft();
      const both = [() => transmitReleaseNative(d.args), () => transmitEntryNative({ ...d.args, action: 'ADD' })];
      const results = await Promise.all((i % 2 ? both.reverse() : both).map((send) => send()));
      expect(results.map((r) => r.httpStatus).sort(), JSON.stringify(results)).toEqual([202, 409]);
      expect(await prisma.cbpTransmission.count({ where: { orgId: d.orgId } })).toBe(1);
    }
  });

  it('does not go when the entry was edited after it was checked', async () => {
    const d = await draft();
    const { version } = await entryNow(d.id);
    await edit(d.id, (p) => { p.firms = 'Z999'; });
    expect(await transmitReleaseNative({ ...d.args, checkedVersion: version })).toMatchObject({ httpStatus: 409, body: { code: 'CHANGED_WHILE_SENDING' } });
  });

  it('asks for a reason when another entry, or its release, is out for the same bill', async () => {
    const first = await sent();
    const { payload } = await entryNow(first.id);
    const second = await makeEntry(first.orgId, first.userId, first.filerCode);
    await edit(second.id, (p) => { p.manifest[0].bill = (payload as Json).manifest[0].bill; });
    // The first entry is corrected to another bill meanwhile: CBP still has the one that was sent.
    await edit(first.id, (p) => { p.manifest[0].bill = { type: 'M', mBOL: 'MAEU00009999', hBOL: 'MAEU00009999', groupBOL: 'N' }; });
    const args = { ...first.args, docId: second.id };
    const refused = { httpStatus: 409, body: { code: 'SAME_BILL_LIVE', matches: [{ id: first.id }] } };
    expect(await transmitReleaseNative(args)).toMatchObject(refused);
    expect(await transmitEntryNative({ ...args, action: 'ADD' })).toMatchObject(refused);
    expect(await transmitReleaseNative({ ...args, duplicateReason: 'Split shipment, second part' })).toMatchObject({ httpStatus: 202 });
  });
});

describe('a send that never left', () => {
  it('leaves the entry free, and can be tried again', async () => {
    const d = await draft();
    const send = unsent();
    expect(await transmitReleaseNative(d.args)).toMatchObject({ httpStatus: 502 });
    expect(await releaseNow(d.id)).toMatchObject({ status: 'NOT_SENT', pendingAction: null, lastTransmissionId: null });
    send.mockRestore();
    expect(await transmitReleaseNative(d.args)).toMatchObject({ httpStatus: 202 });
    expect(await releaseNow(d.id)).toMatchObject({ status: 'SENT', pendingAction: 'ADD' });
  });

  it('lets release and summary go together after all', async () => {
    const d = await draft();
    const send = unsent();
    await transmitReleaseNative(d.args);
    send.mockRestore();
    expect(await transmitEntryNative({ ...d.args, action: 'ADD' })).toMatchObject({ httpStatus: 202, body: { releaseRequested: true } });
  });

  it('brings a rejection back when the corrected one does not leave', async () => {
    const d = await sent();
    await answers(d, 'REJECTED', { reason: 'BILL NOT ON FILE' });
    const before = await releaseNow(d.id);
    unsent();
    await transmitReleaseNative(d.args);
    expect(await releaseNow(d.id)).toMatchObject({ status: 'REJECTED', pendingAction: null, lastTransmissionId: d.tx, lastError: before.lastError, givenUpAt: null });
  });

  it('is undone by the sweeper when the server stopped before sending', async () => {
    const d = await draft();
    const updateMany = prisma.cbpTransmission.updateMany.bind(prisma.cbpTransmission);
    vi.spyOn(prisma.cbpTransmission, 'updateMany').mockImplementationOnce((() => new Promise<never>(() => {})) as never).mockImplementation(updateMany as never);
    void transmitReleaseNative(d.args);
    await vi.waitFor(async () => expect((await releaseNow(d.id)).pendingAction).toBe('ADD'), { timeout: 5000 });
    await sweepStuckSends(new Date(Date.now() + STUCK_AFTER_MS + 1000));
    expect(await releaseNow(d.id)).toMatchObject({ status: 'NOT_SENT', pendingAction: null });
  });

  it('stays waiting when CBP may have it, and staff can put it back', async () => {
    const d = await draft();
    vi.spyOn(cbpTransport, 'send').mockRejectedValue(new Error('timeout'));
    expect(await transmitReleaseNative(d.args)).toMatchObject({ httpStatus: 202, body: { outcome: 'UNKNOWN' } });
    const { lastTransmissionId: tx } = await releaseNow(d.id);
    expect(await transmitReleaseNative(d.args)).toMatchObject({ httpStatus: 409 });
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_600_000);
    const EMPTIED = { pull: { batches: [], received: 0, unreadable: 0, emptied: true, stored: 0, duplicates: 0, acked: 0, missing: 0 }, dispatch: { dispatched: 0, matched: 0, unmatched: 0, failed: 0 } };
    vi.spyOn(inboundJob, 'processInbound').mockResolvedValue({ ...EMPTIED, air: EMPTIED } as never);
    expect(await resolveSend({ id: tx!, outcome: 'NOT_RECEIVED', reason: 'not there', checkedWhere: 'ACE', reviewed: [], userId: d.userId })).toEqual({ ok: true, status: 'NOT_RECEIVED' });
    expect(await releaseNow(d.id)).toMatchObject({ status: 'NOT_SENT', pendingAction: null });
    // CBP had it after all: staff are told, and it is on file, or the summary would ask for release again.
    expect(await says({ app: 'SX', verdict: 'ACCEPTED', entryNumber: d.bare })).toMatchObject({ entityType: 'cargo_release', transmissionId: tx });
    expect(await releaseNow(d.id)).toMatchObject({ status: 'ACCEPTED', cbpState: 'ON_FILE' });
    expect(await txNow(tx!)).toMatchObject({ status: 'NOT_RECEIVED', lastError: expect.any(String) });
  });
});

describe("CBP's answer", () => {
  it('accepted: keeps what CBP took, says it is not released yet, and leaves the summary alone', async () => {
    const d = await sent();
    const { payload } = await entryNow(d.id);
    await edit(d.id, (p) => { p.firms = 'Z999'; });
    await answers(d, 'ACCEPTED');
    expect(await releaseNow(d.id)).toMatchObject({ status: 'ACCEPTED', cbpState: 'ON_FILE', pendingAction: null, releaseDate: null, summaryDue: null, lastError: null, acceptedVersion: { payload, transmissionId: d.tx } });
    expect((await releaseNow(d.id)).acceptedAt).not.toBeNull();
    expect(await entryNow(d.id)).toMatchObject({ status: 'DRAFT', cbpState: 'NOT_ON_FILE', cargoReleaseStatus: null });
    expect(await txNow(d.tx)).toMatchObject({ status: 'ACCEPTED' });
    expect(await told(d.id)).toEqual(['CBP accepted the cargo release']);
    expect(await prisma.shipmentCharge.count({ where: { abiDocumentId: d.id } })).toBe(0);
    expect(await transmitReleaseNative(d.args)).toMatchObject({ httpStatus: 409, body: { code: 'RELEASE_NOT_ALLOWED' } });
  });

  it('rejected: gives the reason, and the corrected one goes again', async () => {
    const d = await sent();
    await answers(d, 'REJECTED', { reason: 'BILL NOT ON FILE' });
    const r = await releaseNow(d.id);
    expect(r).toMatchObject({ status: 'REJECTED', cbpState: 'NOT_ON_FILE', pendingAction: null });
    expect(r.lastError).toContain('BILL NOT ON FILE');
    expect(await told(d.id)).toEqual(['CBP rejected the cargo release']);
    expect(await transmitReleaseNative(d.args)).toMatchObject({ httpStatus: 202 });
    const again = await releaseNow(d.id);
    expect(again).toMatchObject({ id: r.id, status: 'SENT', lastError: null });
    // The first answer, delivered once more, is not about this one.
    await answers(d, 'REJECTED', { reason: 'BILL NOT ON FILE' });
    expect(await releaseNow(d.id)).toMatchObject({ status: 'SENT', pendingAction: 'ADD' });
    await answers({ ...d, tx: again.lastTransmissionId! }, 'ACCEPTED');
    expect(await releaseNow(d.id)).toMatchObject({ status: 'ACCEPTED' });
  });

  it('counts without our tag', async () => {
    const d = await sent();
    const match = await answers(d, 'ACCEPTED', { tag: null });
    expect(match).toMatchObject({ entityType: 'cargo_release', transmissionId: d.tx });
    expect(await releaseNow(d.id)).toMatchObject({ status: 'ACCEPTED' });
    expect(await txNow(d.tx)).toMatchObject({ status: 'ACCEPTED' });
  });

  it('changes nothing and tells nobody when it is handled again', async () => {
    const d = await sent();
    const m = await arrives({ app: 'SX', verdict: 'ACCEPTED', entryNumber: d.bare, tag: (await txNow(d.tx)).userDataTag });
    await handle(m.id);
    const { updatedAt } = await releaseNow(d.id);
    await handle(m.id);
    expect((await releaseNow(d.id)).updatedAt).toEqual(updatedAt);
    expect(await told(d.id)).toHaveLength(1);
  });

  it('with neither yes nor no leaves it waiting', async () => {
    const d = await sent();
    await answers(d, 'CONDITIONAL');
    expect(await releaseNow(d.id)).toMatchObject({ status: 'SENT', pendingAction: 'ADD' });
    await answers(d, 'ACCEPTED', { tag: null });
    expect(await releaseNow(d.id)).toMatchObject({ status: 'ACCEPTED' });
    expect(await txNow(d.tx)).toMatchObject({ status: 'ACCEPTED' });
  });
});

describe('giving up a rejected release', () => {
  const giveUp = (d: Draft) => giveUpRelease({ docId: d.id, orgId: d.orgId, userId: d.userId });
  it('lets release and summary go together, and an answer then belongs to that entry', async () => {
    const d = await sent();
    expect(await giveUp(d)).toMatchObject({ httpStatus: 409 });
    await answers(d, 'REJECTED', { reason: 'X' });
    expect(await transmitEntryNative({ ...d.args, action: 'ADD' })).toMatchObject({ httpStatus: 409, body: { code: 'RELEASE_FIRST' } });
    expect(await giveUp(d)).toMatchObject({ httpStatus: 200 });
    expect((await releaseNow(d.id)).givenUpAt).not.toBeNull();
    expect(await prisma.auditLog.count({ where: { orgId: d.orgId, action: 'release.given_up', userId: d.userId } })).toBe(1);
    expect(await transmitEntryNative({ ...d.args, action: 'ADD' })).toMatchObject({ httpStatus: 202 });
    const { lastTransmissionId } = await entryNow(d.id);
    expect(await answers(d, 'ACCEPTED', { tag: null })).toMatchObject({ entityType: 'abi_document', transmissionId: lastTransmissionId });
    expect(await releaseNow(d.id)).toMatchObject({ status: 'REJECTED' });
  });
  it('is not possible once CBP accepted it, nor for another company', async () => {
    const d = await accepted();
    expect(await giveUp(d)).toMatchObject({ httpStatus: 409 });
    const other = await makeOrg();
    expect(await giveUpRelease({ docId: d.id, orgId: other.org.id, userId: other.user.id })).toMatchObject({ httpStatus: 404 });
    expect(await transmitReleaseNative({ ...d.args, orgId: other.org.id, userId: other.user.id })).toMatchObject({ httpStatus: 404 });
  });
  it('is undone by sending the release again', async () => {
    const d = await sent();
    await answers(d, 'REJECTED', { reason: 'X' });
    await giveUp(d);
    expect(await transmitReleaseNative(d.args)).toMatchObject({ httpStatus: 202 });
    expect(await releaseNow(d.id)).toMatchObject({ status: 'SENT', givenUpAt: null });
  });
});

describe("CBP's notices", () => {
  it('released: sets the day CBP names and when the summary is due', async () => {
    const d = await accepted();
    expect(await notices(d, RELEASED)).toMatchObject({ entityType: 'cargo_release', transmissionId: d.tx });
    // Ten working days after Monday March 1.
    expect(await releaseNow(d.id)).toMatchObject({ status: 'ACCEPTED', releaseDate: '20270301', summaryDue: '20270315' });
    const last = await prisma.notification.findFirstOrThrow({ where: { abiDocumentId: d.id }, orderBy: { createdAt: 'desc' } });
    expect(last).toMatchObject({ title: 'CBP released the goods' });
    expect(last.message).toMatch(/summary is due by .*Mar(ch)? 15, 2027/i);
  });

  it('follows CBP when it moves, suspends or takes back the date, in whatever order they reach us', async () => {
    const d = await accepted();
    await notices(d, notice('99', '030227'));
    await notices(d, RELEASED);
    expect(await releaseNow(d.id)).toMatchObject({ releaseDate: null, summaryDue: null });
    await notices(d, notice('98', '030327', { releaseDate: '030327' }));
    expect(await releaseNow(d.id)).toMatchObject({ releaseDate: '20270303' });
    await notices(d, notice('22', '030427', { releaseDate: '030227' }));
    expect(await releaseNow(d.id)).toMatchObject({ releaseDate: '20270302', summaryDue: '20270316' });
    const before = (await told(d.id)).length;
    await notices(d, notice('98', '030327', { releaseDate: '030327' }));
    expect((await told(d.id)).length).toBe(before);
    await notices(d, notice('22', '030527', { releaseOrigin: '99' }));
    expect(await releaseNow(d.id)).toMatchObject({ releaseDate: null, summaryDue: null });
    expect((await told(d.id)).at(-1)).toBe('CBP took back the release date');
  });

  it('released though its acceptance never reached us: that is proof enough', async () => {
    const d = await sent();
    await notices(d, RELEASED);
    expect(await releaseNow(d.id)).toMatchObject({ status: 'ACCEPTED', cbpState: 'ON_FILE', pendingAction: null, releaseDate: '20270301', acceptedVersion: { transmissionId: d.tx } });
    expect(await txNow(d.tx)).toMatchObject({ status: 'ACCEPTED' });
    await answers(d, 'ACCEPTED');
    expect(await told(d.id)).toEqual(['CBP released the goods']);
  });

  it('never lands on a summary that is still waiting for its own answer', async () => {
    const d = await accepted();
    // The summary, sent on its own afterwards.
    const { entryNumber } = await txNow(d.tx);
    const summary = await prisma.cbpTransmission.create({ data: { orgId: d.orgId, environment: 'MOCK', application: 'AE', action: 'A', entityType: 'abi_document', entityId: d.id, filerCode: d.filerCode, userDataTag: `MCL${randomUUID().slice(0, 8)}`, entryNumber, wireText: 'x', status: 'SENT', sentAt: new Date(), sendProtocol: 2 } });
    await prisma.abiDocument.update({ where: { id: d.id }, data: { status: 'SENT', pendingAction: 'ADD', lastTransmissionId: summary.id } });
    expect(await notices(d, RELEASED)).toMatchObject({ entityType: 'cargo_release', transmissionId: d.tx });
    expect(await answers(d, 'ACCEPTED', { tag: null })).toMatchObject({ entityType: 'cargo_release' });
    expect(await entryNow(d.id)).toMatchObject({ status: 'SENT', pendingAction: 'ADD', cargoReleaseStatus: null });
    // A notice about the summary is the summary's.
    expect(await says({ app: 'UC', entryNumber: d.bare })).toMatchObject({ entityType: 'abi_document', transmissionId: summary.id });
  });

  it('cancelled: ends the release and the entry together, and nothing more can be sent', async () => {
    const d = await accepted();
    await notices(d, RELEASED);
    await notices(d, notice('23', '030527'), notice('26', '030527'));
    expect(await releaseNow(d.id)).toMatchObject({ status: 'CANCELLED', cbpState: 'CANCELLED', pendingAction: null, releaseDate: null, summaryDue: null });
    expect(await entryNow(d.id)).toMatchObject({ status: 'CANCELLED' });
    expect((await told(d.id)).filter((t) => /cancelled entry/.test(t ?? ''))).toHaveLength(1);
    expect(await transmitReleaseNative(d.args)).toMatchObject({ httpStatus: 409 });
    expect(await transmitEntryNative({ ...d.args, action: 'ADD' })).toMatchObject({ httpStatus: 409 });
    // What arrives late brings nothing back.
    await notices(d, notice('98', '030627', { releaseDate: '030627' }));
    expect(await releaseNow(d.id)).toMatchObject({ status: 'CANCELLED', releaseDate: null });
  });

  it('cancelled while the release waits: nobody is told that an answer is missing', async () => {
    const d = await sent();
    await notices(d, notice('23', '030527'));
    await prisma.cbpTransmission.update({ where: { id: d.tx }, data: { sentAt: new Date(Date.now() - 1_800_000) } });
    await flagUnansweredTransmissions({ abi: true, air: true });
    expect((await told(d.id)).filter((t) => /No answer/.test(t ?? ''))).toEqual([]);
    expect((await loadTransmissionLog(d.orgId, [d.tx])).get(d.tx)).toMatchObject({ overdue: false });
    await answers(d, 'ACCEPTED');
    expect(await releaseNow(d.id)).toMatchObject({ status: 'CANCELLED' });
  });
});

describe('the rest of the app knows a release', () => {
  it('no answer: the notice leads to the entry', async () => {
    const d = await sent();
    await prisma.cbpTransmission.update({ where: { id: d.tx }, data: { sentAt: new Date(Date.now() - 1_800_000) } });
    await flagUnansweredTransmissions({ abi: true, air: true });
    expect(await prisma.notification.findMany({ where: { abiDocumentId: d.id } })).toMatchObject([{ title: 'No answer from CBP for your cargo release', linkUrl: `/abi-documents/${d.id}` }]);
    expect((await loadTransmissionLog(d.orgId, [d.tx])).get(d.tx)).toMatchObject({ what: 'Cargo release add', href: `/abi-documents/${d.id}`, overdue: true });
  });

  it('an entry that ever sent a release cannot be deleted', async () => {
    const d = await sent();
    await answers(d, 'REJECTED', { reason: 'X' });
    expect(await deleteDraft('abi_document', d.id, { orgId: d.orgId, userId: d.userId, via: 'APP' })).toBe('was_sent');
    expect(await deleteDraft('abi_document', (await draft()).id, { orgId: d.orgId, userId: d.userId, via: 'APP' })).toBe('not_found');
    const never = await draft();
    expect(await deleteDraft('abi_document', never.id, { orgId: never.orgId, userId: never.userId, via: 'APP' })).toBe('deleted');
  });

  it('nor can the ISF it was made from', async () => {
    const { makeIsf } = await import('../../../__dbtests__/fixtures.js');
    const { org, user, filerCode } = await makeOrg();
    const isf = await makeIsf(org.id, user.id);
    const entry = await makeEntry(org.id, user.id, filerCode, { filingId: isf.id });
    await transmitReleaseNative({ docId: entry.id, orgId: org.id, userId: user.id, acknowledgeWarnings: true });
    expect(await deleteDraft('filing', isf.id, { orgId: org.id, userId: user.id, via: 'APP' })).toBe('entry_was_sent');
  });

  it('the copy outside the server brings back both', async () => {
    const d = await accepted();
    const before = await releaseNow(d.id);
    const copy = JSON.parse(JSON.stringify(await readRecord('cargo_release', before.id)));
    expect(copy.map((r: Json) => r.table)).toEqual(['abi_documents', 'cargo_releases']);
    await prisma.abiDocument.delete({ where: { id: d.id } });
    await writeRecord(prisma, copy);
    expect(await releaseNow(d.id)).toEqual(before);
  });
});

describe('what a second look found', () => {
  const REASON = { reason: 'BILL NOT ON FILE' };
  async function resent() {
    const d = await sent();
    await answers(d, 'REJECTED', REASON);
    await transmitReleaseNative(d.args);
    return { ...d, first: d.tx, tx: (await releaseNow(d.id)).lastTransmissionId! };
  }
  const giveUp = (d: Draft) => giveUpRelease({ docId: d.id, orgId: d.orgId, userId: d.userId });
  const summary = (d: Draft) => transmitEntryNative({ ...d.args, action: 'ADD' });

  it('an untagged repeat of the first rejection is not taken for the answer to the second send', async () => {
    const d = await resent();
    expect(await answers(d, 'REJECTED', { ...REASON, tag: null })).toBeNull();
    expect(await releaseNow(d.id)).toMatchObject({ status: 'SENT', pendingAction: 'ADD' });
    expect(await txNow(d.tx)).toMatchObject({ status: 'SENT' });
    // Another reason is an answer of its own.
    expect(await answers(d, 'REJECTED', { reason: 'IMPORTER UNKNOWN', tag: null })).toMatchObject({ transmissionId: d.tx });
    expect(await releaseNow(d.id)).toMatchObject({ status: 'REJECTED' });
  });

  it('an acceptance outranks a rejection of the same send, also after it was given up', async () => {
    for (const givenUp of [false, true]) {
      const d = await sent();
      await answers(d, 'REJECTED', REASON);
      if (givenUp) await giveUp(d);
      await answers(d, 'ACCEPTED');
      expect(await releaseNow(d.id)).toMatchObject({ status: 'ACCEPTED', cbpState: 'ON_FILE', givenUpAt: null, lastError: null });
      expect(await giveUp(d)).toMatchObject({ httpStatus: 409 });
      expect(await summary(d)).toMatchObject({ httpStatus: 202, body: { releaseRequested: false } });
    }
  });

  it('given up, filed together, and then accepted after all: the user is told', async () => {
    const d = await sent();
    await answers(d, 'REJECTED', REASON);
    await giveUp(d);
    expect(await summary(d)).toMatchObject({ httpStatus: 202 });
    await answers(d, 'ACCEPTED');
    expect(await told(d.id)).toContain('CBP has two filings for one entry');
    expect((await releaseNow(d.id)).givenUpAt).not.toBeNull();
  });

  it('a release we took for not sent, and CBP accepted after all, is on file', async () => {
    const failed = await draft();
    const send = unsent();
    await transmitReleaseNative(failed.args);
    send.mockRestore();
    const { id: tx } = await prisma.cbpTransmission.findFirstOrThrow({ where: { orgId: failed.orgId } });
    await answers({ ...failed, tx }, 'ACCEPTED');
    expect(await releaseNow(failed.id)).toMatchObject({ status: 'ACCEPTED', cbpState: 'ON_FILE', lastTransmissionId: tx });
    expect(await transmitReleaseNative(failed.args)).toMatchObject({ httpStatus: 409 });
    expect(await summary(failed)).toMatchObject({ httpStatus: 202, body: { releaseRequested: false } });
  });

  it("a rejected release does not take another entry's messages once its number was changed", async () => {
    const one = await sent();
    await answers(one, 'REJECTED', REASON);
    const { payload, entryNumber } = await entryNow(one.id);
    await prisma.abiDocument.update({ where: { id: one.id }, data: { entryNumber: null } });
    const two = await makeEntry(one.orgId, one.userId, one.filerCode);
    const moved = { ...(two.payload as Json), entryNumber: (payload as Json).entryNumber };
    await prisma.abiDocument.update({ where: { id: two.id }, data: { payload: moved, entryNumber } });
    expect(await transmitEntryNative({ ...one.args, docId: two.id, action: 'ADD' })).toMatchObject({ httpStatus: 202 });
    expect(await notices(one, notice('23', '030527'))).toMatchObject({ entityType: 'abi_document', entityId: two.id });
    expect(await entryNow(two.id)).toMatchObject({ status: 'CANCELLED' });
    expect(await entryNow(one.id)).toMatchObject({ status: 'DRAFT' });
  });

  it("a repeated rejection of a given-up release is not the entry's", async () => {
    const d = await sent();
    await answers(d, 'REJECTED', REASON);
    await giveUp(d);
    await summary(d);
    expect(await answers(d, 'REJECTED', { ...REASON, tag: null })).toBeNull();
    expect(await entryNow(d.id)).toMatchObject({ status: 'SENT', cargoReleaseStatus: null });
  });

  it('neither the entry nor its ISF can be deleted while the release is leaving', async () => {
    const { makeIsf } = await import('../../../__dbtests__/fixtures.js');
    for (const kind of ['abi_document', 'filing'] as const) {
      const { org, user, filerCode } = await makeOrg();
      const isf = await makeIsf(org.id, user.id);
      const entry = await makeEntry(org.id, user.id, filerCode, { filingId: isf.id });
      let deleting!: Promise<string>;
      await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM abi_documents WHERE id = ${entry.id}::uuid FOR UPDATE`;
        deleting = deleteDraft(kind, kind === 'filing' ? isf.id : entry.id, { orgId: org.id, userId: user.id, via: 'APP' });
        await new Promise((r) => setTimeout(r, 200)); // it now waits for the lock
        await tx.cargoRelease.create({ data: { orgId: org.id, abiDocumentId: entry.id, entryNumber: 'X', status: 'SENT', pendingAction: 'ADD' } });
      });
      expect(await deleting).toBe(kind === 'filing' ? 'entry_was_sent' : 'was_sent');
    }
  });

  it('CustomsCity does not file the entry again either', async () => {
    const d = await accepted();
    await prisma.orgCbpConfig.update({ where: { orgId: d.orgId }, data: { gateway: 'CC' } });
    vi.spyOn(entitlements, 'getOrgEntitlements').mockResolvedValue({ canFile: true, entryPricingSet: true } as never);
    const create = vi.spyOn(abiGateway, 'createABIDocument');
    expect(await sendAbiDocumentToCBP(d.args)).toMatchObject({ httpStatus: 409, body: { code: 'RELEASE_FIRST' } });
    expect(create).not.toHaveBeenCalled();
    expect(await entryNow(d.id)).toMatchObject({ status: 'DRAFT' });
  });

  it('nobody is told to send the release again after the entry was filed', async () => {
    const d = await draft();
    const send = unsent();
    await transmitReleaseNative(d.args);
    send.mockRestore();
    const failed = await prisma.cbpTransmission.findFirstOrThrow({ where: { orgId: d.orgId } });
    await summary(d);
    await prisma.cbpTransmission.update({ where: { id: failed.id }, data: { alertedFor: 'UNKNOWN' } });
    await flagUnansweredTransmissions({ abi: true, air: true });
    expect((await told(d.id)).filter((t) => /cargo release/.test(t ?? ''))).toEqual([]);
  });
});

describe('the summary after the release', () => {
  const send = (d: Draft, over: Json = {}) => transmitEntryNative({ ...d.args, action: 'ADD', ...over });
  const ax = async (d: Draft, verdict: string, over: Partial<Message> = {}) =>
    says({ app: 'AX', verdict, entryNumber: d.bare, tag: (await txNow((await entryNow(d.id)).lastTransmissionId!)).userDataTag, ...over });
  /** Column 40 of the 10-record: certify this entry for release. */
  const flag = (wire: string) => wire.split('\n').find((l) => l.startsWith('10'))![39];
  async function filed() {
    const d = await accepted();
    expect(await send(d)).toMatchObject({ httpStatus: 202 });
    return d;
  }
  async function both() {
    const d = await filed();
    await ax(d, 'ACCEPTED');
    return d;
  }

  it('goes without asking for release again', async () => {
    const together = await draft();
    await send(together);
    const certified = (await txNow((await entryNow(together.id)).lastTransmissionId!)).wireText;
    expect(flag(certified)).toBe('A');
    expect(certified).toMatch(/^SE13/m);

    const d = await accepted();
    expect(await send(d)).toMatchObject({ httpStatus: 202, body: { releaseRequested: false } });
    const entry = await entryNow(d.id);
    expect(entry).toMatchObject({ status: 'SENT', releaseRequested: false, cargoReleaseStatus: null });
    const { wireText, payloadSnapshot } = await txNow(entry.lastTransmissionId!);
    expect(flag(wireText)).toBe(' ');
    expect(wireText).not.toMatch(/^SE\d/m);
    expect(payloadSnapshot).toMatchObject({ releaseRequested: false });
    expect(await releaseNow(d.id)).toMatchObject({ status: 'ACCEPTED', cbpState: 'ON_FILE' });
  });

  it('waits for CBP to accept the release', async () => {
    const d = await sent();
    expect(await send(d)).toMatchObject({ httpStatus: 409, body: { code: 'RELEASE_FIRST' } });
    await answers(d, 'REJECTED', { reason: 'X' });
    expect(await send(d)).toMatchObject({ httpStatus: 409, body: { code: 'RELEASE_FIRST' } });
    expect(await prisma.cbpTransmission.count({ where: { orgId: d.orgId } })).toBe(1);
  });

  it('is complete once CBP accepts it, and charged then', async () => {
    const d = await both();
    expect(await entryNow(d.id)).toMatchObject({ status: 'ACCEPTED', cbpState: 'ON_FILE', entrySummaryStatus: 'ACCEPTED', cargoReleaseStatus: null });
    expect(await told(d.id)).toEqual(['CBP accepted the cargo release', 'Entry Accepted by CBP']);
    expect(await prisma.cbpTransmission.count({ where: { orgId: d.orgId, acceptanceOwed: true } })).toBe(0);
    // The release's own messages still are the release's.
    await notices(d, RELEASED);
    expect(await releaseNow(d.id)).toMatchObject({ releaseDate: '20270301' });
    expect(await answers(d, 'ACCEPTED', { tag: null })).toMatchObject({ entityType: 'cargo_release' });
    expect(await entryNow(d.id)).toMatchObject({ status: 'ACCEPTED', cargoReleaseStatus: null });
  });

  it('rejected, it goes again, still without asking for release', async () => {
    const d = await filed();
    await ax(d, 'REJECTED', { reason: 'VALUE MISSING' });
    expect(await entryNow(d.id)).toMatchObject({ status: 'REJECTED', cbpState: 'NOT_ON_FILE' });
    expect(await releaseNow(d.id)).toMatchObject({ status: 'ACCEPTED' });
    expect(await transmitReleaseNative(d.args)).toMatchObject({ httpStatus: 409 });
    expect(await send(d)).toMatchObject({ httpStatus: 202, body: { releaseRequested: false } });
  });

  it('that never left leaves the release as it was', async () => {
    const d = await accepted();
    const before = await releaseNow(d.id);
    unsent();
    expect(await send(d)).toMatchObject({ httpStatus: 502 });
    expect(await entryNow(d.id)).toMatchObject({ status: 'DRAFT', pendingAction: null, lastTransmissionId: null });
    expect(await releaseNow(d.id)).toEqual(before);
  });

  it('is replaced without asking for release, and cannot be deleted while the release stands', async () => {
    const d = await both();
    expect(await send(d, { action: 'DELETE' })).toMatchObject({ httpStatus: 409, body: { code: 'RELEASE_STANDS' } });
    expect(await send(d, { action: 'REPLACE' })).toMatchObject({ httpStatus: 202, body: { releaseRequested: false } });
    const { wireText } = await txNow((await entryNow(d.id)).lastTransmissionId!);
    expect(flag(wireText)).toBe(' ');
    await ax(d, 'REJECTED', { reason: 'X' });
    expect(await entryNow(d.id)).toMatchObject({ status: 'ACCEPTED', releaseRequested: false });
  });

  it('cannot take agency data any more, and says why', async () => {
    const d = await accepted();
    const before = env.FDA_PGA;
    env.FDA_PGA = 'all';
    try {
      await edit(d.id, (p) => { p.manifest[0].invoices[0].items[0].pga = [{ agency: 'FDA' }]; });
      const out = await send(d);
      expect(out).toMatchObject({ httpStatus: 422, body: { code: 'PGA_NEEDS_RELEASE' } });
      expect(out.body.error).toMatch(/already accepted the release/);
    } finally { env.FDA_PGA = before; }
  });

  it('says what differs from the release before it goes', async () => {
    const d = await accepted();
    await edit(d.id, (p) => { p.manifest[0].invoices[0].items[0].values.totalValueOfGoods += 500; });
    const asked = await send(d, { acknowledgeWarnings: undefined });
    expect(asked).toMatchObject({ httpStatus: 409, body: { code: 'CBP_WARNINGS_UNACKNOWLEDGED' } });
    expect((asked.body.warnings as Json[]).find((w) => w.code === 'DIFFERS_FROM_RELEASE')?.message).toMatch(/value/);
    expect(await send(d)).toMatchObject({ httpStatus: 202 });
  });

  it('never goes under another number, type or port than the release', async () => {
    const d = await accepted();
    await edit(d.id, (p) => { p.location.portOfEntry = '5301'; });
    expect(await send(d)).toMatchObject({ httpStatus: 409, body: { code: 'RELEASE_LOCKED' } });
  });

  it('CBP cancelling the entry ends both, also after both were accepted', async () => {
    const d = await both();
    await notices(d, notice('23', '030527'));
    expect(await entryNow(d.id)).toMatchObject({ status: 'CANCELLED' });
    expect(await releaseNow(d.id)).toMatchObject({ status: 'CANCELLED', cbpState: 'CANCELLED' });
    expect(await send(d, { action: 'REPLACE' })).toMatchObject({ httpStatus: 409 });
  });

  it("a release's message is no proof that CBP has the summary", async () => {
    const d = await accepted();
    vi.spyOn(cbpTransport, 'send').mockRejectedValue(new Error('timeout'));
    expect(await send(d)).toMatchObject({ body: { outcome: 'UNKNOWN' } });
    const tx = (await entryNow(d.id)).lastTransmissionId!;
    await notices(d, RELEASED);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_600_000);
    const EMPTIED = { pull: { batches: [], received: 0, unreadable: 0, emptied: true, stored: 0, duplicates: 0, acked: 0, missing: 0 }, dispatch: { dispatched: 0, matched: 0, unmatched: 0, failed: 0 } };
    vi.spyOn(inboundJob, 'processInbound').mockResolvedValue({ ...EMPTIED, air: EMPTIED } as never);
    const settle = () => resolveSend({ id: tx, outcome: 'NOT_RECEIVED', reason: 'not there', checkedWhere: 'ACE', reviewed: [], userId: d.userId });
    expect(await settle()).toEqual({ ok: true, status: 'NOT_RECEIVED' });
    expect(await entryNow(d.id)).toMatchObject({ status: 'DRAFT', pendingAction: null });
    expect(await releaseNow(d.id)).toMatchObject({ status: 'ACCEPTED', releaseDate: '20270301' });
  });
});

describe('never two releases, and never stuck', () => {
  const send = (d: Draft, over: Json = {}) => transmitEntryNative({ ...d.args, action: 'ADD', ...over });
  const giveUp = (d: Draft) => giveUpRelease({ docId: d.id, orgId: d.orgId, userId: d.userId });
  const REASON = { reason: 'BILL NOT ON FILE' };
  const EMPTIED = { pull: { batches: [], received: 0, unreadable: 0, emptied: true, stored: 0, duplicates: 0, acked: 0, missing: 0 }, dispatch: { dispatched: 0, matched: 0, unmatched: 0, failed: 0 } };
  const settle = async (id: string, userId: string, reviewed: string[] = []) => {
    const [clock, queue] = [vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_600_000), vi.spyOn(inboundJob, 'processInbound').mockResolvedValue({ ...EMPTIED, air: EMPTIED } as never)];
    const out = await resolveSend({ id, outcome: 'NOT_RECEIVED', reason: 'not there', checkedWhere: 'ACE', reviewed, userId });
    clock.mockRestore(); queue.mockRestore();
    return out;
  };
  const unclear = async (go: () => Promise<unknown>) => {
    const broken = vi.spyOn(cbpTransport, 'send').mockRejectedValue(new Error('timeout'));
    await go();
    broken.mockRestore();
  };

  it('a release staff took for not received, and CBP released after all, is on file', async () => {
    for (const rejectedBefore of [false, true]) {
      const d = await draft();
      if (rejectedBefore) {
        await transmitReleaseNative(d.args);
        await answers({ ...d, tx: (await releaseNow(d.id)).lastTransmissionId! }, 'REJECTED', REASON);
      }
      await unclear(() => transmitReleaseNative(d.args));
      const tx = (await releaseNow(d.id)).lastTransmissionId!;
      expect(await settle(tx, d.userId)).toEqual({ ok: true, status: 'NOT_RECEIVED' });
      await notices(d, RELEASED);
      expect(await releaseNow(d.id)).toMatchObject({ status: 'ACCEPTED', cbpState: 'ON_FILE', releaseDate: '20270301', acceptedVersion: { transmissionId: tx } });
      expect(await giveUp(d)).toMatchObject({ httpStatus: 409 });
      expect(await send(d)).toMatchObject({ httpStatus: 202, body: { releaseRequested: false } });
      // Our staff still hear that they were wrong.
      sendMail.mockClear();
      await flagUnansweredTransmissions({ abi: true, air: true });
      expect(await txNow(tx)).toMatchObject({ alertedFor: 'LATE' });
    }
  });

  it('no release goes when CBP accepted a certified summary we took for lost, or only its release', async () => {
    for (const how of ['FAILED', 'NOT_RECEIVED', 'AX REJECTED'] as const) {
      const d = await draft();
      if (how === 'FAILED') { const s = unsent(); await send(d); s.mockRestore(); }
      else if (how === 'NOT_RECEIVED') { await unclear(() => send(d)); await settle((await entryNow(d.id)).lastTransmissionId!, d.userId); }
      else await send(d);
      const { userDataTag: tag } = await prisma.cbpTransmission.findFirstOrThrow({ where: { orgId: d.orgId } });
      await says({ app: 'SX', verdict: 'ACCEPTED', entryNumber: d.bare, tag });
      await says({ app: 'AX', verdict: how === 'AX REJECTED' ? 'REJECTED' : 'ACCEPTED', entryNumber: d.bare, tag });
      expect(await transmitReleaseNative(d.args)).toMatchObject({ httpStatus: 409, body: { code: 'RELEASE_NOT_ALLOWED' } });
      expect(await prisma.cargoRelease.count({ where: { abiDocumentId: d.id } })).toBe(0);
    }
  });

  it('a summary CBP plainly rejected leaves the way free for a release', async () => {
    const d = await draft();
    await send(d);
    const { userDataTag: tag } = await txNow((await entryNow(d.id)).lastTransmissionId!);
    await says({ app: 'SX', verdict: 'REJECTED', entryNumber: d.bare, tag, ...REASON });
    await says({ app: 'AX', verdict: 'REJECTED', entryNumber: d.bare, tag, ...REASON });
    expect(await transmitReleaseNative(d.args)).toMatchObject({ httpStatus: 202 });
  });

  it('no replace asks for release again once CBP has two filings', async () => {
    const d = await sent();
    await answers(d, 'REJECTED', REASON);
    await giveUp(d);
    await send(d);
    await answers(d, 'ACCEPTED');
    await says({ app: 'AX', verdict: 'ACCEPTED', entryNumber: d.bare, tag: (await txNow((await entryNow(d.id)).lastTransmissionId!)).userDataTag });
    expect(await send(d, { action: 'REPLACE' })).toMatchObject({ httpStatus: 409, body: { code: 'RELEASE_FIRST' } });
  });

  it('a late acceptance of the first send counts, while the second waits or after it was rejected', async () => {
    for (const second of ['waiting', 'REJECTED', 'ACCEPTED too']) {
      const d = await sent();
      await answers(d, 'REJECTED', REASON);
      await transmitReleaseNative(d.args);
      const tx = (await releaseNow(d.id)).lastTransmissionId!;
      if (second === 'REJECTED') await answers({ ...d, tx }, 'REJECTED', { reason: 'ALREADY ON FILE' });
      await answers(d, 'ACCEPTED');
      expect(await releaseNow(d.id)).toMatchObject({ status: 'ACCEPTED', cbpState: 'ON_FILE', pendingAction: null, acceptedVersion: { transmissionId: d.tx } });
      // The second one's own answer still comes.
      await answers({ ...d, tx }, second === 'ACCEPTED too' ? 'ACCEPTED' : 'REJECTED', { reason: 'ALREADY ON FILE' });
      expect(await releaseNow(d.id)).toMatchObject({ status: 'ACCEPTED', acceptedVersion: { transmissionId: second === 'ACCEPTED too' ? tx : d.tx } });
      expect(await send(d)).toMatchObject({ httpStatus: 202, body: { releaseRequested: false } });
    }
  });

  it('staff can settle a second send when all CBP sent is the first rejection again', async () => {
    for (const status of ['UNKNOWN', 'SENT']) {
      const d = await sent();
      await answers(d, 'REJECTED', REASON);
      if (status === 'UNKNOWN') await unclear(() => transmitReleaseNative(d.args));
      else await transmitReleaseNative(d.args);
      const tx = (await releaseNow(d.id)).lastTransmissionId!;
      expect(await txNow(tx)).toMatchObject({ status });
      if (status === 'SENT') expect(await settle(tx, d.userId)).toMatchObject({ ok: false, code: 'NOT_UNKNOWN' });
      expect(await answers(d, 'REJECTED', { ...REASON, tag: null })).toBeNull();
      const asked = await settle(tx, d.userId) as { code: string; messages: Array<{ id: string }> };
      expect(asked).toMatchObject({ code: 'REVIEW_MESSAGES' });
      expect(await settle(tx, d.userId, asked.messages.map((m) => m.id))).toEqual({ ok: true, status: 'NOT_RECEIVED' });
      expect(await releaseNow(d.id)).toMatchObject({ status: 'REJECTED', pendingAction: null });
      expect(await transmitReleaseNative(d.args)).toMatchObject({ httpStatus: 202 });
    }
  });

  /** As the edit route does: the number is a column as well. */
  const renumber = async (d: Draft) => {
    const { entryNumber } = await makeEntry(d.orgId, d.userId, d.filerCode);
    await prisma.abiDocument.deleteMany({ where: { orgId: d.orgId, entryNumber } });
    await edit(d.id, (p) => { p.entryNumber = entryNumber; });
    await prisma.abiDocument.update({ where: { id: d.id }, data: { entryNumber } });
    return { ...d, bare: entryNumber!.replace(/-/g, '') };
  };
  const last = async (d: Draft) => (await releaseNow(d.id)).lastTransmissionId!;
  const tagOf = async (d: Draft) => (await txNow((await entryNow(d.id)).lastTransmissionId!)).userDataTag;
  /** Sent, and settled by our staff as not received. */
  async function lost() {
    const d = await draft();
    await unclear(() => transmitReleaseNative(d.args));
    const tx = await last(d);
    await settle(tx, d.userId);
    return { ...d, tx };
  }
  async function rejected() {
    const d = await sent();
    await answers(d, 'REJECTED', REASON);
    return d;
  }

  it('a cancellation of a number the entry no longer has leaves the entry alone', async () => {
    for (const start of [lost, async () => { const d = await rejected(); await giveUp(d); return d; }]) {
      const old = await start();
      const d = await renumber(old);
      await send(d);
      for (const app of ['SX', 'AX']) await says({ app, verdict: 'ACCEPTED', entryNumber: d.bare, tag: await tagOf(d) });
      await notices(old, notice('23', '030527'), notice('26', '030527'));
      expect(await entryNow(d.id)).toMatchObject({ status: 'ACCEPTED', cargoReleaseStatus: 'ACCEPTED' });
      expect((await told(d.id)).join()).not.toMatch(/CBP cancelled entry/);
      expect(await told(d.id)).toContain('CBP cancelled an entry number you no longer use');
      expect(await send(d, { action: 'REPLACE' })).toMatchObject({ httpStatus: 202 });
    }
  });

  it('a cancelled old number never comes back as the release', async () => {
    const old = await rejected();
    const d = await renumber(old);
    await transmitReleaseNative(d.args);
    await answers({ ...d, tx: await last(d) }, 'REJECTED', { reason: 'X' });
    const { userDataTag: tag } = await txNow(old.tx);
    await says({ app: 'SO', entryNumber: old.bare, tag, notices: [notice('25', '030127'), notice('23', '030527')] });
    expect(await releaseNow(d.id)).toMatchObject({ status: 'REJECTED', cbpState: 'NOT_ON_FILE', entryNumber: d.bare });
    expect(await entryNow(d.id)).toMatchObject({ status: 'DRAFT' });
    expect(await giveUp(d)).toMatchObject({ httpStatus: 200 });
    expect(await send(d)).toMatchObject({ httpStatus: 202, body: { releaseRequested: true } });
  });

  it('releases accepted under two numbers: the user is told, and nothing more goes', async () => {
    for (const order of ['old first', 'new first', 'old by notice']) {
      const old = await lost();
      const d = await renumber(old);
      await transmitReleaseNative(d.args);
      const now = { ...d, tx: await last(d) };
      const steps = [() => (order === 'old by notice' ? notices(old, RELEASED) : answers(old, 'ACCEPTED')), () => answers(now, 'ACCEPTED')];
      if (order !== 'old first') steps.reverse();
      await steps[0]();
      if (order === 'old first') expect(await send(d)).toMatchObject({ httpStatus: 409, body: { code: 'RELEASE_FIRST' } }); // the other is still out
      await steps[1]();
      expect(await told(d.id)).toContain('CBP has two filings for one entry');
      expect(await releaseNow(d.id)).toMatchObject({ entryNumber: order === 'old first' ? old.bare : d.bare });
      expect(await send(d)).toMatchObject({ httpStatus: 409, body: { code: 'RELEASE_FIRST' } });
    }
  });

  it("follows the number CBP took: the release's notices stay the release's", async () => {
    const old = await rejected();
    const d = await renumber(old);
    await transmitReleaseNative(d.args);
    await answers({ ...d, tx: await last(d) }, 'REJECTED', { reason: 'X' });
    await answers(old, 'ACCEPTED');
    expect(await releaseNow(d.id)).toMatchObject({ entryNumber: old.bare, cbpState: 'ON_FILE' });
    const number = ((await txNow(old.tx)).payloadSnapshot as Json).payload.entryNumber;
    await edit(d.id, (p) => { p.entryNumber = number; });
    await prisma.abiDocument.update({ where: { id: d.id }, data: { entryNumber: number } });
    expect(await send(old)).toMatchObject({ httpStatus: 202, body: { releaseRequested: false } });
    expect(await notices(old, RELEASED)).toMatchObject({ entityType: 'cargo_release' });
    expect(await releaseNow(d.id)).toMatchObject({ releaseDate: '20270301' });
  });

  it('nothing goes after an answer we could not place, but a plain late rejection leaves it free', async () => {
    const d = await lost();
    const { userDataTag: tag } = await txNow(d.tx);
    expect(await says({ app: 'SX', verdict: 'ACCEPTED', entryNumber: 'ZZZ99999999', tag })).toBeNull();
    expect(await send(d)).toMatchObject({ httpStatus: 409 });
    const free = await lost();
    await answers(free, 'REJECTED', REASON);
    expect(await send(free)).toMatchObject({ httpStatus: 202, body: { releaseRequested: true } });
  });

  it('a notice put the wrong send on file: its rejection moves that to the one before, or is told', async () => {
    const first = await lost();
    await edit(first.id, (p) => { p.manifest[0].invoices[0].items[0].values.totalValueOfGoods += 500; });
    await transmitReleaseNative(first.args);
    const second = { ...first, tx: await last(first) };
    await notices(first, notice('97', '030127'));
    await answers(second, 'REJECTED', { reason: 'ALREADY ON FILE' });
    expect(await releaseNow(first.id)).toMatchObject({ cbpState: 'ON_FILE', acceptedVersion: { transmissionId: first.tx } });
    await flagUnansweredTransmissions({ abi: true, air: true });
    expect(await txNow(first.tx)).toMatchObject({ alertedFor: 'LATE' });

    const only = await sent();
    await notices(only, notice('97', '030127'));
    await answers(only, 'REJECTED', REASON);
    expect(await releaseNow(only.id)).toMatchObject({ cbpState: 'ON_FILE' });
    expect(await told(only.id)).toContain('CBP contradicts itself about a release');
  });

  it('a new number is no way around a summary CBP may have', async () => {
    const d = await draft();
    await unclear(() => send(d));
    const { lastTransmissionId } = await entryNow(d.id);
    await settle(lastTransmissionId!, d.userId);
    const { userDataTag: tag } = await txNow(lastTransmissionId!);
    for (const app of ['SX', 'AX']) await says({ app, verdict: 'ACCEPTED', entryNumber: d.bare, tag });
    expect(await transmitReleaseNative((await renumber(d)).args)).toMatchObject({ httpStatus: 409 });
  });

  it('settling a second send while the first is on file tells nobody to send again', async () => {
    for (const start of [rejected, lost]) {
      const d = await start();
      await unclear(() => transmitReleaseNative(d.args));
      const second = await last(d);
      await answers(d, 'ACCEPTED');
      expect(await settle(second, d.userId)).toEqual({ ok: true, status: 'NOT_RECEIVED' });
      await flagUnansweredTransmissions({ abi: true, air: true });
      expect((await told(d.id)).join()).not.toMatch(/did not receive|again/);
      // The next notice is about the one CBP has.
      expect(await notices(d, RELEASED)).toMatchObject({ transmissionId: d.tx });
      await flagUnansweredTransmissions({ abi: true, air: true });
      expect((await txNow(second)).alertedFor).not.toBe('LATE');
    }
  });

  it('an untagged answer that crosses with our staff settling the send still alerts them', async () => {
    const d = await sent();
    const original = prisma.cbpTransmission.updateMany;
    const crossing = vi.spyOn(prisma.cbpTransmission, 'updateMany').mockImplementationOnce((async (args: never) => {
      await prisma.cbpTransmission.update({ where: { id: d.tx }, data: { status: 'NOT_RECEIVED' } });
      return original(args);
    }) as never);
    await answers(d, 'ACCEPTED', { tag: null });
    crossing.mockRestore();
    expect(await txNow(d.tx)).toMatchObject({ status: 'NOT_RECEIVED', lastError: expect.any(String) });
    expect(await releaseNow(d.id)).toMatchObject({ cbpState: 'ON_FILE' });
  });

  /** The entry got number B after a send under A was settled; B went out too. */
  async function twoNumbers(sentB = true) {
    const a = await lost();
    const b = await renumber(a);
    if (sentB) await transmitReleaseNative(b.args);
    return { a, b: { ...b, tx: await last(b) } };
  }
  const END = notice('23', '030527');

  it('the old number is announced as ending, and ends: the entry goes on under its own', async () => {
    for (const sentB of [true, false]) {
      const { a, b } = await twoNumbers(sentB);
      await notices(a, notice('25', '030127'));
      expect((await prisma.notification.findMany({ where: { abiDocumentId: b.id } })).map((n) => n.message).join()).not.toContain((await entryNow(b.id)).entryNumber!);
      await notices(a, END);
      expect(await entryNow(b.id)).toMatchObject({ status: 'DRAFT' });
      expect(await releaseNow(b.id)).toMatchObject({ cbpState: 'NOT_ON_FILE', entryNumber: b.bare, pendingAction: sentB ? 'ADD' : null });
      if (sentB) await answers(b, 'ACCEPTED');
      else expect(await transmitReleaseNative(b.args)).toMatchObject({ httpStatus: 202 });
      if (sentB) expect(await send(b)).toMatchObject({ httpStatus: 202, body: { releaseRequested: false } });
    }
  });

  it('of two numbers CBP has, cancelling one leaves the other, whichever came first', async () => {
    for (const first of ['a', 'b'] as const) for (const ends of ['a', 'b'] as const) {
      const two = await twoNumbers();
      for (const which of first === 'a' ? ['a', 'b'] as const : ['b', 'a'] as const) await answers(two[which], 'ACCEPTED');
      const id = two.b.id;
      const stands = two[ends === 'a' ? 'b' : 'a'];
      await notices(two[ends], END);
      await notices(two[ends], END); // and again
      expect(await entryNow(id)).toMatchObject({ status: 'DRAFT' });
      expect(await releaseNow(id)).toMatchObject({ status: 'ACCEPTED', cbpState: 'ON_FILE', entryNumber: stands.bare, acceptedVersion: { transmissionId: stands.tx } });
      expect((await told(id)).filter((t) => t === 'CBP cancelled one of two entry numbers')).toHaveLength(1);
      const { payload } = (await txNow(stands.tx)).payloadSnapshot as Json;
      await prisma.abiDocument.update({ where: { id }, data: { payload, entryNumber: payload.entryNumber } });
      expect(await send(two.b)).toMatchObject({ httpStatus: 202, body: { releaseRequested: false } });
    }
  });

  it('an acceptance that comes after CBP cancelled that number counts for nothing', async () => {
    const { a, b } = await twoNumbers(false);
    await notices(a, END);
    await answers(a, 'ACCEPTED');
    expect(await releaseNow(b.id)).toMatchObject({ cbpState: 'NOT_ON_FILE' });
    expect(await send(b)).toMatchObject({ httpStatus: 202, body: { releaseRequested: true } });
  });

  it('a cancellation ends every send under that number', async () => {
    const a = await lost();
    await transmitReleaseNative(a.args);
    await answers({ ...a, tx: await last(a) }, 'REJECTED', { reason: 'ALREADY ON FILE' });
    const b = await renumber(a);
    await transmitReleaseNative(b.args);
    await answers({ ...b, tx: await last(b) }, 'ACCEPTED');
    await answers(a, 'ACCEPTED');
    expect(await send(b)).toMatchObject({ httpStatus: 409 });
    await notices(a, END);
    expect(await send(b)).toMatchObject({ httpStatus: 202, body: { releaseRequested: false } });
  });

  it('a notice after the second send was rejected is about the first', async () => {
    const d = await lost();
    await transmitReleaseNative(d.args);
    await answers({ ...d, tx: await last(d) }, 'REJECTED', { reason: 'ALREADY ON FILE' });
    await notices(d, RELEASED);
    expect(await releaseNow(d.id)).toMatchObject({ releaseDate: '20270301', acceptedVersion: { transmissionId: d.tx } });
    await flagUnansweredTransmissions({ abi: true, air: true });
    expect(await txNow(d.tx)).toMatchObject({ alertedFor: 'LATE' });
  });

  it('a send CBP rejected late is never taken for the one it has', async () => {
    const d = await lost();
    await answers(d, 'REJECTED', REASON);
    await transmitReleaseNative(d.args);
    const tx = await last(d);
    await notices(d, notice('97', '030127'));
    await answers({ ...d, tx }, 'REJECTED', { reason: 'X' });
    expect(await told(d.id)).toContain('CBP contradicts itself about a release');
  });

  it('a summary under an old number that CBP cancels does not end the entry either', async () => {
    const a = await draft();
    await send(a);
    const tag = await tagOf(a);
    await says({ app: 'SX', verdict: 'ACCEPTED', entryNumber: a.bare, tag });
    await says({ app: 'AX', verdict: 'REJECTED', entryNumber: a.bare, tag, ...REASON });
    const b = await renumber(a);
    await send(b);
    await notices(a, END);
    expect(await entryNow(b.id)).toMatchObject({ status: 'SENT' });
    expect(await told(b.id)).toContain('CBP cancelled an entry number you no longer use');
  });
});

describe("another agency's status on a release sent before its summary", () => {
  it.each(['with our tag', 'without it'])('lands on the entry, %s', async (how) => {
    const d = await accepted();
    vi.mocked(responses.summarizeResponse).mockRestore();
    const lines = buildBatch({
      sender: { siteCode: '2704', idCode: d.filerCode, password: 'X' }, appId: 'SO',
      blocks: [{ port: '2704', filerCode: d.filerCode, transactionLines: [
        wire(SO10, { entryFilerCode: d.filerCode, entryNumber: d.bare.slice(3), districtPortOfEntry: '2704', entryTypeCode: '01', importerOfRecordNumber: '26-164751100' }),
        wire(SO70, { governmentAgencyCode: 'FDA', governmentAgencyProgramCode: 'COS', statusActionDate: '121826', statusActionTime: '1000', lineLevelStatusCode: '02', beginningCbpLine: '001', beginningPgaLine: '001', endingCbpLine: '001', endingPgaLine: '001', pgaProcessingGroupVersion: '04' }),
      ] }],
    });
    const tag = how === 'with our tag' ? (await txNow(d.tx)).userDataTag : null;
    const { id } = await prisma.cbpInboundMessage.create({ data: { environment: 'MOCK', application: 'SO', rawText: lines.join('\n'), mqMessageId: randomUUID(), userDataTag: tag } });
    await handle(id);
    expect(await prisma.pgaStatusEvent.findMany({ where: { abiDocumentId: d.id } })).toMatchObject([{ agencyCode: 'FDA', lineStatusCode: '02' }]);
    expect((await entryNow(d.id)).pgaSummary).toMatchObject({ state: 'ACTION' });
    expect((await told(d.id)).at(-1)).toMatch(/FDA hold/);
  });
});
