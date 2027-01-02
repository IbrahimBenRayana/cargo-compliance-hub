/** The server is lost and yesterday's backup restored: nothing is filed, numbered or charged twice. The backup is a real copy of the database. */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const storage = await vi.hoisted(async () => {
  const { startFakeStorage } = await import('../../__dbtests__/fakeStorage.js');
  const s = await startFakeStorage();
  Object.assign(process.env, {
    OFFSITE_COPY: 'on', OFFSITE_COPY_URL: s.config.url, OFFSITE_COPY_TOKEN: s.config.token,
    OFFSITE_COPY_PREFIX: 'test', OFFSITE_COPY_PUBLIC_KEY: s.config.publicKey,
  });
  return s;
});
const { chargeSavedCard } = vi.hoisted(() => ({ chargeSavedCard: vi.fn(async (_c: { amountCents: number }) => ({ status: 'paid', paymentIntentId: 'pi_test' })) }));
vi.mock('../stripe.js', async (original) => ({ ...(await original<object>()), chargeSavedCard, stripeConfigured: () => true }));
vi.mock('../email.js', async (original) => ({ ...(await original<object>()), sendMail: vi.fn(async () => true) }));

import { prisma } from '../../config/database.js';
import { makeAirBill, makeEntry, makeInbond, makeIsf, makeOrg } from '../../__dbtests__/fixtures.js';
import { MockTransport } from '../../abi-engine/transport/mockTransport.js';
import { AIR_REFUSAL, SN_ACCEPTED } from '../cbp/__dbtests__/lateAnswers.js';
import { airEnvelopeKeys } from '../cbp/airAmsVerdicts.js';
import { CbpTransportUnavailableError } from '../cbp/guardedTransport.js';
import { pullInbound } from '../cbp/inbound.js';
import * as inboundJob from '../cbp/inboundJob.js';
import { transmitAirHouse } from '../cbp/nativeAirAms.js';
import { transmitEntryNative } from '../cbp/nativeEntry.js';
import { transmitInbondAdd, transmitInbondEvent } from '../cbp/nativeInbond.js';
import { transmitIsfNative } from '../cbp/nativeIsf.js';
import { giveUpRelease, transmitReleaseNative } from '../cbp/nativeRelease.js';
import * as recordCopy from '../cbp/recordCopy.js';
import * as responses from '../cbp/responses.js';
import { STUCK_AFTER_MS, sweepStuckSends } from '../cbp/stuckSends.js';
import { cbpTransport } from '../cbp/transport.js';
import { testFile } from '../dis/certFiles.js';
import { sendDocument } from '../dis/entry.js';
import { sha256 } from '../dis/file.js';
import { uploadsDir } from '../docExtraction/store.js';
import { drawEntryNumber } from '../entryNumberBlocks.js';
import { HELD_AFTER_RESTORE, sweepUnsettledCharges } from '../shipmentBilling.js';
import { copyOffsite } from '../offsiteCopy.js';
import { linesOf, readCopies, reportRestore, settleRestore } from '../settleRestore.js';

const live = new URL(process.env.DATABASE_URL!);
const name = live.pathname.slice(1);
const onServer = async (...statements: string[]) => {
  await prisma.$disconnect();
  const client = new pg.Client({ connectionString: Object.assign(new URL(live.href), { pathname: '/postgres' }).href });
  await client.connect();
  try { for (const sql of statements) await client.query(sql); } finally { await client.end(); }
};
const backUp = () => onServer(`DROP DATABASE IF EXISTS ${name}_bak`, `CREATE DATABASE ${name}_bak TEMPLATE ${name}`);
const loseServerAndRestore = () => onServer(`DROP DATABASE ${name} WITH (FORCE)`, `CREATE DATABASE ${name} TEMPLATE ${name}_bak`);

const copiesNow = async () => (await storage.copies()).map((c) => JSON.stringify(c)).join('\n');
const settle = async () => {
  const said: string[] = [];
  await settleRestore(await readCopies((await copiesNow()).split('\n')), (line) => said.push(line));
  return said;
};
const state = () => prisma.offsiteCopyState.findUniqueOrThrow({ where: { id: 1 } });
const isfNow = (id: string) => prisma.filing.findUniqueOrThrow({ where: { id } });
const sendsOf = (entityId: string) => prisma.cbpTransmission.findMany({ where: { entityId }, orderBy: { createdAt: 'asc' } });

/** An organization that pays each accepted shipment by card. */
async function payingOrg() {
  const made = await makeOrg();
  await prisma.plan.upsert({ where: { id: 'test' }, update: {}, create: { id: 'test', name: 'Test', perFilingCents: 100, capabilities: [], features: [] } });
  await prisma.subscription.create({ data: { orgId: made.org.id, planId: 'test', status: 'card_on_file', stripeCustomerId: made.org.id, defaultPaymentMethodId: 'pm', isfCents: 4500, entryLinkedCents: 100, entryOnlyCents: 100 } });
  return made;
}
const sendIsf = (filing: { id: string; orgId: string; createdById: string }, action: 'ADD' | 'REPLACE' = 'ADD', edits?: object) =>
  transmitIsfNative({ filingId: filing.id, orgId: filing.orgId, userId: filing.createdById, action, ...(edits && { edits }) } as never);
/** CBP accepts the last send of this record. */
async function accept(entityId: string) {
  const transport = new MockTransport();
  transport.prime(SN_ACCEPTED((await sendsOf(entityId)).at(-1)!.userDataTag).split('\n'));
  await pullInbound({ transport, environment: 'MOCK' });
  await inboundJob.dispatchStored('MOCK');
}

/** A message from CBP, stored and copied as the pull does it; not handled yet. */
async function comes(message: { application: string; rawText: string; userDataTag?: string }) {
  const data = { environment: 'MOCK' as const, mqMessageId: randomUUID(), receivedAt: new Date(), ...message };
  await prisma.cbpInboundMessage.create({ data });
  await copyOffsite('received', { ...data });
}
/** What CBP says of an entry; needs readableAnswers. */
const entryAnswer = (application: 'AX' | 'SX', { userDataTag, entryNumber }: { userDataTag: string; entryNumber: string | null }) =>
  comes({ application, userDataTag, rawText: JSON.stringify({ application, verdict: 'ACCEPTED', conditions: [], keys: { entryNumber }, narrative: '' }) });
const readableAnswers = () => vi.spyOn(responses, 'summarizeResponse').mockImplementation((_app, lines) => JSON.parse(lines.join('\n')));
const handle = () => inboundJob.dispatchStored('MOCK');
const sendEntry = (entry: { id: string; orgId: string; userId: string }, action: 'ADD' | 'REPLACE' = 'ADD') =>
  transmitEntryNative({ docId: entry.id, orgId: entry.orgId, userId: entry.userId, action, acknowledgeWarnings: true });
