/** DIS certification sends and CBP's answers to them, on a real database (docs/specs/dis.md). */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeOrg } from '../../../__dbtests__/fixtures.js';
import { BRIDGE_REFUSED } from '../../../abi-engine/transport/mqiptTransport.js';
import { prisma } from '../../../config/database.js';
import { env } from '../../../config/env.js';
import { dispatchPending } from '../../cbp/dispatcher.js';
import { processInbound } from '../../cbp/inboundJob.js';
import { readRecord, writeRecord } from '../../cbp/recordCopy.js';
import { resolveSend } from '../../cbp/resolveSend.js';
import { cbpDisTransport, cbpTrafficConfig, cbpTransport } from '../../cbp/transport.js';
import { flagUnansweredTransmissions } from '../../cbp/unanswered.js';
import { disEnvelopeKeys, disHandler } from '../answers.js';
import { certTestSchema, listTests, previewTest, sendTest, sentTests } from '../cert.js';
import { testFile } from '../certFiles.js';
import { sha256 } from '../file.js';

let sent: string[] = [];
beforeEach(() => {
  sent = [];
  vi.spyOn(env, 'DIS_NATIVE', 'get').mockReturnValue('staff');
  vi.spyOn(cbpDisTransport, 'send').mockImplementation(async ([xml]) => { sent.push(xml); return { messageId: randomUUID().replace(/-/g, '') }; });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await prisma.cbpInboundMessage.updateMany({ where: { dispatchedAt: null }, data: { dispatchedAt: new Date() } });
});
afterAll(() => prisma.$disconnect());

const ENTRY = 'S7P-1234567-8';
async function staff() {
  const { org, user } = await makeOrg();
  return { id: user.id, orgId: org.id, email: user.email };
}
type Caller = Awaited<ReturnType<typeof staff>>;
const ask = (input: Record<string, unknown>) => certTestSchema.parse(input);
const send = async (caller: Caller, input: Record<string, unknown> = { test: 'invoice-pdf', entryNumber: ENTRY }) => {
  const out = await sendTest(caller, ask(input));
  return { ...out, id: out.body.submissionId as string };
};
const rowOf = (id: string) => prisma.disSubmission.findUniqueOrThrow({ where: { id } });
const sendOf = (id: string) => prisma.cbpTransmission.findFirstOrThrow({ where: { entityId: id } });
const field = (xml: string, name: string) => new RegExp(`<DIS:${name}>([^<]*)<`).exec(xml)?.[1];

const envelope = (body: string) => `<?xml version="1.0"?><ns:MessageEnvelope xmlns:ns="http://cbp.dhs.gov/DIS"><ns:MessageBody>${body}</ns:MessageBody></ns:MessageEnvelope>`;
const validation = (messageId: string, status: string, documentId = 'x', documentStatus = status, text = 'Told so') => envelope(
  `<ns:MessageValidationResponse><ns:MessageLevelResult><ns:ProcessedMessageHeader><ns:MessageID>${messageId}</ns:MessageID></ns:ProcessedMessageHeader>`
  + `<ns:MessageProcessingResult><ns:ProcessingStatus>${status}</ns:ProcessingStatus></ns:MessageProcessingResult></ns:MessageLevelResult>`
  + `<ns:DocumentLevelResult><ns:ProcessedDocumentHeader><ns:DocumentID>${documentId}</ns:DocumentID></ns:ProcessedDocumentHeader>`
  + `<ns:DocumentProcessingResult><ns:ProcessingStatus>${documentStatus}</ns:ProcessingStatus><ns:ProcessingLogText>${text}</ns:ProcessingLogText></ns:DocumentProcessingResult></ns:DocumentLevelResult></ns:MessageValidationResponse>`);
const review = (documentId: string, status: string, comment = 'Seen', fileName = 'x.pdf') => envelope(
  `<ns:DocumentReviewResponse><ns:DocumentHeader><ns:DocumentID>${documentId}</ns:DocumentID><ns:CompleteFileName>${fileName}</ns:CompleteFileName></ns:DocumentHeader>`
  + `<ns:DocumentReviewResult><ns:DocumentReviewStatus>${status}</ns:DocumentReviewStatus><ns:DocumentReviewComment>${comment}</ns:DocumentReviewComment></ns:DocumentReviewResult></ns:DocumentReviewResponse>`);

