/** Sending a document of an entry to CBP, on a real database (docs/specs/dis.md, "In the app"). */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeEntry, makeIsf, makeOrg } from '../../../__dbtests__/fixtures.js';
import { serve } from '../../../__dbtests__/http.js';
import { BRIDGE_REFUSED } from '../../../abi-engine/transport/mqiptTransport.js';
import { CAPABILITIES } from '../../../config/plans.js';
import { prisma } from '../../../config/database.js';
import { env } from '../../../config/env.js';
import { dispatchPending } from '../../cbp/dispatcher.js';
import { loadTransmissionLog, transmissionLogWhere } from '../../cbp/transmissionLog.js';
import { transmitEntryNative } from '../../cbp/nativeEntry.js';
import { cbpDisTransport, cbpTrafficConfig, cbpTransport } from '../../cbp/transport.js';
import { flagUnansweredTransmissions } from '../../cbp/unanswered.js';
import { messagesOf } from '../../auditPack/messages.js';
import { uploadsDir } from '../../docExtraction/store.js';
import * as entitlements from '../../entitlements.js';
import { filingHistory } from '../../history/read.js';
import { readHistory } from '../../approvals/decisions.js';
import { disEnvelopeKeys, disHandler } from '../answers.js';
import { testFile } from '../certFiles.js';
import { sha256 } from '../file.js';

vi.mock('../../../middleware/rateLimiter.js', async (original) =>
  Object.fromEntries(Object.keys(await original<object>()).map((name) => [name, (_req: unknown, _res: unknown, next: () => void) => next()])));
const { default: disEntry } = await import('../../../routes/disEntry.js');
const { recordDocuments } = await import('../../../routes/documents.js');

type Json = Record<string, any>;
let api: Awaited<ReturnType<typeof serve>>;
let sent: string[] = [];
const files: string[] = [];
beforeAll(async () => { api = await serve({ '/dis': disEntry, '/records': recordDocuments }); });
beforeEach(() => {
  sent = [];
  vi.spyOn(env, 'DIS_NATIVE', 'get').mockReturnValue('all');
  vi.spyOn(entitlements, 'getOrgEntitlements').mockResolvedValue({ hasActiveTier: true, canFile: true, entryPricingSet: true, capabilities: Object.values(CAPABILITIES) } as never);
  vi.spyOn(cbpDisTransport, 'send').mockImplementation(async ([xml]) => { sent.push(xml); return { messageId: randomUUID().replace(/-/g, '') }; });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await prisma.cbpInboundMessage.updateMany({ where: { dispatchedAt: null }, data: { dispatchedAt: new Date() } });
});
afterAll(async () => { for (const f of files) fs.rmSync(f, { force: true }); await api.stop(); await prisma.$disconnect(); });

const ON_FILE = { status: 'ACCEPTED', cbpState: 'ON_FILE', entrySummaryStatus: 'ACCEPTED' };
async function paper(orgId: string, userId: string, on: { entityType: string; entityId: string }, over: Json = {}, bytes: Buffer = Buffer.concat([testFile('pdf').bytes, Buffer.from(`\n%${randomUUID()}`)])) {
  const storagePath = `${randomUUID()}.pdf`;
  const file = path.join(uploadsDir(), storagePath);
  fs.mkdirSync(uploadsDir(), { recursive: true });
  fs.writeFileSync(file, bytes);
  files.push(file);
  return prisma.document.create({ data: { orgId, uploadedById: userId, fileName: 'Acme 123-45-6789 invoice.pdf', fileType: 'application/pdf', fileSizeBytes: bytes.length, storagePath, documentType: 'commercial_invoice', sha256: sha256(bytes), links: { create: on }, ...over } as never });
}
async function setup(over: Json = ON_FILE) {
  const { org, user, filerCode } = await makeOrg();
  await prisma.user.update({ where: { id: user.id }, data: { emailVerified: true } });
  const entry = await makeEntry(org.id, user.id, filerCode, over);
  const document = await paper(org.id, user.id, { entityType: 'abi_document', entityId: entry.id });
  const call = async (method: string, url: string, body?: unknown, as = user.id) => { const r = await api.call(as, method, url, body as never); return { status: r.status, body: r.body as Json }; };
  const ask = (input: Json = {}) => ({ submissionId: randomUUID(), documentId: document.id, label: 'COMMERCIAL_INVOICE', request: { kind: 'unsolicited' }, ...input });
  const send = async (input: Json = {}, as = user.id) => { const body = ask(input); return { id: body.submissionId as string, ...(await call('POST', `/dis/${entry.id}/send`, body, as)) }; };
  const look = async () => (await call('GET', `/dis/${entry.id}`)).body;
  return { org, user, filerCode, entry, document, call, ask, send, look, flat: entry.entryNumber!.replace(/-/g, '') };
}
type Setup = Awaited<ReturnType<typeof setup>>;
const sendOf = (id: string) => prisma.cbpTransmission.findFirstOrThrow({ where: { entityId: id } });
const field = (xml: string, name: string) => new RegExp(`<DIS:${name}>([^<]*)<`).exec(xml)?.[1];

const envelope = (body: string) => `<?xml version="1.0"?><ns:MessageEnvelope xmlns:ns="http://cbp.dhs.gov/DIS"><ns:MessageBody>${body}</ns:MessageBody></ns:MessageEnvelope>`;
const validation = (messageId: string, status: string, text = 'Told so') => envelope(
  `<ns:MessageValidationResponse><ns:MessageLevelResult><ns:ProcessedMessageHeader><ns:MessageID>${messageId}</ns:MessageID></ns:ProcessedMessageHeader>`
  + `<ns:MessageProcessingResult><ns:ProcessingStatus>${status}</ns:ProcessingStatus><ns:ProcessingLogText>${text}</ns:ProcessingLogText></ns:MessageProcessingResult></ns:MessageLevelResult></ns:MessageValidationResponse>`);