const entryNow = (id: string) => prisma.abiDocument.findUniqueOrThrow({ where: { id } });

beforeAll(() => prisma.offsiteCopyState.update({ where: { id: 1 }, data: { nextNumber: 1, maybeStored: false, skippedOne: false, restoredAt: null } }));
beforeEach(() => { vi.restoreAllMocks(); chargeSavedCard.mockClear(); });
afterAll(async () => { await onServer(`DROP DATABASE IF EXISTS ${name}_bak`); await storage.stop(); });

/** A stored paper of an entry, and sending it to CBP. */
async function storePaper(entry: { id: string; orgId: string; userId: string }) {
  const bytes = Buffer.concat([testFile('pdf').bytes, Buffer.from(`\n%${randomUUID()}`)]);
  const file = path.join(uploadsDir(), `${randomUUID()}.pdf`);
  fs.mkdirSync(uploadsDir(), { recursive: true });
  fs.writeFileSync(file, bytes);
  const document = await prisma.document.create({ data: { orgId: entry.orgId, uploadedById: entry.userId, fileName: 'invoice.pdf', fileType: 'application/pdf', fileSizeBytes: bytes.length, storagePath: path.basename(file), documentType: 'commercial_invoice', sha256: sha256(bytes), links: { create: { entityType: 'abi_document', entityId: entry.id } } } });
  return { bytes, file, document };
}
const sendPaper = (entry: { id: string; orgId: string; userId: string }, documentId: string, submissionId = randomUUID(), over: object = {}) =>
  sendDocument({ id: entry.userId, orgId: entry.orgId, isPlatformAdmin: false } as never, entry.id, { submissionId, documentId, label: 'COMMERCIAL_INVOICE', agencies: [], request: { kind: 'unsolicited' }, ...over } as never, {} as never);

describe('a document sent to CBP since the backup', () => {
  const onFile = async () => {
    const { org, user, filerCode } = await payingOrg();
    return makeEntry(org.id, user.id, filerCode, { status: 'ACCEPTED', cbpState: 'ON_FILE', entrySummaryStatus: 'ACCEPTED' });
  };

  it('comes back as sent, and is not sent a second time', async () => {
    const entry = await onFile();
    const { file, document } = await storePaper(entry);
    try {
      await backUp();
      const submissionId = randomUUID();
      expect(await sendPaper(entry, document.id, submissionId)).toMatchObject({ httpStatus: 202 });
      const [tx] = await sendsOf(submissionId);
      await loseServerAndRestore();
      expect(await prisma.disSubmission.count({ where: { id: submissionId } })).toBe(0);
      const said = await settle();

      expect(await prisma.disSubmission.findUniqueOrThrow({ where: { id: submissionId } })).toMatchObject({ documentId: document.id, abiDocumentId: entry.id, state: 'WAITING' });
      expect((await sendsOf(submissionId)).map((t) => [t.id, t.userDataTag])).toEqual([[tx.id, tx.userDataTag]]);
      expect(await sendPaper(entry, document.id)).toMatchObject({ httpStatus: 409, body: { code: 'DIS_ALREADY_SENT' } });
      expect(said.filter((l) => /^(FILE NOT HERE|NOT PUT BACK)/.test(l) && l.includes(document.fileName))).toEqual([]);
    } finally { fs.rmSync(file, { force: true }); }
  });

  it('is still known to be named by the correction sent after it', async () => {
    const entry = await onFile();
    await prisma.abiDocument.update({ where: { id: entry.id }, data: { releaseRequested: true, cargoReleaseStatus: 'ACCEPTED', acceptedVersion: { payload: entry.payload, releaseRequested: true } as never } });
    const { file, document } = await storePaper(entry);
    try {
      await backUp();
      const submissionId = randomUUID();
      expect(await sendPaper(entry, document.id, submissionId, { forCorrection: true })).toMatchObject({ httpStatus: 202 });
      const correction = await transmitEntryNative({ docId: entry.id, orgId: entry.orgId, userId: entry.userId, action: 'REPLACE', acknowledgeWarnings: true });
      expect(correction.httpStatus, JSON.stringify(correction.body)).toBe(202);
      const [tx] = await sendsOf(entry.id);
      await loseServerAndRestore();
      await settle();
      expect(await prisma.disSubmission.findUniqueOrThrow({ where: { id: submissionId } })).toMatchObject({ carriedBy: tx.id });
    } finally { fs.rmSync(file, { force: true }); }
  });

  it('says where its file is when that was lost, and the copy has it whole', async () => {
    const entry = await onFile();
    await backUp();
    const { bytes, file, document } = await storePaper(entry);
    try {
      const submissionId = randomUUID();
      expect(await sendPaper(entry, document.id, submissionId)).toMatchObject({ httpStatus: 202 });
      fs.rmSync(file);
      await loseServerAndRestore();
      const said = await settle();
      const { fileName } = await prisma.disSubmission.findUniqueOrThrow({ where: { id: submissionId } });
      const line = said.find((l) => l.startsWith(`FILE NOT HERE: ${fileName}`));
      expect(line).toBeDefined();
      const copy = (await storage.copies()).find((c) => c.number === Number(/copy (\d+)/.exec(line!)![1])) as unknown as { file: { base64: string; sha256: string } };
      expect(Buffer.from(copy.file.base64, 'base64').equals(bytes)).toBe(true);

      // The same file added again is still the one CBP got.
      const again = await storePaper(entry);
      try {
        fs.writeFileSync(again.file, bytes);
        await prisma.document.update({ where: { id: again.document.id }, data: { sha256: sha256(bytes), fileSizeBytes: bytes.length } });
        expect(await sendPaper(entry, again.document.id)).toMatchObject({ httpStatus: 409, body: { code: 'DIS_ALREADY_SENT' } });
      } finally { fs.rmSync(again.file, { force: true }); }
    } finally { fs.rmSync(file, { force: true }); }
  });
});