/** Stored as the queue reader does, then handed out. */
async function answer(...texts: string[]) {
  const ids: string[] = [];
  for (const rawText of texts) {
    ids.push((await prisma.cbpInboundMessage.create({ data: { environment: 'MOCK', mqMessageId: randomUUID().replace(/-/g, ''), rawText, ...disEnvelopeKeys(rawText.split('\n'), rawText) } })).id);
  }
  await dispatchPending({ environment: 'MOCK', handlers: [disHandler], scope: 'dis' });
  return prisma.cbpInboundMessage.findMany({ where: { id: { in: ids } }, orderBy: { receivedAt: 'asc' } });
}

describe('sending a test', () => {
  it('sends the file, and keeps only its checksum', async () => {
    const caller = await staff();
    const out = await send(caller);
    expect(out).toMatchObject({ httpStatus: 202, body: { status: 'SENT' } });
    const { bytes } = testFile('pdf');
    expect(sent[0]).toContain(`<DIS:DocumentObject>${bytes.toString('base64')}</DIS:DocumentObject>`);

    const stored = await sendOf(out.id);
    expect(stored).toMatchObject({ application: 'DIS', status: 'SENT', environment: 'MOCK', entryNumber: 'S7P12345678' });
    expect(stored.wireText).toBe(sent[0].replace(bytes.toString('base64'), `[file: ${bytes.length} bytes, sha256 ${sha256(bytes)}]`));
    expect(field(sent[0], 'MessageID')).toBe(stored.userDataTag);
    expect(await rowOf(out.id)).toMatchObject({ state: 'WAITING', disDocumentId: field(sent[0], 'DocumentID'), fileName: field(sent[0], 'CompleteFileName'), fileSha256: sha256(bytes), fileBytes: bytes.length, requestId: 'UNSOLICITED' });
  });

  it('shows the same message first, and sends and stores nothing for that', async () => {
    const caller = await staff();
    const seen = await previewTest(caller, ask({ test: 'request', entryNumber: ENTRY, requestId: 'ABC123' }));
    expect(sent).toEqual([]);
    expect(await prisma.disSubmission.count({ where: { orgId: caller.orgId } })).toBe(0);
    const { id } = await send(caller, { test: 'request', entryNumber: ENTRY, requestId: 'ABC123' });
    // Its own numbers, the name made from them, and the time are new for every message.
    const same = (xml: string) => xml.replace(/<DIS:(MessageID|DocumentID|SentDateTime|CompleteFileName)>[^<]*/g, '<DIS:$1>');
    expect(same(seen.body.xml as string)).toBe(same((await sendOf(id)).wireText));
    expect(Math.abs((seen.body.messageBytes as number) - Buffer.byteLength(sent[0]))).toBe(0);
  });

  it('can build and send every test there is', async () => {
    const caller = await staff();
    const { id: earlierId } = await send(caller);
    const all = { entryNumber: ENTRY, scac: 'MAEU', billNumber: '123456789', requestId: 'ABC123', reference: 'CORR1', earlierId };
    for (const { id: test } of listTests()) expect(await send(caller, { test, ...all }), test).toMatchObject({ httpStatus: 202 });
    const [first, ...others] = sent;
    const of = (test: string) => others[listTests().findIndex((t) => t.id === test)];
    expect(of('packing-list')).toContain('<DIS:Bill><DIS:SCAC>MAEU</DIS:SCAC><DIS:BillNumber>123456789</DIS:BillNumber></DIS:Bill>');
    expect(field(of('request-unknown'), 'CBPRequestID')).toBe('UNKNOWN');
    expect(field(of('reference'), 'ReferenceNumber')).toBe('CORR1');
    expect(field(of('invoice-pdf'), 'ReferenceNumber')).toBeUndefined();
    expect(field(of('bad-label'), 'DocumentLabel')).toBe('NOT_A_LABEL');
    expect(of('large').length).toBeGreaterThan(13_900_000);
    for (const test of ['replace', 'withdraw', 'repeated-id']) expect(field(of(test), 'DocumentID'), test).toBe(field(first, 'DocumentID'));
    expect(field(of('withdraw'), 'CompleteFileName')).toBe(field(first, 'CompleteFileName'));
    expect(of('withdraw')).toContain('<DIS:DocumentObject></DIS:DocumentObject>');
    expect(field(of('replace'), 'CompleteFileName')).not.toBe(field(first, 'CompleteFileName'));
    expect((await sentTests(caller.orgId)).length).toBe(listTests().length + 1);
  });

  it('replaces an answer to a request, with a reference, as just that', async () => {
    const caller = await staff();
    const { id: asked } = await send(caller, { test: 'request', entryNumber: ENTRY, requestId: 'ABC123' });
    const { id: referred } = await send(caller, { test: 'reference', entryNumber: ENTRY, reference: 'CORR1' });
    sent = [];
    await send(caller, { test: 'replace', earlierId: asked });
    await send(caller, { test: 'replace', earlierId: referred });
    expect([field(sent[0], 'CBPRequestID'), field(sent[1], 'ReferenceNumber')]).toEqual(['ABC123', 'CORR1']);
  });

  it('says what is missing, and refuses a document of another company', async () => {
    const [caller, other] = [await staff(), await staff()];
    expect(await sendTest(caller, ask({ test: 'request', entryNumber: ENTRY }))).toMatchObject({ httpStatus: 422, body: { error: "This test needs CBP's request number." } });
    const { id: earlierId } = await send(other);
    expect(await send(caller, { test: 'withdraw', earlierId })).toMatchObject({ httpStatus: 404 });
    expect(sent).toHaveLength(1);
    expect(certTestSchema.safeParse({ test: 'invoice-pdf', entryNumber: '1' }).success).toBe(false);
    expect(certTestSchema.safeParse({ test: 'invoice-pdf', label: 'OTHER' }).success).toBe(false);
  });

  it('never reaches CBP without its own switch, and never production', async () => {
    const caller = await staff();
    vi.spyOn(cbpTrafficConfig, 'transport', 'get').mockReturnValue('mqipt');
    expect(await send(caller)).toMatchObject({ httpStatus: 409, body: { code: 'DIS_CERT_SEND_OFF' } });
    vi.spyOn(env, 'DIS_CERT_SEND', 'get').mockReturnValue(true);
    vi.spyOn(env, 'DIS_PROD_ENABLED', 'get').mockReturnValue(true);
    vi.spyOn(cbpTrafficConfig, 'environment', 'get').mockReturnValue('PROD');
    expect(await send(caller)).toMatchObject({ httpStatus: 409, body: { code: 'DIS_CERT_ONLY' } });
    expect(sent).toEqual([]);
  });

  it('says that nothing was sent when the queue refused it, and that it is not sure when it cannot know', async () => {
    const caller = await staff();
    vi.spyOn(cbpDisTransport, 'send').mockRejectedValueOnce(new Error(`${BRIDGE_REFUSED}: too large`)).mockRejectedValueOnce(new Error('timeout'));
    expect(await send(caller)).toMatchObject({ httpStatus: 502, body: { status: 'FAILED', error: 'Nothing was sent.' } });
    expect(await send(caller)).toMatchObject({ httpStatus: 202, body: { status: 'UNKNOWN' } });
  });
});