const review = (xml: string, status: string, comment: string) => envelope(
  `<ns:DocumentReviewResponse><ns:DocumentHeader><ns:DocumentID>${field(xml, 'DocumentID')}</ns:DocumentID><ns:CompleteFileName>${field(xml, 'CompleteFileName')}</ns:CompleteFileName></ns:DocumentHeader>`
  + `<ns:DocumentReviewResult><ns:DocumentReviewStatus>${status}</ns:DocumentReviewStatus><ns:DocumentReviewComment>${comment}</ns:DocumentReviewComment></ns:DocumentReviewResult></ns:DocumentReviewResponse>`);
async function answer(...texts: string[]) {
  for (const rawText of texts) await prisma.cbpInboundMessage.create({ data: { environment: 'MOCK', mqMessageId: randomUUID().replace(/-/g, ''), rawText, ...disEnvelopeKeys(rawText.split('\n'), rawText) } });
  await dispatchPending({ environment: 'MOCK', handlers: [disHandler], scope: 'dis' });
}
const passed = async (id: string) => answer(validation((await sendOf(id)).userDataTag, 'PASSED'));

describe('a send', () => {
  it('carries the file and the entry, and keeps a name of ours and a checksum', async () => {
    const s = await setup();
    const out = await s.send({ agencies: ['NHT', 'EPA'], request: { kind: 'number', id: 'air123' } });
    expect(out, JSON.stringify(out.body)).toMatchObject({ status: 202, body: { submissionId: out.id, status: 'SENT' } });
    const bytes = fs.readFileSync(path.join(uploadsDir(), s.document.storagePath));
    expect(sent[0]).toContain(bytes.toString('base64'));
    expect(field(sent[0], 'CBPRequestID')).toBe('AIR123');
    expect(field(sent[0], 'CompleteFileName')).toBe(`COMMERCIAL_INVOICE-${out.id.replace(/-/g, '').slice(0, 12).toUpperCase()}.pdf`);
    const row = await sendOf(out.id);
    expect(row).toMatchObject({ application: 'DIS', entityType: 'dis_submission', filerCode: s.filerCode, entryNumber: s.flat, status: 'SENT', priorState: { kind: 'dis_submission' } });
    expect(row.wireText).not.toContain(bytes.toString('base64'));
    for (const text of [sent[0], row.wireText]) expect(text).not.toContain('Acme');
    expect(await prisma.disSubmission.findUnique({ where: { id: out.id } })).toMatchObject({ orgId: s.org.id, abiDocumentId: s.entry.id, documentId: s.document.id, action: 'ADD', agencies: ['EPA', 'NHT'], state: 'WAITING', fileSha256: s.document.sha256, requestId: 'AIR123', certTest: null });
    expect(await s.look()).toMatchObject({ cannotSend: null, sent: [{ id: out.id, documentId: s.document.id, labelName: expect.any(String), state: 'WAITING', sendStatus: 'SENT', by: 'Test Broker', canReplace: false }] });
  });

  it('is shown first, without sending or storing anything', async () => {
    const s = await setup();
    const input = s.ask();
    const seen = await s.call('POST', `/dis/${s.entry.id}/preview`, input);
    expect(seen).toMatchObject({ status: 200, body: { entryNumber: s.flat, action: 'ADD', fileBytes: s.document.fileSizeBytes } });
    expect(sent).toEqual([]);
    expect(await prisma.disSubmission.count({ where: { orgId: s.org.id } })).toBe(0);
    await s.send({ submissionId: input.submissionId });
    expect(field(sent[0], 'CompleteFileName')).toBe(seen.body.fileName);
    expect(Buffer.byteLength(sent[0])).toBe(seen.body.messageBytes);
  });

  it('goes once, however often it is clicked', async () => {
    const s = await setup();
    const submissionId = randomUUID();
    const outs = await Promise.all([s.send({ submissionId }), s.send({ submissionId }), s.send(), s.send()]);
    expect(outs.map((o) => o.status).sort()).toEqual([202, 409, 409, 409]);
    expect(sent).toHaveLength(1);
    expect(await prisma.disSubmission.count({ where: { orgId: s.org.id } })).toBe(1);
    // The same file as something else is another document.
    expect((await s.send({ label: 'PACKING_LIST' })).status).toBe(202);
  });

  it('that never left can be made again, and one that may have left cannot', async () => {
    const s = await setup();
    vi.mocked(cbpDisTransport.send).mockRejectedValueOnce(new Error(`${BRIDGE_REFUSED}: too large`)).mockRejectedValueOnce(new Error('timeout'));
    const first = await s.send();
    expect(first).toMatchObject({ status: 502, body: { code: 'DIS_NOT_SENT' } });
    expect((await sendOf(first.id)).status).toBe('FAILED');
    expect((await s.look()).sent).toEqual([]);
    expect(await s.send()).toMatchObject({ status: 202, body: { status: 'UNKNOWN' } });
    expect((await s.send()).body.code).toBe('DIS_ALREADY_SENT');
    // Nor for a request: CBP can have it already.
    expect((await s.send({ request: { kind: 'number', id: 'AIR9' } })).body.code).toBe('DIS_ALREADY_SENT');
  });

  it('can answer a later request once CBP has it', async () => {
    const s = await setup();
    await passed((await s.send()).id);
    expect((await s.send()).body.code).toBe('DIS_ALREADY_SENT');
    expect((await s.send({ request: { kind: 'number', id: 'AIR9' } })).status).toBe(202);
  });

  it('that our staff did not find at CBP can go again, until CBP answers it after all', async () => {
    const s = await setup();
    const isf = await makeIsf(s.org.id, s.user.id);
    await prisma.abiDocument.update({ where: { id: s.entry.id }, data: { filingId: isf.id } });
    const doc = await paper(s.org.id, s.user.id, { entityType: 'filing', entityId: isf.id });
    const { id } = await s.send({ documentId: doc.id });
    await prisma.cbpTransmission.updateMany({ where: { entityId: id }, data: { status: 'NOT_RECEIVED' } });
    expect((await s.call('POST', `/dis/${s.entry.id}/preview`, s.ask({ documentId: doc.id }))).status).toBe(200);
    await passed(id);
    expect((await sendOf(id)).status).toBe('NOT_RECEIVED');
    expect((await s.send({ documentId: doc.id })).body.code).toBe('DIS_ALREADY_SENT');
    expect(await s.call('DELETE', `/records/filing/${isf.id}/documents/${doc.id}`)).toMatchObject({ status: 409, body: { code: 'WAS_SENT' } });
  });

  it('a refusal of one our staff did not find at CBP is told, and the file can go again', async () => {
    const s = await setup();
    const { id } = await s.send();
    await prisma.cbpTransmission.updateMany({ where: { entityId: id }, data: { status: 'NOT_RECEIVED' } });
    await answer(validation((await sendOf(id)).userDataTag, 'FAILED', 'Entry not found'));
    expect((await s.look()).sent[0]).toMatchObject({ state: 'REFUSED', sendStatus: 'NOT_RECEIVED', answered: true });
    expect(await prisma.notification.count({ where: { orgId: s.org.id, message: { contains: 'Entry not found' } } })).toBe(1);
    expect((await s.send()).status).toBe(202);
  });

  it('goes under the number whose release CBP took, when it turned the summary down and another was typed in', async () => {
    const s = await setup({ status: 'REJECTED', cbpState: 'NOT_ON_FILE', entrySummaryStatus: 'REJECTED', cargoReleaseStatus: 'ACCEPTED' });
    await notice(s, 'SO', { code: '96' });
    const took = await prisma.cbpInboundMessage.findFirstOrThrow({ where: { transmission: { entityId: s.entry.id } } });
    await prisma.abiDocument.update({ where: { id: s.entry.id }, data: { releaseAnswerId: took.id, entryNumber: `${s.filerCode}-9999999-9` } });
    const out = await s.send();
    expect(out.status, JSON.stringify(out.body)).toBe(202);
    expect(`${field(sent[0], 'Filer')}${field(sent[0], 'EntryNumber')}`).toBe(s.flat);
  });

  it('under an earlier number of the entry does not count for the number it has now', async () => {
    const s = await setup();
    const { id } = await s.send();
    await passed(id);
    await prisma.cbpTransmission.updateMany({ where: { entityId: id }, data: { entryNumber: 'QA199999999' } });
    expect((await s.look()).sent).toMatchObject([{ otherNumber: 'QA199999999', canReplace: false }]);
    expect((await s.send({ replaces: id })).body.code).toBe('DIS_NOT_REPLACEABLE');
    expect((await s.send()).status).toBe(202);
  });

  it('never has the name of another one', async () => {
    const s = await setup();
    const id = randomUUID();
    expect((await s.send({ submissionId: id })).status).toBe(202);
    const other = await paper(s.org.id, s.user.id, { entityType: 'abi_document', entityId: s.entry.id });
    expect((await s.send({ submissionId: `${id.slice(0, -4)}${id.endsWith('0000') ? '1111' : '0000'}`, documentId: other.id })).body.code).toBe('DIS_ALREADY_SENT');
  });

  it('can be of a paper on the ISF of the entry, which then stays', async () => {
    const s = await setup();
    const isf = await makeIsf(s.org.id, s.user.id);
    await prisma.abiDocument.update({ where: { id: s.entry.id }, data: { filingId: isf.id } });
    const doc = await paper(s.org.id, s.user.id, { entityType: 'filing', entityId: isf.id });
    expect((await s.send({ documentId: doc.id })).status).toBe(202);
    expect((await s.call('GET', `/records/filing/${isf.id}/documents`)).body).toMatchObject({ sent: false, data: [{ id: doc.id, atCbp: true }] });
    expect(await s.call('DELETE', `/records/filing/${isf.id}/documents/${doc.id}`)).toMatchObject({ status: 409, body: { code: 'WAS_SENT' } });
  });
});