describe('what was sent since the backup', () => {
  it('comes back as it was: an ISF made, filed, accepted and changed after it', async () => {
    const { org, user } = await payingOrg();
    await backUp();
    const { id } = await makeIsf(org.id, user.id);
    await sendIsf(await isfNow(id));
    await accept(id);
    await sendIsf(await isfNow(id), 'REPLACE', { vesselName: 'NEW VESSEL' });
    await accept(id);
    const [before, sends] = [await isfNow(id), await sendsOf(id)];
    expect(before).toMatchObject({ status: 'accepted', cbpState: 'ON_FILE' });
    expect(before.amendedAt).not.toBeNull();

    await loseServerAndRestore();
    expect(await prisma.filing.count({ where: { id } })).toBe(0);
    await settle();

    // Only when the answers come between the sends, as they did: a changed ISF is billed for its first acceptance.
    expect(await prisma.shipmentCharge.findUnique({ where: { filingId: id } })).toMatchObject({ lastError: HELD_AFTER_RESTORE });
    const when = expect.any(Date);
    expect(await isfNow(id)).toEqual({ ...before, acceptedAt: when, amendedAt: when, updatedAt: when });
    expect((await sendsOf(id)).map(({ id: tx, status, wireText }) => ({ tx, status, wireText }))).toEqual(sends.map(({ id: tx, status, wireText }) => ({ tx, status, wireText })));
  });

  it('is not charged again: that is left to a person', async () => {
    const { org, user } = await payingOrg();
    const isf = await makeIsf(org.id, user.id);
    await sendIsf(isf);
    await backUp(); // sent before it, answered after it
    await accept(isf.id);
    expect(chargeSavedCard).toHaveBeenCalledTimes(1);

    await loseServerAndRestore();
    const said = await settle();
    await sweepUnsettledCharges();
    expect(chargeSavedCard).toHaveBeenCalledTimes(1);
    expect(await prisma.shipmentCharge.findUniqueOrThrow({ where: { filingId: isf.id } })).toMatchObject({ status: 'skipped', amountCents: 4500, lastError: HELD_AFTER_RESTORE });
    expect(said).toContainEqual(expect.stringMatching(new RegExp(`CHECK IN STRIPE: ISF ${isf.id}, \\$45.00`)));

    // What is filed from now on is charged as always.
    const next = await makeIsf(org.id, user.id);
    await sendIsf(next);
    await accept(next.id);
    expect(chargeSavedCard).toHaveBeenCalledTimes(2);
  });

  it('is not charged again when a charge was being tried at the backup', async () => {
    const { org, user } = await payingOrg();
    const isf = await makeIsf(org.id, user.id);
    await prisma.shipmentCharge.create({ data: { orgId: org.id, filingId: isf.id, planId: 'test', amountCents: 4500, status: 'failed', attemptCount: 1 } });
    await backUp();
    await loseServerAndRestore();
    await settle();
    await sweepUnsettledCharges();
    expect(chargeSavedCard).not.toHaveBeenCalled();
  });

  it('cannot be sent again while nobody knows whether CBP has it', async () => {
    const { org, user, filerCode } = await makeOrg();
    const entry = await makeEntry(org.id, user.id, filerCode);
    await backUp();
    const args = { docId: entry.id, orgId: org.id, userId: user.id, action: 'ADD' as const, acknowledgeWarnings: true };
    await transmitEntryNative(args);
    await loseServerAndRestore();
    const said = await settle();

    const [tx] = await sendsOf(entry.id);
    expect(tx).toMatchObject({ status: 'UNKNOWN', sendProtocol: 2, sendStartedAt: expect.any(Date), priorState: { status: 'DRAFT' } });
    expect(await prisma.abiDocument.findUniqueOrThrow({ where: { id: entry.id } })).toMatchObject({ status: 'SENT', pendingAction: 'ADD', lastTransmissionId: tx.id, sentAt: expect.any(Date) });
    expect(said).toContainEqual(expect.stringContaining(`CHECK IN ACE: entry ${tx.entryNumber}`));
    const send = vi.spyOn(cbpTransport, 'send');
    expect(await transmitEntryNative(args)).toMatchObject({ httpStatus: 409 });
    expect(send).not.toHaveBeenCalled();
  });

  it('knows that a send the bridge refused never reached CBP, once it was sent again', async () => {
    const { org, user } = await makeOrg();
    const isf = await makeIsf(org.id, user.id, { houseBol: 'REFUSEDONCE' });
    await backUp();
    vi.spyOn(cbpTransport, 'send').mockRejectedValueOnce(new CbpTransportUnavailableError('refused'));
    await sendIsf(isf);
    await sendIsf(isf);
    await loseServerAndRestore();
    const said = await settle();
    expect((await sendsOf(isf.id)).map((t) => t.status)).toEqual(['NOT_RECEIVED', 'UNKNOWN']);
    expect(said.filter((l) => l.includes('CHECK IN ACE') && l.includes(isf.houseBol!))).toHaveLength(1);
  });

  it('includes what was leaving at the moment of the backup', async () => {
    const { org, user } = await makeOrg();
    const isf = await makeIsf(org.id, user.id);
    const { readRecord } = await vi.importActual<typeof recordCopy>('../cbp/recordCopy.js');
    vi.spyOn(recordCopy, 'readRecord').mockImplementationOnce(async (...of) => { await backUp(); return readRecord(...of); });
    expect(await sendIsf(isf)).toMatchObject({ httpStatus: 202 });
    await loseServerAndRestore();
    expect(await sendsOf(isf.id)).toMatchObject([{ status: 'QUEUED', sendStartedAt: null }]);
    expect(await reportRestore(await readCopies((await copiesNow()).split('\n')))).toContainEqual(expect.stringContaining('Being sent when the backup was made'));
    await settle();
    await sweepStuckSends(new Date(Date.now() + STUCK_AFTER_MS + 60_000));
    expect(await sendsOf(isf.id)).toMatchObject([{ status: 'UNKNOWN', sendStartedAt: expect.any(Date) }]);
    expect(await isfNow(isf.id)).toMatchObject({ pendingAction: 'ADD' });
  });

  it('comes back with its approval, used: also one given after the backup', async () => {
    const { org, user, filerCode } = await makeOrg();
    await prisma.organization.update({ where: { id: org.id }, data: { approvalScope: 'ENTRIES' } });
    await prisma.user.update({ where: { id: user.id }, data: { mfaEnabled: true } });
    const { id: approverId } = await prisma.filingApprover.create({ data: { orgId: org.id, userId: user.id, isLicenceHolder: true } });
    const make = () => makeEntry(org.id, user.id, filerCode);
    const [before, after] = [await make(), await make()];
    const send = (entry: { id: string }, by: 'API' | 'APP') => transmitEntryNative({ docId: entry.id, orgId: org.id, userId: user.id, action: 'ADD', acknowledgeWarnings: true, sendAs: { by } });
    const approve = async (entry: { id: string }) => {
      expect(await send(entry, 'API')).toMatchObject({ httpStatus: 409, body: { code: 'APPROVAL_NEEDED' } });
      await prisma.filingApproval.updateMany({ where: { entityId: entry.id, status: 'REQUESTED' }, data: { status: 'APPROVED', approverId, decidedById: user.id, decidedByName: 'Lee Holder', decidedAt: new Date() } });
    };
    await approve(before);
    const stale = await make();
    await approve(stale);
    await backUp();
    // Replaced after the backup: it must not come back to life.
    await prisma.filingApproval.updateMany({ where: { entityId: stale.id }, data: { status: 'CANCELLED' } });
    await approve(stale);
    await approve(after);
    for (const entry of [before, after, stale]) expect(await send(entry, 'APP')).toMatchObject({ httpStatus: 202 });
    const approvals = () => prisma.filingApproval.findMany({ where: { orgId: org.id }, orderBy: { id: 'asc' } });
    const was = await approvals();
    expect(was.map((a) => a.status)).toSatisfy((all: string[]) => all.filter((s) => s === 'USED').length === 3 && all.filter((s) => s === 'CANCELLED').length === 1);
    await loseServerAndRestore();
    expect((await approvals()).map((a) => a.status)).toEqual(['APPROVED', 'APPROVED']);
    await settle();
    const when = expect.any(Date);
    expect(await approvals()).toEqual(was.map((a) => (a.status === 'CANCELLED' ? { ...a, updatedAt: when, endedWhy: expect.stringContaining('when a backup was restored') } : a)));
    for (const entry of [before, after]) expect((await sendsOf(entry.id))[0].approvalId).toBe(was.find((a) => a.entityId === entry.id)!.id);
  });

  it('includes in-bonds and air waybills', async () => {
    const { org, user } = await makeOrg();
    await backUp();
    const inbond = await makeInbond(org.id, user.id);
    const bill = await makeAirBill(org.id, user.id);
    expect(await transmitInbondAdd({ filingId: inbond.id, orgId: org.id, userId: user.id, isPlatformAdmin: true })).toMatchObject({ httpStatus: 202 });
    expect(await transmitAirHouse({ waybillId: bill.id, orgId: org.id, userId: user.id, isPlatformAdmin: true } as never, 'FRI')).toMatchObject({ httpStatus: 202 });
    await loseServerAndRestore();
    await settle();
    expect(await prisma.inbondFiling.findUniqueOrThrow({ where: { id: inbond.id } })).toMatchObject({ pendingAction: 'ADD' });
    expect(await prisma.airHouseWaybill.findUniqueOrThrow({ where: { id: bill.id } })).toMatchObject({ status: 'SENT', aceRecord: true });
  });

  it('is kept and reported when its organization is not in the backup', async () => {
    await backUp();
    const { org, user } = await makeOrg();
    const isf = await makeIsf(org.id, user.id);
    await sendIsf(isf);
    await loseServerAndRestore();
    const said = await settle();
    expect(await sendsOf(isf.id)).toMatchObject([{ status: 'UNKNOWN', orgId: null }]);
    expect(said).toContainEqual(expect.stringMatching(new RegExp(`COULD NOT PUT BACK: ISF ${isf.houseBol}.*\\(error 23503\\)$`)));
    expect(said).toContainEqual(expect.stringMatching(new RegExp(`NOT PUT BACK: ISF ${isf.houseBol}`)));
  });
});