describe("CBP's answers", () => {
  const started = async () => {
    const caller = await staff();
    const { id } = await send(caller);
    return { caller, id, tag: (await sendOf(id)).userDataTag, documentId: (await rowOf(id)).disDocumentId };
  };

  it('received is not accepted', async () => {
    const { id, tag } = await started();
    const [message] = await answer(validation(tag, 'PASSED'));
    expect(message).toMatchObject({ application: 'DIS', userDataTag: tag, matchedEntityType: 'dis_submission', matchedEntityId: id });
    expect(await rowOf(id)).toMatchObject({ state: 'RECEIVED', validatedAt: expect.any(Date), reviewedAt: null });
    expect(await sendOf(id)).toMatchObject({ status: 'ACCEPTED' });
  });

  it('refused, with the reason, also when only the document failed', async () => {
    const { id, tag, documentId } = await started();
    await answer(validation(tag, 'PASSED', documentId, 'FAILED', 'Label not known'));
    expect(await rowOf(id)).toMatchObject({ state: 'REFUSED', cbpTexts: ['Label not known'] });
    expect(await sendOf(id)).toMatchObject({ status: 'REJECTED' });
  });

  it('a review comes before, after or without the validation, and is never undone by it', async () => {
    const { id, tag, documentId } = await started();
    await answer(review(documentId, 'UNDER_REVIEW'));
    expect((await rowOf(id)).state).toBe('UNDER_REVIEW');
    await answer(review(documentId, 'REJECTED', 'Not legible'));
    await answer(validation(tag, 'PASSED'), review(documentId, 'UNDER_REVIEW'), validation(tag, 'PASSED'));
    expect(await rowOf(id)).toMatchObject({ state: 'REJECTED', cbpTexts: ['Not legible'] });
    // CBP has it, whatever it thinks of it.
    expect((await sendOf(id)).status).toBe('ACCEPTED');
    await answer(review(documentId, 'ACCEPTED'));
    expect((await rowOf(id)).state).toBe('ACCEPTED');
  });

  it('a late review of the first document is not taken for one of its replacement', async () => {
    const { caller, id, documentId } = await started();
    const { id: second } = await send(caller, { test: 'replace', earlierId: id });
    const { id: withdrawal } = await send(caller, { test: 'withdraw', earlierId: id });
    const states = async () => [(await rowOf(id)).state, (await rowOf(second)).state, (await rowOf(withdrawal)).state];
    const [unclear] = await answer(review(documentId, 'ACCEPTED', 'Seen', 'other.pdf'));
    expect(unclear).toMatchObject({ matchedEntityId: null, dispatchedAt: expect.any(Date) });
    expect(await states()).toEqual(['WAITING', 'WAITING', 'WAITING']);
    await answer(review(documentId, 'ACCEPTED', 'Seen', (await rowOf(id)).fileName));
    expect(await states()).toEqual(['ACCEPTED', 'WAITING', 'WAITING']);
    await answer(review(documentId, 'REJECTED', 'Seen', (await rowOf(second)).fileName));
    expect(await states()).toEqual(['ACCEPTED', 'REJECTED', 'WAITING']);
  });

  it('what it cannot place or read is kept for our staff, and changes nothing', async () => {
    const { id, tag } = await started();
    const messages = await answer(validation('MCL000000000000000000', 'PASSED'), 'not xml', '<!DOCTYPE a><a/>', '<a>'.repeat(150) + '</a>'.repeat(150), review('other', 'ACCEPTED'));
    for (const m of messages) expect(m).toMatchObject({ application: 'DIS', dispatchedAt: expect.any(Date), matchedEntityType: null });
    // Of the other CBP system.
    await prisma.cbpInboundMessage.create({ data: { environment: 'CERT', mqMessageId: randomUUID().replace(/-/g, ''), rawText: validation(tag, 'PASSED'), application: 'DIS' } });
    await dispatchPending({ environment: 'CERT', handlers: [disHandler], scope: 'dis' });
    expect((await rowOf(id)).state).toBe('WAITING');
  });

  it('neither yes nor no, or a yes after a no, is for our staff to read', async () => {
    const { id, tag } = await started();
    await answer(validation(tag, 'PENDING'));
    expect([(await rowOf(id)).state, (await sendOf(id)).status]).toEqual(['WAITING', 'CONDITIONAL']);
    const second = await started();
    await answer(validation(second.tag, 'FAILED'), validation(second.tag, 'PASSED'));
    expect([(await rowOf(second.id)).state, (await sendOf(second.id)).status]).toEqual(['REFUSED', 'CONDITIONAL']);
  });

  it('a clear answer settles one that was only unclear, but not two that say the opposite', async () => {
    const { id, tag } = await started();
    await answer(validation(tag, 'PENDING'), validation(tag, 'PASSED'));
    expect([(await rowOf(id)).state, (await sendOf(id)).status]).toEqual(['RECEIVED', 'ACCEPTED']);
    await answer(review((await rowOf(id)).disDocumentId, 'LOOKED_AT'), review((await rowOf(id)).disDocumentId, 'ACCEPTED'));
    expect([(await rowOf(id)).state, (await sendOf(id)).status]).toEqual(['ACCEPTED', 'ACCEPTED']);
    const second = await started();
    await answer(validation(second.tag, 'PASSED'), validation(second.tag, 'FAILED'), validation(second.tag, 'PASSED'));
    expect((await sendOf(second.id)).status).toBe('CONDITIONAL');
  });

  it('a review never replaces one CBP wrote later', async () => {
    const { id } = await started();
    const at = (time: string, status: string) => review(id, status).replace('<ns:MessageBody>', `<ns:MessageHeader><ns:SentDateTime>${time}</ns:SentDateTime></ns:MessageHeader><ns:MessageBody>`);
    const rejected = at('2026-12-30T10:00:00-05:00', 'REJECTED');
    await answer(rejected, at('2026-12-31T10:00:00-05:00', 'ACCEPTED'), rejected);
    expect((await rowOf(id)).state).toBe('ACCEPTED');
    // A time that cannot be right counts as none.
    await answer(at('2099-01-01T00:00:00Z', 'UNDER_REVIEW'), at('2099-01-01T00:00:00Z', 'REJECTED'));
    await answer(review(id, 'ACCEPTED'));
    expect((await rowOf(id)).state).toBe('ACCEPTED');
  });

  it('an answer that is faster than the send waits for it', async () => {
    const { id, tag } = await started();
    await prisma.cbpTransmission.updateMany({ where: { entityId: id }, data: { status: 'QUEUED' } });
    const [early] = await answer(validation(tag, 'PASSED'));
    expect(early).toMatchObject({ dispatchedAt: null, failingSince: null });
    await prisma.cbpTransmission.updateMany({ where: { entityId: id }, data: { status: 'SENT' } });
    await answer();
    expect((await rowOf(id)).state).toBe('RECEIVED');
  });

  it('settles a send we were not sure of', async () => {
    const { id, tag } = await started();
    await prisma.cbpTransmission.updateMany({ where: { entityId: id }, data: { status: 'UNKNOWN' } });
    await answer(validation(tag, 'PASSED'));
    expect((await sendOf(id)).status).toBe('ACCEPTED');
  });
});