describe('is refused', () => {
  it.each(['UNSOLICITED', 'unknown'])('with %s for a request number', async (id) => {
    const s = await setup();
    expect(await s.send({ request: { kind: 'number', id } })).toMatchObject({ status: 400, body: { code: 'INVALID' } });
  });
  const refused = async (s: Setup, input: Json, code: string, status = 409) => {
    const out = await s.send(input);
    expect(out, JSON.stringify(out.body)).toMatchObject({ status, body: { code } });
    expect(await prisma.disSubmission.count({ where: { orgId: s.org.id } })).toBe(0);
    expect(sent).toEqual([]);
  };

  it('for an entry CBP does not have, or that it ended', async () => {
    await refused(await setup({}), {}, 'DIS_ENTRY_NOT_AT_CBP');
    await refused(await setup({ status: 'SENT', pendingAction: 'ADD' }), {}, 'DIS_ENTRY_NOT_AT_CBP');
    await refused(await setup({ ...ON_FILE, status: 'CANCELLED', entrySummaryStatus: 'CANCELLED' }), {}, 'DIS_ENTRY_ENDED');
  });

  it('for a package nobody asked for, a replaced paper, a changed file and a label CBP does not know', async () => {
    const s = await setup();
    await refused(s, { label: 'ENTRY_SUMMARY_PACKAGE' }, 'DIS_NOT_ASKED', 422);
    await refused(s, { label: 'NOT_A_LABEL' }, 'INVALID', 400);
    await refused(s, { agencies: ['FDA'] }, 'INVALID', 400);
    const file = path.join(uploadsDir(), s.document.storagePath);
    const bytes = fs.readFileSync(file);
    fs.writeFileSync(file, Buffer.concat([bytes.subarray(0, -1), Buffer.from('X')]));
    await refused(s, {}, 'DIS_FILE', 422);
    fs.writeFileSync(file, bytes);
    await prisma.document.update({ where: { id: s.document.id }, data: { replacedAt: new Date(), replacedReason: 'Wrong one' } });
    await refused(s, {}, 'DIS_DOCUMENT_REPLACED');
  });

  it("for another organization's entry or paper", async () => {
    const [a, b] = [await setup(), await setup()];
    expect((await a.call('GET', `/dis/${b.entry.id}`)).status).toBe(404);
    expect((await a.call('POST', `/dis/${b.entry.id}/send`, b.ask())).status).toBe(404);
    expect((await a.call('POST', `/dis/${b.entry.id}/preview`, b.ask())).status).toBe(404);
    await refused(a, { documentId: b.document.id }, 'NOT_FOUND', 404);
    // Of the same organization, on another entry.
    const other = await makeEntry(a.org.id, a.user.id, a.filerCode, ON_FILE);
    expect((await a.call('POST', `/dis/${other.id}/send`, a.ask())).status).toBe(404);
  });

  it('to a viewer, and to everyone while it is switched off', async () => {
    const s = await setup();
    const viewer = await prisma.user.create({ data: { orgId: s.org.id, email: `${randomUUID()}@example.test`, passwordHash: 'x', firstName: 'V', lastName: 'W', role: 'viewer' } });
    expect((await s.send({}, viewer.id)).status).toBe(403);
    vi.spyOn(env, 'DIS_NATIVE', 'get').mockReturnValue('staff');
    expect((await s.call('GET', `/dis/${s.entry.id}`)).status).toBe(404);
    expect((await s.send()).status).toBe(404);
    vi.spyOn(env, 'DIS_NATIVE', 'get').mockReturnValue('off');
    expect((await s.send()).status).toBe(404);
    expect(sent).toEqual([]);
  });

  it("while CBP's systems are not open to us, whatever the switch says", async () => {
    const s = await setup();
    const { transport, environment } = cbpTrafficConfig;
    const cfg = cbpTrafficConfig as { transport: string; environment: string };
    try {
      for (const where of ['CERT', 'PROD']) {
        Object.assign(cfg, { transport: 'mqipt', environment: where });
        await refused(s, {}, 'DIS_SEND_OFF');
        expect((await s.look()).closed).toMatch(/not open yet/);
      }
      // The certification switch does not open production.
      vi.spyOn(env, 'DIS_CERT_SEND', 'get').mockReturnValue(true);
      await refused(s, {}, 'DIS_SEND_OFF');
    } finally {
      Object.assign(cfg, { transport, environment });
    }
  });

  it('while the account cannot file', async () => {
    const s = await setup();
    vi.mocked(entitlements.getOrgEntitlements).mockResolvedValue({ hasActiveTier: true, canFile: false, entryPricingSet: true, capabilities: Object.values(CAPABILITIES) } as never);
    expect((await s.send()).status).toBe(402);
    expect(sent).toEqual([]);
  });
});