describe('entry numbers', () => {
  it('assigned since the backup are never assigned again', async () => {
    const { org, filerCode } = await makeOrg();
    await prisma.entryNumberBlock.create({ data: { orgId: org.id, filerCode, rangeStart: 100, rangeEnd: 199, nextSequence: 100 } });
    await drawEntryNumber(org.id);
    await backUp();
    const lost = [await drawEntryNumber(org.id), await drawEntryNumber(org.id)];
    await loseServerAndRestore();
    const said = await settle();
    expect((await drawEntryNumber(org.id)).sequence).toBe('0000103');
    for (const { entryNumber } of lost) expect(said).toContainEqual(expect.stringContaining(`CHECK IN ACE: entry number ${entryNumber}`));
  });

  it('are reported when their block is not in the backup', async () => {
    const { org, filerCode } = await makeOrg();
    await backUp();
    await prisma.entryNumberBlock.create({ data: { orgId: org.id, filerCode, rangeStart: 100, rangeEnd: 199, nextSequence: 100 } });
    const { entryNumber } = await drawEntryNumber(org.id);
    await loseServerAndRestore();
    expect(await settle()).toContainEqual(expect.stringContaining(`NO BLOCK for entry number ${entryNumber}`));
  });
});

describe('the lock', () => {
  it('stays on until everything is done, and a run that broke off can be repeated', async () => {
    const { org, user } = await makeOrg();
    const isf = await makeIsf(org.id, user.id);
    await backUp();
    await sendIsf(isf);
    await accept(isf.id);
    await loseServerAndRestore();
    const { nextNumber } = await state();
    const once = vi.spyOn(prisma.cbpInboundMessage, 'create').mockRejectedValueOnce(new Error('database went away') as never);
    await expect(settle()).rejects.toThrow('database went away');
    once.mockRestore();
    expect(await state()).toMatchObject({ nextNumber, restoredAt: expect.any(Date) });
    expect(await sendIsf(await makeIsf(org.id, user.id))).toMatchObject({ httpStatus: 502 });

    await settle();
    expect(await isfNow(isf.id)).toMatchObject({ status: 'accepted' });
    expect(await sendsOf(isf.id)).toMatchObject([{ status: 'ACCEPTED' }]);
    expect(await state()).toMatchObject({ nextNumber: storage.files.size + 1, restoredAt: null });
    expect(await sendIsf(await makeIsf(org.id, user.id))).toMatchObject({ httpStatus: 202 });
  });

  it('is not touched by the report, which says what is missing', async () => {
    const { org, user } = await makeOrg();
    const isf = await makeIsf(org.id, user.id);
    await backUp();
    await sendIsf(isf);
    await accept(isf.id);
    await loseServerAndRestore();
    const before = await state();
    const said = await reportRestore(await readCopies((await copiesNow()).split('\n')));
    expect(said[0]).toContain('does not know 1 sends, 1 messages from CBP and 0 entry numbers');
    expect(said).toContainEqual(expect.stringMatching(new RegExp(`Send .* ISF ${isf.houseBol}, CBP answered`)));
    expect(await state()).toEqual(before);
    expect(await sendsOf(isf.id)).toHaveLength(0);
    await settle();
  });
});