describe('with the other queues', () => {
  it('reads the answers from its own queue, and the ABI run does not see them', async () => {
    const caller = await staff();
    const { id } = await send(caller);
    const text = validation((await sendOf(id)).userDataTag, 'PASSED');
    const msgId = randomUUID().replace(/-/g, '');
    vi.spyOn(cbpTransport, 'browse').mockResolvedValue({ messages: [], emptied: true });
    vi.spyOn(cbpDisTransport, 'browse').mockResolvedValueOnce({ messages: [{ msgId, lines: text.split('\n'), text }], emptied: true });
    const ack = vi.spyOn(cbpDisTransport, 'ack').mockResolvedValue({ acked: [msgId], missing: [] });
    // Off is the rollback; what was sent still gets its answer.
    vi.spyOn(env, 'DIS_NATIVE', 'get').mockReturnValue('off');
    const run = await processInbound();
    expect(run).toMatchObject({ dispatch: { matched: 0 }, dis: { pull: { stored: 1, acked: 1 }, dispatch: { matched: 1 } } });
    expect(ack).toHaveBeenCalledWith([msgId]);
    expect((await rowOf(id)).state).toBe('RECEIVED');
  });

  it('a queue CBP has not opened yet stops nothing else', async () => {
    vi.spyOn(cbpTransport, 'browse').mockResolvedValue({ messages: [], emptied: true });
    vi.spyOn(cbpDisTransport, 'browse').mockRejectedValue(new Error('DIS queues are not configured on this bridge'));
    expect(await processInbound()).toMatchObject({ pull: { received: 0 }, dis: { error: expect.stringContaining('not configured') } });
  });

  it('is only called unanswered when its own queue was read', async () => {
    const caller = await staff();
    const { id } = await send(caller);
    vi.spyOn(env, 'CBP_ALERT_CUSTOMERS', 'get').mockReturnValue('true' as never);
    const later = new Date(Date.now() + 25 * 60_000);
    const told = () => prisma.notification.count({ where: { orgId: caller.orgId } });
    await flagUnansweredTransmissions({ abi: true, air: true, dis: false }, later);
    expect(await told()).toBe(0);
    await flagUnansweredTransmissions({ abi: true, air: true, dis: true }, later);
    expect(await told()).toBe(1);
    expect((await sendOf(id)).status).toBe('SENT');
  });

  it('our staff can settle one CBP never got, and a late answer then tells what became of the document', async () => {
    const caller = await staff();
    const { id } = await send(caller);
    const { id: sendId, userDataTag } = await sendOf(id);
    await prisma.cbpTransmission.update({ where: { id: sendId }, data: { status: 'UNKNOWN' } });
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60 * 60_000);
    vi.spyOn(cbpTransport, 'browse').mockResolvedValue({ messages: [], emptied: true });
    const settle = () => resolveSend({ id: sendId, outcome: 'NOT_RECEIVED', reason: 'test', checkedWhere: 'test', reviewed: [], userId: caller.id });
    vi.spyOn(cbpDisTransport, 'browse').mockRejectedValueOnce(new Error('down')).mockResolvedValue({ messages: [], emptied: true });
    expect(await settle()).toMatchObject({ ok: false, code: 'QUEUE_NOT_READ' });
    expect(await settle()).toEqual({ ok: true, status: 'NOT_RECEIVED' });
    const [late] = await answer(validation(userDataTag, 'PASSED'));
    expect(late).toMatchObject({ matchedEntityType: 'cbp_transmission', matchedEntityId: sendId });
    expect([(await rowOf(id)).state, (await sendOf(id)).status]).toEqual(['RECEIVED', 'NOT_RECEIVED']);
  });
});

it('comes back from the copy outside this server', async () => {
  const caller = await staff();
  const { id } = await send(caller);
  const before = await rowOf(id);
  const copy = JSON.parse(JSON.stringify(await readRecord('dis_submission', id)));
  await prisma.disSubmission.delete({ where: { id } });
  await prisma.$transaction((db) => writeRecord(db, copy));
  expect(await rowOf(id)).toEqual(before);
});