describe('a replacement', () => {
  it('names the document it takes the place of, once CBP has that', async () => {
    const s = await setup();
    const first = await s.send();
    const doc = await paper(s.org.id, s.user.id, { entityType: 'abi_document', entityId: s.entry.id });
    expect((await s.send({ documentId: doc.id, replaces: first.id })).body.code).toBe('DIS_NOT_REPLACEABLE');
    await passed(first.id);
    expect((await s.look()).sent[0]).toMatchObject({ state: 'RECEIVED', canReplace: true });
    expect((await s.send({ documentId: doc.id, replaces: first.id, label: 'PACKING_LIST' })).body.code).toBe('DIS_OTHER_LABEL');
    const second = await s.send({ documentId: doc.id, replaces: first.id });
    expect(second.status, JSON.stringify(second.body)).toBe(202);
    expect(field(sent[1], 'DocumentID')).toBe(field(sent[0], 'DocumentID'));
    expect(field(sent[1], 'CompleteFileName')).not.toBe(field(sent[0], 'CompleteFileName'));
    expect((await sendOf(second.id)).action).toBe('R');
    // Neither can be replaced while the newest waits, and then only the newest.
    expect((await s.look()).sent.map((d: Json) => d.canReplace)).toEqual([false, false]);
    await passed(second.id);
    expect((await s.look()).sent.map((d: Json) => d.canReplace)).toEqual([true, false]);
    // Back to the first one, but not the same one twice.
    expect((await s.send({ documentId: doc.id, replaces: second.id })).body.code).toBe('DIS_ALREADY_SENT');
    expect((await s.send({ replaces: second.id })).status).toBe(202);
  });
});

/** A notice of CBP about the entry, as our message handling leaves it. */
async function notice(s: Setup, application: 'SO' | 'UC', n: Json, entryNumber = s.flat) {
  const tx = await prisma.cbpTransmission.findFirst({ where: { entityId: s.entry.id, entryNumber } })
    ?? await prisma.cbpTransmission.create({ data: { orgId: s.org.id, environment: 'MOCK', application: 'AE', action: 'A', entityType: 'abi_document', entityId: s.entry.id, filerCode: s.filerCode, entryNumber, status: 'ACCEPTED', userDataTag: `MCL${randomUUID().replace(/-/g, '').slice(0, 18).toUpperCase()}`, wireText: 'X' } as never });
  await prisma.cbpInboundMessage.create({ data: { environment: 'MOCK', mqMessageId: randomUUID().replace(/-/g, ''), rawText: 'X', application, transmissionId: tx.id, dispatchedAt: new Date(), parsed: { notices: [{ date: '122826', time: '', narrative: 'X', ...n }] } } });
}