describe('harder cases', () => {
  it('an entry leaving at the backup is not charged twice', async () => {
    const { org, user, filerCode } = await payingOrg();
    const entry = await makeEntry(org.id, user.id, filerCode);
    vi.spyOn(cbpTransport, 'send').mockImplementationOnce(async () => { await backUp(); return { messageId: 'm' }; });
    await sendEntry(entry);
    readableAnswers();
    const [tx] = await sendsOf(entry.id);
    await entryAnswer('AX', tx);
    await entryAnswer('SX', tx);
    await handle();
    expect(chargeSavedCard).toHaveBeenCalledTimes(1);
    await loseServerAndRestore();
    expect(await settle()).toContainEqual(expect.stringContaining(`CHECK IN STRIPE: entry ${entry.id}`));
    expect(chargeSavedCard).toHaveBeenCalledTimes(1);
    expect(await entryNow(entry.id)).toMatchObject({ status: 'ACCEPTED' });
  });

  it('CBP refusing the first air report is not taken for an answer to the second', async () => {
    const { org, user } = await makeOrg();
    const bill = await makeAirBill(org.id, user.id);
    const caller = { waybillId: bill.id, orgId: org.id, userId: user.id, isPlatformAdmin: true };
    await backUp();
    await transmitAirHouse(caller, 'FRI');
    const rawText = AIR_REFUSAL(`999-12345675-${bill.hawbNumber}`);
    await comes({ rawText, application: airEnvelopeKeys(rawText.split('\n'), rawText).application! });
    await handle();
    expect(await transmitAirHouse(caller, 'FRI')).toMatchObject({ httpStatus: 202 });
    await loseServerAndRestore();
    await settle();
    expect((await sendsOf(bill.id)).map((t) => t.status)).toEqual(['REJECTED', 'UNKNOWN']);
    expect(await transmitAirHouse(caller, 'FRI')).toMatchObject({ httpStatus: 409 });
  });

  it('a send and an answer that were each copied twice are put back once', async () => {
    const { org, user } = await makeOrg();
    const isf = await makeIsf(org.id, user.id);
    await backUp();
    storage.faults.push('stores-then-drops');
    await sendIsf(isf);
    storage.faults.push('stores-then-drops');
    await accept(isf.id);
    await loseServerAndRestore();
    expect((await settle()).filter((l) => l.includes('PUT BACK'))).toEqual([]);
    expect(await isfNow(isf.id)).toMatchObject({ status: 'accepted' });
  });

  it('a repeated run still says what could not be put back', async () => {
    await backUp();
    const { org, user } = await makeOrg();
    const isf = await makeIsf(org.id, user.id, { houseBol: 'LOSTORG' });
    await sendIsf(isf);
    await accept(isf.id);
    await loseServerAndRestore();
    const once = vi.spyOn(prisma.cbpInboundMessage, 'create').mockRejectedValueOnce(new Error('gone') as never);
    await expect(settle()).rejects.toThrow('gone');
    once.mockRestore();
    expect(await settle()).toContainEqual(expect.stringContaining('NOT PUT BACK: ISF LOSTORG'));
  });

  it('a draft deleted since, and filed anew under the same number, cannot be sent', async () => {
    const { org, user, filerCode } = await makeOrg();
    const deleted = await makeEntry(org.id, user.id, filerCode);
    await backUp();
    await prisma.abiDocument.delete({ where: { id: deleted.id } });
    const { id: _id, ...same } = deleted;
    const filed = await prisma.abiDocument.create({ data: same as never });
    await sendEntry(filed);
    await loseServerAndRestore();
    expect(await settle()).toContainEqual(expect.stringContaining(`SAME NUMBER: draft ${deleted.id}`));
    expect(await entryNow(filed.id)).toMatchObject({ entryNumber: filed.entryNumber, pendingAction: 'ADD' });
    expect((await sendEntry(deleted)).httpStatus).toBeGreaterThanOrEqual(400);
    expect(await sendsOf(deleted.id)).toHaveLength(0);
  });

  it('a draft ISF for a shipment that was filed is pointed out', async () => {
    const { org, user } = await makeOrg();
    const draft = await makeIsf(org.id, user.id, { houseBol: 'FILEDANEW' });
    await backUp();
    await sendIsf(await makeIsf(org.id, user.id, { houseBol: 'FILEDANEW' }));
    await loseServerAndRestore();
    expect(await settle()).toContainEqual(expect.stringContaining(`SAME SHIPMENT: draft ${draft.id}`));
  });

  it('an answer that came before a change, but was handled after it, still counts', async () => {
    const { org, user, filerCode } = await payingOrg();
    const entry = await makeEntry(org.id, user.id, filerCode);
    await backUp();
    readableAnswers();
    await sendEntry(entry);
    const [first] = await sendsOf(entry.id);
    await entryAnswer('AX', first);
    await handle();
    await entryAnswer('SX', first);
    expect(await sendEntry(entry, 'REPLACE')).toMatchObject({ httpStatus: 202 });
    await handle();
    const second = (await sendsOf(entry.id))[1];
    await entryAnswer('AX', second);
    await entryAnswer('SX', second);
    await handle();
    const before = await entryNow(entry.id);
    expect(before).toMatchObject({ status: 'ACCEPTED', cargoReleaseStatus: 'ACCEPTED' });
    await loseServerAndRestore();
    await settle();
    const { status, cargoReleaseStatus, entrySummaryStatus, cbpState, pendingAction } = before;
    expect(await entryNow(entry.id)).toMatchObject({ status, cargoReleaseStatus, entrySummaryStatus, cbpState, pendingAction });
  });

  it('an entry CBP cancelled while a change was leaving stays cancelled', async () => {
    const { org, user, filerCode } = await makeOrg();
    const entry = await makeEntry(org.id, user.id, filerCode);
    await backUp();
    readableAnswers();
    await sendEntry(entry);
    const [tx] = await sendsOf(entry.id);
    await entryAnswer('AX', tx);
    await handle();
    await comes({ application: 'SO', rawText: JSON.stringify({ application: 'SO', verdict: 'INFO', conditions: [], keys: { entryNumber: tx.entryNumber }, notices: [{ code: '23', narrative: 'ENTRY CANCELLED', date: '122526', time: '0101' }] }) });
    expect(await sendEntry(entry, 'REPLACE')).toMatchObject({ httpStatus: 202 });
    await handle();
    const cancelled = { status: 'CANCELLED', cargoReleaseStatus: 'CANCELLED', pendingAction: null };
    expect(await entryNow(entry.id)).toMatchObject(cancelled);
    await loseServerAndRestore();
    await settle();
    expect(await entryNow(entry.id)).toMatchObject(cancelled);
  });

  it('an acceptance copied only after a later change is still listed as perhaps paid', async () => {
    const { org, user } = await payingOrg();
    const isf = await makeIsf(org.id, user.id);
    await backUp();
    await sendIsf(isf);
    const transport = new MockTransport();
    transport.prime(SN_ACCEPTED((await sendsOf(isf.id))[0].userDataTag).split('\n'));
    storage.faults.push('refuses');
    await pullInbound({ transport, environment: 'MOCK' });
    await handle();
    expect(chargeSavedCard).toHaveBeenCalledTimes(1);
    await sendIsf(await isfNow(isf.id), 'REPLACE', { vesselName: 'X' });
    await pullInbound({ transport, environment: 'MOCK' });
    await loseServerAndRestore();
    expect(await settle()).toContainEqual(expect.stringContaining(`CHECK IN STRIPE: ISF ${isf.id}`));
    expect(chargeSavedCard).toHaveBeenCalledTimes(1);
  });

  it('a filing for a client added since the backup comes back, and says that the client is lost', async () => {
    const { org, user } = await makeOrg();
    await backUp();
    const client = await prisma.client.create({ data: { orgId: org.id, name: 'Acme Imports' } });
    const isf = await makeIsf(org.id, user.id, { clientId: client.id });
    expect(await transmitIsfNative({ filingId: isf.id, orgId: org.id, userId: user.id, action: 'ADD', acknowledgeWarnings: true })).toMatchObject({ httpStatus: 202 });
    await loseServerAndRestore();
    expect(await settle()).toContainEqual(expect.stringMatching(/^LINK LOST: the client chosen for /));
    expect(await isfNow(isf.id)).toMatchObject({ clientId: null });
  });

  it('an entry sent before its ISF is linked to it again', async () => {
    const { org, user, filerCode } = await makeOrg();
    await backUp();
    const [isf, unsent] = [await makeIsf(org.id, user.id), await makeIsf(org.id, user.id)];
    const linked = await makeEntry(org.id, user.id, filerCode, { filingId: isf.id });
    const lost = await makeEntry(org.id, user.id, filerCode, { filingId: unsent.id });
    await sendEntry(linked);
    await sendEntry(lost);
    await sendIsf(isf);
    await loseServerAndRestore();
    const said = await settle();
    expect(await entryNow(linked.id)).toMatchObject({ filingId: isf.id });
    expect(said.filter((l) => l.startsWith('LINK LOST'))).toEqual([expect.stringContaining((await sendsOf(lost.id))[0].entryNumber!)]);
  });

  it('an entry sent before its ISF is listed at the price for the two together', async () => {
    const { org, user, filerCode } = await payingOrg();
    await backUp();
    readableAnswers();
    const isf = await makeIsf(org.id, user.id);
    const entry = await makeEntry(org.id, user.id, filerCode, { filingId: isf.id });
    await sendEntry(entry);
    await sendIsf(isf);
    const [tx] = await sendsOf(entry.id);
    await entryAnswer('AX', tx);
    await entryAnswer('SX', tx);
    await handle();
    const chargeNow = () => prisma.shipmentCharge.findUniqueOrThrow({ where: { abiDocumentId: entry.id }, select: { kind: true, linkedFilingId: true, amountCents: true } });
    const before = await chargeNow();
    expect(before).toMatchObject({ kind: 'entry_linked' });
    await loseServerAndRestore();
    await settle();
    expect(await chargeNow()).toEqual(before);
  });

  it('an in-bond event that was refused, and followed by another, can be sent again', async () => {
    const { org, user, filerCode } = await makeOrg();
    const inbond = await makeInbond(org.id, user.id, { status: 'AUTHORIZED', cbpState: 'ON_FILE', filerCode });
    const event = () => prisma.inbondEvent.create({ data: { filingId: inbond.id, action: '1', payload: {}, wireText: 'WP10', occurredAt: new Date() } });
    const [refused, sent] = [await event(), await event()];
    await backUp();
    const caller = { filingId: inbond.id, orgId: org.id, userId: user.id, isPlatformAdmin: true };
    vi.spyOn(cbpTransport, 'send').mockRejectedValueOnce(new CbpTransportUnavailableError('refused'));
    await transmitInbondEvent({ ...caller, eventId: refused.id });
    expect(await transmitInbondEvent({ ...caller, eventId: sent.id })).toMatchObject({ httpStatus: 202 });
    await loseServerAndRestore();
    await settle();
    const statusOf = async (id: string) => (await prisma.inbondEvent.findUniqueOrThrow({ where: { id } })).status;
    expect([await statusOf(refused.id), await statusOf(sent.id)]).toEqual(['RECORDED', 'SENT']);
    expect(await sendsOf(refused.id)).toMatchObject([{ status: 'NOT_RECEIVED' }]);
  });

  it('a draft in-bond that was deleted and filed anew is pointed out', async () => {
    const { org, user } = await makeOrg();
    const draft = await makeInbond(org.id, user.id);
    await backUp();
    const filed = await makeInbond(org.id, user.id);
    await transmitInbondAdd({ filingId: filed.id, orgId: org.id, userId: user.id, isPlatformAdmin: true });
    await loseServerAndRestore();
    expect(await settle()).toContainEqual(expect.stringContaining(`SAME SHIPMENT: draft ${draft.id}`));
  });

  it('a charge is listed for a customer who chose a plan after the backup', async () => {
    const { org, user } = await makeOrg();
    await backUp();
    await prisma.plan.upsert({ where: { id: 'test' }, update: {}, create: { id: 'test', name: 'Test', perFilingCents: 100, capabilities: [], features: [] } });
    await prisma.subscription.create({ data: { orgId: org.id, planId: 'test', status: 'card_on_file', stripeCustomerId: org.id, defaultPaymentMethodId: 'pm', isfCents: 4500 } });
    const isf = await makeIsf(org.id, user.id);
    await sendIsf(isf);
    await accept(isf.id);
    expect(chargeSavedCard).toHaveBeenCalledTimes(1);
    await loseServerAndRestore();
    expect(await settle()).toContainEqual(expect.stringContaining(`CHECK IN STRIPE: ISF ${isf.id} was accepted`));
  });

  it('a send that never left, and was undone before the backup, is not to be entered by hand', async () => {
    const { org, user } = await makeOrg();
    const isf = await makeIsf(org.id, user.id, { houseBol: 'NEVERLEFT' });
    // The copy is stored, but we do not hear so, and the next try fails.
    storage.faults.push('stores-then-drops', 'down');
    expect(await sendIsf(isf)).toMatchObject({ httpStatus: 502 });
    await backUp();
    await loseServerAndRestore();
    expect((await settle()).filter((l) => l.includes('NEVERLEFT'))).toEqual([]);
    expect(await isfNow(isf.id)).toMatchObject({ status: 'draft', pendingAction: null });
  });

  it('a message that is copied late keeps the time it came', async () => {
    const transport = new MockTransport();
    transport.prime(['A3001S7P LATE']);
    storage.faults.push('refuses');
    await pullInbound({ transport, environment: 'MOCK' });
    const { receivedAt } = await prisma.cbpInboundMessage.findFirstOrThrow({ where: { rawText: 'A3001S7P LATE' } });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await pullInbound({ transport, environment: 'MOCK' });
    expect((await storage.copies()).at(-1)).toMatchObject({ rawText: 'A3001S7P LATE', receivedAt: receivedAt.toISOString() });
  });

  it('a customer who cannot file because of a charge we no longer try is listed', async () => {
    const { org, user } = await payingOrg();
    const isf = await makeIsf(org.id, user.id);
    await prisma.shipmentCharge.create({ data: { orgId: org.id, filingId: isf.id, planId: 'test', amountCents: 4500, status: 'failed', attemptCount: 1 } });
    await prisma.subscription.update({ where: { orgId: org.id }, data: { status: 'delinquent' } });
    await backUp();
    await loseServerAndRestore();
    expect(await settle()).toContainEqual(expect.stringContaining(`BLOCKED: organization ${org.id}`));
    // Those of an earlier restore are not listed again.
    expect((await settle()).filter((l) => /STRIPE|BLOCKED/.test(l))).toEqual([]);
  });
});

describe('a release sent before its summary', () => {
  const sendRelease = (entry: { id: string; orgId: string; userId: string }) =>
    transmitReleaseNative({ docId: entry.id, orgId: entry.orgId, userId: entry.userId, acknowledgeWarnings: true });
  const releaseNow = (abiDocumentId: string) => prisma.cargoRelease.findUniqueOrThrow({ where: { abiDocumentId } });
  const releaseSends = async (abiDocumentId: string) => sendsOf((await releaseNow(abiDocumentId)).id);
  const rejects = ({ userDataTag, entryNumber }: { userDataTag: string; entryNumber: string | null }) =>
    comes({ application: 'SX', userDataTag, rawText: JSON.stringify({ application: 'SX', verdict: 'REJECTED', conditions: [{ code: '001', narrative: 'BILL NOT ON FILE', blocking: true }], keys: { entryNumber }, narrative: 'BILL NOT ON FILE' }) });
  const releasedOn = (entryNumber: string | null, releaseDate: string) =>
    comes({ application: 'SO', rawText: JSON.stringify({ application: 'SO', verdict: 'INFO', conditions: [], keys: { entryNumber }, notices: [{ code: '98', narrative: 'RELEASED', date: releaseDate, time: '1000', releaseDate }] }) });
  const same = { updatedAt: expect.any(Date), acceptedAt: expect.any(Date) };
  const refusedOnce = () => vi.spyOn(cbpTransport, 'send').mockRejectedValueOnce(new CbpTransportUnavailableError('refused'));

  it('comes back with its entry, its release date and its links, and is not billed', async () => {
    const { org, user, filerCode } = await payingOrg();
    await backUp();
    readableAnswers();
    const isf = await makeIsf(org.id, user.id);
    const entry = await makeEntry(org.id, user.id, filerCode, { filingId: isf.id });
    expect(await sendRelease(entry)).toMatchObject({ httpStatus: 202 });
    await sendIsf(isf); // after it, so the entry comes back first
    const [tx] = await releaseSends(entry.id);
    await entryAnswer('SX', tx);
    await handle();
    await releasedOn(tx.entryNumber, '030127');
    await handle();
    const [before, draft] = [await releaseNow(entry.id), await entryNow(entry.id)];
    expect(before).toMatchObject({ status: 'ACCEPTED', cbpState: 'ON_FILE', releaseDate: '20270301', summaryDue: '20270315' });

    await loseServerAndRestore();
    const said = await settle();
    expect(await releaseNow(entry.id)).toEqual({ ...before, ...same });
    // The summary was never sent, and billing goes by `sentAt`.
    expect(await entryNow(entry.id)).toEqual({ ...draft, updatedAt: expect.any(Date) });
    expect(draft).toMatchObject({ status: 'DRAFT', sentAt: null, filingId: isf.id });
    expect(await prisma.shipmentCharge.count({ where: { abiDocumentId: entry.id } })).toBe(0);
    expect(said.filter((l) => /PUT BACK|LINK LOST|SAME/.test(l))).toEqual([]);
  });

  it('cannot be sent again while nobody knows whether CBP has it', async () => {
    const { org, user, filerCode } = await makeOrg();
    const entry = await makeEntry(org.id, user.id, filerCode);
    await backUp();
    await sendRelease(entry);
    await loseServerAndRestore();
    const said = await settle();
    const [tx] = await releaseSends(entry.id);
    expect(tx).toMatchObject({ status: 'UNKNOWN' });
    expect(await releaseNow(entry.id)).toMatchObject({ status: 'SENT', pendingAction: 'ADD', lastTransmissionId: tx.id });
    expect(said).toContainEqual(expect.stringMatching(new RegExp(`CHECK IN ACE: .*release.*${tx.entryNumber}`)));
    expect(said.filter((l) => l.includes('PUT BACK'))).toEqual([]);
    expect(await sendRelease(entry)).toMatchObject({ httpStatus: 409 });
    expect(await sendEntry(entry)).toMatchObject({ httpStatus: 409 });
  });

  it('is on file with the summary that followed it', async () => {
    const { org, user, filerCode } = await payingOrg();
    const entry = await makeEntry(org.id, user.id, filerCode);
    await backUp();
    readableAnswers();
    await sendRelease(entry);
    await entryAnswer('SX', (await releaseSends(entry.id))[0]);
    await handle();
    expect(await sendEntry(entry)).toMatchObject({ httpStatus: 202 });
    await entryAnswer('AX', (await sendsOf(entry.id))[0]);
    await handle();
    expect(chargeSavedCard).toHaveBeenCalledTimes(1);
    const [release, summary] = [await releaseNow(entry.id), await entryNow(entry.id)];
    expect(summary).toMatchObject({ status: 'ACCEPTED' });
    await loseServerAndRestore();
    const said = await settle();
    expect(await releaseNow(entry.id)).toEqual({ ...release, ...same });
    const { status, cbpState, releaseRequested, pendingAction } = summary;
    expect(await entryNow(entry.id)).toMatchObject({ status, cbpState, releaseRequested, pendingAction });
    expect(said).toContainEqual(expect.stringContaining(`CHECK IN STRIPE: entry ${entry.id}`));
    expect(said.filter((l) => l.includes('PUT BACK'))).toEqual([]);
    expect(chargeSavedCard).toHaveBeenCalledTimes(1);
  });

  it('that was given up stays given up when the entry was filed together after it', async () => {
    const { org, user, filerCode } = await makeOrg();
    const entry = await makeEntry(org.id, user.id, filerCode);
    await backUp();
    readableAnswers();
    await sendRelease(entry);
    await rejects((await releaseSends(entry.id))[0]);
    await handle();
    expect(await giveUpRelease({ docId: entry.id, orgId: org.id, userId: user.id })).toMatchObject({ httpStatus: 200 });
    expect(await sendEntry(entry)).toMatchObject({ httpStatus: 202 });
    await loseServerAndRestore();
    await settle();
    expect(await releaseNow(entry.id)).toMatchObject({ status: 'REJECTED', givenUpAt: expect.any(Date) });
    expect(await entryNow(entry.id)).toMatchObject({ status: 'SENT', releaseRequested: true });
  });

  it('that never left is not waited for when the entry was filed together after it', async () => {
    const { org, user, filerCode } = await makeOrg();
    const entry = await makeEntry(org.id, user.id, filerCode);
    await backUp();
    refusedOnce();
    expect(await sendRelease(entry)).toMatchObject({ httpStatus: 502 });
    expect(await sendEntry(entry)).toMatchObject({ httpStatus: 202 });
    await loseServerAndRestore();
    const said = await settle();
    expect(await releaseSends(entry.id)).toMatchObject([{ status: 'NOT_RECEIVED' }]);
    expect(await releaseNow(entry.id)).toMatchObject({ status: 'NOT_SENT', pendingAction: null });
    expect(said.filter((l) => l.includes('CHECK IN ACE') && l.includes((entry.entryNumber as string).replace(/-/g, '')))).toHaveLength(1);
  });

  it('goes on when a summary before it never left', async () => {
    const { org, user, filerCode } = await makeOrg();
    const entry = await makeEntry(org.id, user.id, filerCode);
    await backUp();
    readableAnswers();
    refusedOnce();
    expect(await sendEntry(entry)).toMatchObject({ httpStatus: 502 });
    expect(await sendRelease(entry)).toMatchObject({ httpStatus: 202 });
    await loseServerAndRestore();
    await settle();
    expect(await sendsOf(entry.id)).toMatchObject([{ status: 'NOT_RECEIVED' }]);
    await rejects((await releaseSends(entry.id))[0]);
    await handle();
    expect(await sendRelease(entry)).toMatchObject({ httpStatus: 202 });
  });

  it('points out an unsent draft for its shipment, once, and no draft whose own release went', async () => {
    const { org, user, filerCode } = await makeOrg();
    const bill = { mbolNumber: 'MAEUSAMEBILL', hbolNumber: null };
    const [unsent, released] = [await makeEntry(org.id, user.id, filerCode, bill), await makeEntry(org.id, user.id, filerCode, bill)];
    readableAnswers();
    await sendRelease(released);
    await backUp();
    const entry = await makeEntry(org.id, user.id, filerCode, bill);
    await sendRelease(entry);
    await entryAnswer('SX', (await releaseSends(entry.id))[0]);
    await handle();
    await sendEntry(entry);
    await loseServerAndRestore();
    expect((await settle()).filter((l) => l.startsWith('SAME SHIPMENT'))).toEqual([expect.stringContaining(`draft ${unsent.id}`)]);
  });

  it('keeps its entry number when another record comes back with the same one', async () => {
    const { org, user, filerCode } = await makeOrg();
    const entry = await makeEntry(org.id, user.id, filerCode);
    await sendRelease(entry);
    const other = await makeEntry(org.id, user.id, filerCode);
    const copy = JSON.parse(JSON.stringify(await recordCopy.readRecord('abi_document', other.id)));
    copy[0].row.entry_number = entry.entryNumber;
    await expect(prisma.$transaction((db) => recordCopy.writeRecord(db, copy))).rejects.toThrow();
    expect(await entryNow(entry.id)).toMatchObject({ entryNumber: entry.entryNumber });
  });
});