describe('a request of CBP', () => {
  it('is answered with its number, and only once CBP has the document', async () => {
    const s = await setup();
    await notice(s, 'UC', { code: '2', requestNumber: s.flat, manual: true });
    const [request] = (await s.look()).requests;
    expect(request).toMatchObject({ what: 'the entry summary package', number: s.flat, label: 'ENTRY_SUMMARY_PACKAGE', askedOn: '2026-12-28', state: 'OPEN' });
    const out = await s.send({ label: request.label, request: { kind: 'notice', key: request.key } });
    expect(out.status, JSON.stringify(out.body)).toBe(202);
    expect(field(sent[0], 'CBPRequestID')).toBe(s.flat);
    expect((await s.look()).requests[0].state).toBe('WAITING');
    await passed(out.id);
    expect((await s.look()).requests[0].state).toBe('ANSWERED');
    // A bad copy does not answer it.
    await answer(review(sent[0], 'REJECTED', 'Not legible'));
    expect((await s.look()).requests[0].state).toBe('OPEN');
  });

  it('without a number says so to CBP, and the same file can answer two', async () => {
    const s = await setup();
    await notice(s, 'SO', { code: '96', time: '1000' });
    await notice(s, 'SO', { code: '84', time: '1100' });
    const [correction, release] = (await s.look()).requests;
    const first = await s.send({ request: { kind: 'notice', key: release.key } });
    expect(field(sent[0], 'CBPRequestID')).toBe('UNKNOWN');
    await passed(first.id);
    expect((await s.look()).requests.map((r: Json) => r.state)).toEqual(['OPEN', 'ANSWERED']);
    expect((await s.send({ request: { kind: 'notice', key: release.key } })).body.code).toBe('DIS_ALREADY_SENT');
    expect((await s.send({ request: { kind: 'notice', key: correction.key } })).status).toBe(202);
  });

  it('stays answered when CBP sends it again with a number', async () => {
    const s = await setup();
    await notice(s, 'UC', { code: '1' });
    const out = await s.send({ request: { kind: 'notice', key: (await s.look()).requests[0].key } });
    await passed(out.id);
    await notice(s, 'UC', { code: '1', date: '123026', requestNumber: s.flat });
    expect((await s.look()).requests).toMatchObject([{ number: s.flat, state: 'ANSWERED' }]);
  });

  it('is not answered by what was sent before it, or as something else, under the same number', async () => {
    const s = await setup();
    const byHand = { kind: 'number', id: s.flat };
    const old = await s.send({ label: 'COMMERCIAL_INVOICE', request: byHand });
    await passed(old.id);
    await notice(s, 'UC', { code: '1', requestNumber: s.flat, manual: true });
    await notice(s, 'UC', { code: '2', requestNumber: s.flat, manual: true });
    expect((await s.look()).requests.map((r: Json) => r.state)).toEqual(['OPEN', 'OPEN']);
    // The same invoice answers the new request.
    const { key } = (await s.look()).requests.find((r: Json) => r.label === 'COMMERCIAL_INVOICE');
    expect((await s.send({ label: 'COMMERCIAL_INVOICE', request: { kind: 'notice', key } })).status).toBe(202);
    const pack = await paper(s.org.id, s.user.id, { entityType: 'abi_document', entityId: s.entry.id });
    await passed((await s.send({ documentId: pack.id, label: 'ENTRY_SUMMARY_PACKAGE', request: byHand })).id);
    expect(Object.fromEntries((await s.look()).requests.map((r: Json) => [r.label, r.state]))).toEqual({ ENTRY_SUMMARY_PACKAGE: 'ANSWERED', COMMERCIAL_INVOICE: 'WAITING' });
  });

  it('stays with the number CBP accepted when another was typed into the entry since', async () => {
    const s = await setup({ ...ON_FILE });
    await prisma.abiDocument.update({ where: { id: s.entry.id }, data: { acceptedVersion: { payload: s.entry.payload } as never, entryNumber: s.entry.entryNumber!.replace(/\d-\d$/, (x) => `${(Number(x[0]) + 1) % 10}-${x[2]}`) } });
    await notice(s, 'SO', { code: '96' });
    expect((await s.look()).requests).toHaveLength(1);
    expect((await s.send()).status).toBe(202);
    expect((await prisma.cbpTransmission.findFirstOrThrow({ where: { entityType: 'dis_submission', orgId: s.org.id } })).entryNumber).toBe(s.flat);
  });

  it('of another entry or another number of this one is not there', async () => {
    const [s, other] = [await setup(), await setup()];
    await notice(other, 'SO', { code: '96' });
    await notice(s, 'SO', { code: '96' }, 'QA199999999');
    expect((await s.look()).requests).toEqual([]);
    const { key } = (await other.look()).requests[0];
    expect((await s.send({ request: { kind: 'notice', key } })).body.code).toBe('DIS_NO_SUCH_REQUEST');
    expect(sent).toEqual([]);
  });
});

describe('a document for a correction', () => {
  let wires: string[][] = [];
  beforeEach(() => {
    wires = [];
    vi.spyOn(cbpTransport, 'send').mockImplementation(async (lines) => { wires.push(lines); return { messageId: randomUUID().replace(/-/g, '') }; });
  });
  const held = async () => {
    const s = await setup({ ...ON_FILE, releaseRequested: true, cargoReleaseStatus: 'ACCEPTED' });
    await prisma.abiDocument.update({ where: { id: s.entry.id }, data: { acceptedVersion: { payload: s.entry.payload, releaseRequested: true } as never } });
    const correct = (over: object = { acknowledgeWarnings: true }) => transmitEntryNative({ docId: s.entry.id, orgId: s.org.id, userId: s.user.id, action: 'REPLACE', ...over });
    const another = async () => (await paper(s.org.id, s.user.id, { entityType: 'abi_document', entityId: s.entry.id })).id;
    return { ...s, correct, another };
  };
  const named = (lines: string[]) => lines.filter((l) => l.startsWith('SE20DIS')).map((l) => l.slice(7).trim());
  /** CBP turned the correction down, so it can be sent again. */
  const settle = async (s: Setup, status: string) => {
    const tx = await prisma.cbpTransmission.findFirstOrThrow({ where: { entityId: s.entry.id, application: 'AE' }, orderBy: { createdAt: 'desc' } });
    await prisma.cbpTransmission.update({ where: { id: tx.id }, data: { status } });
    await prisma.abiDocument.update({ where: { id: s.entry.id }, data: { ...ON_FILE, pendingAction: null, cargoReleaseStatus: 'ACCEPTED' } });
  };

  it('goes first, and the correction names it by the same reference, once', async () => {
    const s = await held();
    const out = await s.send({ forCorrection: true });
    expect(out.status, JSON.stringify(out.body)).toBe(202);
    const reference = field(sent[0], 'ReferenceNumber')!;
    expect(reference).toMatch(/^MCL[0-9A-F]{17}$/);
    // CBP has not said it has it: asked first.
    const asked = await s.correct({});
    expect((asked.body.warnings as Json[]).map((w) => w.code)).toContain('CORRECTION_DOCUMENT_UNCONFIRMED');
    await passed(out.id);
    expect((await s.look()).sent[0].correction).toBe('NEXT');
    const correction = await s.correct();
    expect(correction.httpStatus, JSON.stringify(correction.body)).toBe(202);
    expect(named(wires[0])).toEqual([reference]);
    expect(wires[0].find((l) => l.startsWith('SE13'))![59]).toBe('1');
    expect((await s.look()).sent[0].correction).toBe('NAMED');
    await settle(s, 'ACCEPTED');
    await s.correct();
    expect(named(wires[1])).toEqual([]);
    expect(wires[1].find((l) => l.startsWith('SE13'))![59]).toBe(' ');
  });

  it.each(['REJECTED', 'NOT_RECEIVED'])('is named again when the correction ended %s', async (status) => {
    const s = await held();
    await passed((await s.send({ forCorrection: true })).id);
    await s.correct();
    await settle(s, status);
    await s.correct();
    expect(named(wires[1])).toEqual(named(wires[0]));
    expect(named(wires[1])).toHaveLength(1);
  });

  const carrier = (s: Setup) => prisma.cbpTransmission.findFirstOrThrow({ where: { entityId: s.entry.id, application: 'AE' }, orderBy: { createdAt: 'desc' } });
  const heard = async (s: Setup, application: string, parsed: Json) => prisma.cbpInboundMessage.create({ data: { environment: 'MOCK', mqMessageId: randomUUID().replace(/-/g, ''), rawText: 'X', application, transmissionId: (await carrier(s)).id, dispatchedAt: new Date(), parsed } });

  it.each([
    ['rejected its release part', 'SX', { verdict: 'REJECTED' }],
    ['turned the request down later', 'SO', { verdict: 'INFO', notices: [{ code: '86', date: '123026', time: '', narrative: 'X' }] }],
  ])('is named again when CBP %s', async (_what, application, parsed) => {
    const s = await held();
    await passed((await s.send({ forCorrection: true })).id);
    await s.correct();
    await settle(s, 'ACCEPTED');
    expect((await s.look()).sent[0].correction).toBe('NAMED');
    await heard(s, application, parsed);
    expect((await s.look()).sent[0].correction).toBe('NEXT');
    await s.correct();
    expect(named(wires[1])).toEqual(named(wires[0]));
    // CBP took that one: done, whatever it said of the one before.
    await settle(s, 'ACCEPTED');
    expect((await s.look()).sent[0].correction).toBe('NAMED');
  });

  it('is not named again when CBP turns a later correction down', async () => {
    const s = await held();
    await passed((await s.send({ forCorrection: true })).id);
    await s.correct();
    await settle(s, 'ACCEPTED');
    await s.correct();
    await settle(s, 'ACCEPTED');
    await heard(s, 'SO', { verdict: 'INFO', notices: [{ code: '86', date: '123026', time: '', narrative: 'X' }] });
    expect((await s.look()).sent[0].correction).toBe('NAMED');
  });

  it('gives its place to a better copy, also when nobody says so, and with four waiting', async () => {
    const s = await held();
    const first = await s.send({ forCorrection: true });
    await passed(first.id);
    for (let i = 0; i < 3; i++) await passed((await s.send({ documentId: await s.another(), forCorrection: true })).id);
    const better = await s.send({ documentId: await s.another(), replaces: first.id });
    expect(better.status, JSON.stringify(better.body)).toBe(202);
    await passed(better.id);
    await s.correct();
    expect(named(wires[0])).toHaveLength(4);
    expect(named(wires[0])).toContain(field(sent[4], 'ReferenceNumber'));
    expect(named(wires[0])).not.toContain(field(sent[0], 'ReferenceNumber'));
  });

  it('waits its turn when a correction that failed brings back more than fit', async () => {
    const s = await held();
    for (let i = 0; i < 4; i++) await passed((await s.send({ documentId: await s.another(), forCorrection: true })).id);
    await s.correct();
    expect((await s.send({ forCorrection: true })).body.code).toBe('DIS_CORRECTION_PENDING');
    await settle(s, 'ACCEPTED');
    await passed((await s.send({ forCorrection: true })).id);
    await prisma.cbpTransmission.update({ where: { id: (await carrier(s)).id }, data: { status: 'REJECTED' } });
    const asked = await s.correct({});
    expect((asked.body.warnings as Json[]).map((w) => w.code)).toContain('CORRECTION_DOCUMENTS_LEFT');
    expect((await s.correct()).httpStatus).toBe(202);
    expect(named(wires[1])).toHaveLength(4);
    expect(named(wires[1])).toContain(field(sent[4], 'ReferenceNumber'));
    expect((await s.look()).sent.filter((d: Json) => d.correction === 'NEXT')).toHaveLength(1);
  });

  it('is for a better copy too when CBP rejected it, without anybody saying so', async () => {
    const s = await held();
    const first = await s.send({ forCorrection: true });
    await passed(first.id);
    await answer(review(sent[0], 'REJECTED', 'Not legible'));
    expect((await s.look()).sent[0]).toMatchObject({ correction: null, passesOn: true });
    const better = await s.send({ documentId: await s.another(), replaces: first.id });
    await passed(better.id);
    await s.correct();
    expect(named(wires[0])).toEqual([field(sent[1], 'ReferenceNumber')]);
  });

  it.each([['ACCEPTED', 0], ['REJECTED', 1]])('replaced while the correction waits: when that ends %s the next one names %i', async (end, count) => {
    const s = await held();
    const first = await s.send({ forCorrection: true });
    await passed(first.id);
    await s.correct();
    const better = await s.send({ documentId: await s.another(), replaces: first.id });
    expect(better.status, JSON.stringify(better.body)).toBe(202);
    await passed(better.id);
    expect((await s.look()).sent.map((d: Json) => d.correction)).toEqual([null, 'NAMED']);
    await settle(s, end);
    await s.correct();
    expect(named(wires[1])).toEqual(count ? [field(sent[1], 'ReferenceNumber')] : []);
  });

  it('can be one CBP has already, sent once more for it', async () => {
    const s = await held();
    await passed((await s.send()).id);
    expect((await s.send()).body.code).toBe('DIS_ALREADY_SENT');
    expect((await s.send({ forCorrection: true })).status).toBe(202);
    expect((await s.send({ forCorrection: true })).body.code).toBe('DIS_ALREADY_SENT');
    await s.correct();
    expect(named(wires[0])).toEqual([field(sent[1], 'ReferenceNumber')]);
  });

  it('that CBP refused is not named, and one in its place is', async () => {
    const s = await held();
    const bad = await s.send({ forCorrection: true });
    await answer(validation((await sendOf(bad.id)).userDataTag, 'FAILED'));
    const good = await s.send({ documentId: await s.another(), forCorrection: true });
    await passed(good.id);
    const better = await s.send({ documentId: await s.another(), forCorrection: true, replaces: good.id });
    await passed(better.id);
    await s.correct();
    expect(named(wires[0])).toEqual([field(sent[2], 'ReferenceNumber')]);
  });

  it('sent while the correction was put together stops it', async () => {
    const s = await held();
    const real = prisma.$transaction.bind(prisma);
    let late = false;
    vi.spyOn(prisma, '$transaction').mockImplementation((async (...args: unknown[]) => {
      if (!late) {
        late = true;
        await s.send({ forCorrection: true });
      }
      return (real as (...a: unknown[]) => unknown)(...args);
    }) as never);
    expect((await s.correct()).body.code).toBe('CORRECTION_DOCUMENTS_CHANGED');
    expect(wires).toEqual([]);
    expect(await prisma.abiDocument.findUnique({ where: { id: s.entry.id } })).toMatchObject({ pendingAction: null, status: 'ACCEPTED' });
  });

  it('is only possible when the app can send that correction, and for four at most', async () => {
    const summaryOnly = await setup({ ...ON_FILE, entryType: '06' });
    expect((await summaryOnly.look()).canCorrect).toBe(false);
    expect((await summaryOnly.send({ forCorrection: true })).body.code).toBe('DIS_NO_CORRECTION');
    const s = await held();
    expect((await s.look()).canCorrect).toBe(true);
    for (let i = 0; i < 4; i++) expect((await s.send({ documentId: await s.another(), forCorrection: true })).status).toBe(202);
    expect((await s.send({ documentId: await s.another(), forCorrection: true })).body.code).toBe('DIS_CORRECTION_FULL');
  });
});