describe('the copies', () => {
  const some = (...numbers: number[]) => numbers.map((number) => JSON.stringify({ kind: 'entry-number', number })).join('\n');
  it.each([
    ['there are none', () => '', 'There are no copies'],
    ['one in the middle is missing', (n: number) => some(n - 1, n + 1), 'missing right before'],
    ['those right after the backup are missing', (n: number) => some(n + 1, n + 2), 'are missing'],
    ['they end before the backup', (n: number) => some(n - 3, n - 2), 'Are these the copies of this server'],
    ['a line is not a copy', () => '{"error":1}', 'Line 1 is not a copy'],
  ])('are refused when %s', async (_what, text, error) => {
    await prisma.offsiteCopyState.update({ where: { id: 1 }, data: { nextNumber: 10 } });
    await expect(readCopies(text(10).split('\n'))).rejects.toThrow(error);
  });

  it('are cut at line ends only, wherever the text was split on its way', async () => {
    const text = `{"a":"one\u2028two\u2029"}\n{"b":1}\n`;
    async function* pieces() { yield text.slice(0, 9); yield text.slice(9, 20); yield text.slice(20); }
    const lines: string[] = [];
    for await (const line of linesOf(pieces())) lines.push(line);
    expect(lines).toEqual([...text.split('\n')]);
  });

  it('can start before the backup, in any order', async () => {
    await prisma.offsiteCopyState.update({ where: { id: 1 }, data: { nextNumber: 10 } });
    expect((await readCopies(some(11, 9, 10, 8, 9).split('\n'))).map((c) => c.number)).toEqual([8, 9, 10, 11]);
  });
});

it('also lets sending go on when nothing was restored, and two answers of the storage got lost in a row', async () => {
  await settle(); // the tests above moved the numbering by hand
  const { org, user, filerCode } = await makeOrg();
  await prisma.entryNumberBlock.create({ data: { orgId: org.id, filerCode, rangeStart: 100, rangeEnd: 199, nextSequence: 100 } });
  const isf = await makeIsf(org.id, user.id);
  const send = () => transmitIsfNative({ filingId: isf.id, orgId: org.id, userId: user.id, action: 'ADD' });
  storage.faults.push('stores-then-drops', 'ok', 'stores-then-drops');
  await drawEntryNumber(org.id).catch(() => {});
  await send();
  expect((await state()).restoredAt).not.toBeNull();
  await settle();
  expect(await state()).toMatchObject({ restoredAt: null, nextNumber: (await storage.copies()).at(-1)!.number + 1 });
  expect(await send()).toMatchObject({ httpStatus: 202 });
});