describe("CBP's answers", () => {
  it('are in the history of the entry, and only a refusal or a rejection is in the inbox', async () => {
    const s = await setup();
    const { id } = await s.send();
    await passed(id);
    const notices = () => prisma.notification.findMany({ where: { orgId: s.org.id }, orderBy: { createdAt: 'asc' } });
    expect(await notices()).toEqual([]);
    const rejection = review(sent[0], 'REJECTED', 'Not readable');
    await answer(rejection, rejection);
    expect(await notices()).toMatchObject([{ type: 'entry_cbp_notice', severity: 'critical', abiDocumentId: s.entry.id, linkUrl: `/abi-documents/${s.entry.id}`, title: `CBP rejected a document of entry ${s.entry.entryNumber}`, message: expect.stringContaining('Not readable') }]);
    const history = (await filingHistory(s.org.id, 'abi_document', s.entry.id, 1, 50))!.data;
    const lines = history.map((l) => [l.action, l.facts.verdict ?? null]);
    expect(lines).toContainEqual(['dis.native_add', null]);
    expect(lines).toContainEqual(['cbp.answered', 'RECEIVED']);
    expect(lines).toContainEqual(['cbp.answered', 'REJECTED']);
    expect(JSON.stringify(history)).toContain('Not readable');
    expect(JSON.stringify(history)).not.toContain('123-45-6789');
    expect((await s.look()).sent[0]).toMatchObject({ state: 'REJECTED', cbpTexts: ['Not readable'], canReplace: true });
  });

  it('a refusal is told too, and lets the file go again', async () => {
    const s = await setup();
    const { id } = await s.send();
    await answer(validation((await sendOf(id)).userDataTag, 'FAILED', 'Entry not found'));
    expect(await prisma.notification.findMany({ where: { orgId: s.org.id } })).toMatchObject([{ title: expect.stringContaining('refused'), message: expect.stringContaining('Entry not found') }]);
    expect((await s.send()).status).toBe(202);
  });

  it('no answer is told to the broker, about the entry', async () => {
    const s = await setup();
    const { id } = await s.send();
    expect((await sendOf(id)).status).toBe('SENT');
    await flagUnansweredTransmissions({ abi: true, air: true, dis: true }, new Date(Date.now() + 60 * 60_000));
    expect(await prisma.notification.findMany({ where: { orgId: s.org.id } })).toMatchObject([{ linkUrl: `/abi-documents/${s.entry.id}`, abiDocumentId: s.entry.id }]);
  });
});

describe('approval', () => {
  const wanted = async () => {
    const s = await setup();
    await prisma.organization.update({ where: { id: s.org.id }, data: { approvalScope: 'ENTRIES' } });
    const boss = await prisma.user.create({ data: { orgId: s.org.id, email: `${randomUUID()}@example.test`, passwordHash: 'x', firstName: 'Lee', lastName: 'Holder', mfaEnabled: true, emailVerified: true } });
    const right = await prisma.filingApprover.create({ data: { orgId: s.org.id, userId: boss.id, isLicenceHolder: true } });
    return { ...s, boss, right };
  };

  it('is needed when the company wants it, counts for that file and label, and is used up', async () => {
    const s = await wanted();
    expect(await s.send()).toMatchObject({ status: 409, body: { code: 'APPROVAL_NEEDED' } });
    expect(await s.send({ askApproval: true })).toMatchObject({ status: 409, body: { code: 'APPROVAL_REQUESTED' } });
    expect(await prisma.disSubmission.count({ where: { orgId: s.org.id } })).toBe(0);
    const [request] = await readHistory(s.org.id, s.entry.id);
    expect(request).toMatchObject({ entityType: 'document', entityId: s.document.id, status: 'REQUESTED', problem: null, proposed: { document: { label: 'COMMERCIAL_INVOICE', entryId: s.entry.id } } });
    const queue = await prisma.notification.findMany({ where: { orgId: s.org.id, userId: s.boss.id } });
    expect(queue).toMatchObject([{ linkUrl: `/abi-documents/${s.entry.id}`, title: expect.stringContaining('ocument (Commercial invoice) of entry') }]);
    await prisma.filingApproval.update({ where: { id: request.id }, data: { status: 'APPROVED', approverId: s.right.id, decidedById: s.boss.id, decidedByName: 'Lee Holder', decidedAt: new Date() } });
    expect(await s.send({ label: 'PACKING_LIST' })).toMatchObject({ status: 409, body: { code: 'APPROVAL_OUTDATED' } });
    expect(sent).toEqual([]);
    const out = await s.send();
    expect(out.status, JSON.stringify(out.body)).toBe(202);
    expect(await prisma.filingApproval.findUnique({ where: { id: request.id } })).toMatchObject({ status: 'USED' });
    expect((await sendOf(out.id)).approvalId).toBe(request.id);
    const actions = (await filingHistory(s.org.id, 'abi_document', s.entry.id, 1, 50))!.data.map((l) => l.action);
    expect(actions).toEqual(expect.arrayContaining(['approvals.requested', 'dis.native_add']));
  });

  it('counts for the request it was asked for, and says so', async () => {
    const s = await wanted();
    await notice(s, 'SO', { code: '96' });
    const [{ key }] = (await s.look()).requests;
    expect((await s.send({ askApproval: true, request: { kind: 'notice', key } })).body.code).toBe('APPROVAL_REQUESTED');
    const [request] = await readHistory(s.org.id, s.entry.id);
    expect(request.proposed).toMatchObject({ document: { request: 'UNKNOWN', answers: key } });
    await prisma.filingApproval.update({ where: { id: request.id }, data: { status: 'APPROVED', approverId: s.right.id, decidedById: s.boss.id, decidedByName: 'Lee Holder', decidedAt: new Date() } });
    expect((await s.send({ request: { kind: 'unknown' } })).body.code).toBe('APPROVAL_OUTDATED');
    expect((await s.send({ request: { kind: 'notice', key } })).status).toBe(202);
  });

  it('is given by an approver who sends it', async () => {
    const s = await wanted();
    expect((await s.send({}, s.boss.id)).status).toBe(202);
    expect(await readHistory(s.org.id, s.entry.id)).toMatchObject([{ kind: 'OWN_SEND', status: 'USED' }]);
  });
});

it('is in the submission log and the audit pack of the entry', async () => {
  const s = await setup();
  const { id } = await s.send();
  expect(await prisma.cbpTransmission.findMany({ where: transmissionLogWhere(s.org.id), select: { entityId: true } })).toEqual([{ entityId: id }]);
  expect((await messagesOf(s.org.id, 'abi_document', s.entry.id)).messages).toMatchObject([{ way: 'sent', application: 'DIS', status: 'SENT' }]);

  // Received, and even rejected, its send went well; neither may read as accepted.
  const seen = async () => { const tx = await sendOf(id); return [tx.status, (await loadTransmissionLog(s.org.id, [tx.id])).get(tx.id)!.documentState, (await messagesOf(s.org.id, 'abi_document', s.entry.id)).messages.find((m) => m.way === 'sent')!.status]; };
  await passed(id);
  expect(await seen()).toEqual(['ACCEPTED', 'RECEIVED', 'DOCUMENT_RECEIVED']);
  await answer(review(sent[0], 'REJECTED', 'Not readable'));
  expect(await seen()).toEqual(['ACCEPTED', 'REJECTED', 'DOCUMENT_REJECTED']);
  const tx = await sendOf(id);
  expect((await loadTransmissionLog(s.org.id, [tx.id])).get(tx.id)!.answers.at(-1)!.narrative).toBe('Not readable');
});
