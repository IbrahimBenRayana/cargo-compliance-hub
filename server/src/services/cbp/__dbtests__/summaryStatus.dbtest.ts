/** An entry summary status notification (UC), from the stored message to the entry and its people. */
import { randomUUID } from 'node:crypto';
import { it, expect, beforeEach, afterAll } from 'vitest';
import { prisma } from '../../../config/database.js';
import { makeEntry, makeOrg } from '../../../__dbtests__/fixtures.js';
import { buildBatch } from '../../../abi-engine/envelope/batch.js';
import { writeRecord } from '../../../abi-engine/records/codec.js';
import { UC_E1, UC_E3, UC_SO70 } from '../../../abi-engine/apps/uc/recordDefs.js';
import { dispatchPending } from '../dispatcher.js';
import { envelopeKeys } from '../inbound.js';
import { businessKeyHandler, taggedTransmissionHandler } from '../transmissionHandlers.js';

beforeEach(() => prisma.$executeRaw`UPDATE cbp_inbound_messages SET dispatched_at = now() WHERE dispatched_at IS NULL`);
afterAll(() => prisma.$disconnect());

const org = makeOrg();
async function acceptedEntry(over: Record<string, unknown> = {}) {
  const { org: o, user, filerCode } = await org;
  const entry = await makeEntry(o.id, user.id, filerCode, { status: 'ACCEPTED', cbpState: 'ON_FILE', entrySummaryStatus: 'ACCEPTED', mbolNumber: 'MAEU123' });
  const number = entry.entryNumber!.replaceAll('-', '');
  const tx = await prisma.cbpTransmission.create({
    data: {
      orgId: o.id, environment: 'MOCK', application: 'AE', action: 'A', entityType: 'abi_document', entityId: entry.id, filerCode, entryNumber: number,
      userDataTag: randomUUID().replaceAll('-', '').slice(0, 20), wireText: 'A', status: 'ACCEPTED', sendProtocol: 2, ...over,
    } as never,
  });
  return { id: entry.id, number, tx };
}
const notice = (number: string, code: string, remarks?: string) => [
  writeRecord(UC_E1, { dispositionTypeCode: code, sourceOfActionCode: '1', dateOfAction: '102926', entryFilerCode: number.slice(0, 3), entryNumber: number.slice(3) }),
  ...(remarks ? [writeRecord(UC_E3, { remarks })] : [])];
async function arrives(...transactionLines: string[]) { return arrivesWith(undefined, ...transactionLines); }
async function arrivesWith(userData: string | undefined, ...transactionLines: string[]) {
  const lines = buildBatch({ sender: { siteCode: '1303', idCode: 'S7P', password: 'X' }, appId: 'UC', blocks: [{ port: '1303', filerCode: 'S7P', userData, transactionLines }] });
  return prisma.cbpInboundMessage.create({ data: { environment: 'MOCK', mqMessageId: randomUUID().replaceAll('-', ''), rawText: lines.join('\n'), ...envelopeKeys(lines) } });
}
const run = () => dispatchPending({ environment: 'MOCK', scope: 'abi', handlers: [taggedTransmissionHandler, businessKeyHandler] });
const row = (id: string) => prisma.cbpInboundMessage.findUniqueOrThrow({ where: { id } });
const told = (abiDocumentId: string) => prisma.notification.findMany({ where: { abiDocumentId, type: 'entry_cbp_notice' }, orderBy: { createdAt: 'asc' } });

it('puts it on the right entry, tells its people, and leaves the entry as it is', async () => {
  const [entry, other] = [await acceptedEntry(), await acceptedEntry()];
  const before = await prisma.abiDocument.findUniqueOrThrow({ where: { id: entry.id } });
  const m = await arrives(...notice(entry.number, '3', 'SEND THE MILL CERTIFICATE'));
  await run();
  expect(await row(m.id)).toMatchObject({ matchedEntityType: 'abi_document', matchedEntityId: entry.id, transmissionId: entry.tx.id, parsed: { application: 'UC', conditions: [{ code: '3' }] } });
  const [n, ...more] = await told(entry.id);
  expect(more).toHaveLength(0);
  expect(n).toMatchObject({ title: `CBP wants documents for entry ${entry.number}`, linkUrl: `/abi-documents/${entry.id}` });
  expect(n.message).toContain('SEND THE MILL CERTIFICATE');
  expect(n.message).toContain('Bill MAEU123. Dated Oct 29, 2026.');
  expect(await told(other.id)).toHaveLength(0);
  expect(await prisma.abiDocument.findUniqueOrThrow({ where: { id: entry.id } })).toEqual(before);
  expect(await prisma.cbpTransmission.findUniqueOrThrow({ where: { id: entry.tx.id } })).toMatchObject({ status: 'ACCEPTED' });
});

it.each(['SENT', 'NOT_RECEIVED'])('is about the entry, not about a document sent for it later (%s)', async (status) => {
  const entry = await acceptedEntry();
  const { orgId, filerCode } = entry.tx;
  await prisma.cbpTransmission.create({ data: { orgId, environment: 'MOCK', application: 'DIS', action: 'A', entityType: 'dis_submission', entityId: randomUUID(), filerCode, entryNumber: entry.number, userDataTag: randomUUID().replaceAll('-', '').slice(0, 20), wireText: 'X', status, sendProtocol: 2 } });
  const m = await arrives(...notice(entry.number, '3'));
  await run();
  expect(await row(m.id)).toMatchObject({ matchedEntityType: 'abi_document', matchedEntityId: entry.id });
  expect(await told(entry.id)).toHaveLength(1);
});

it('tells about a copy of the same notice once, and about another one of the same day too', async () => {
  const entry = await acceptedEntry();
  for (const remarks of ['SEND THE INVOICE', 'SEND THE INVOICE', 'SEND THE PACKING LIST']) await arrives(...notice(entry.number, '3', remarks));
  await run();
  expect(await told(entry.id)).toHaveLength(2);
});

it('only records what leaves nothing to do', async () => {
  const entry = await acceptedEntry();
  const m = await arrives(...notice(entry.number, 'P'), writeRecord(UC_SO70, { governmentAgencyCode: 'FDA', pgaEntryLevelStatusCode: '07', pgaEntryLevelStatusMessage: 'MAY PROCEED' }));
  await run();
  expect(await row(m.id)).toMatchObject({ matchedEntityId: entry.id, dispatchedAt: expect.any(Date), parsed: { conditions: [{ code: 'P' }] } });
  expect(await told(entry.id)).toHaveLength(0);
});

it('gives each of two notices in one message to its own entry', async () => {
  const [a, b] = [await acceptedEntry(), await acceptedEntry()];
  await arrives(...notice(a.number, '4'), ...notice(b.number, 'D'));
  await run();
  expect(await told(a.id)).toMatchObject([{ title: `CBP rejected the summary of entry ${a.number} or a correction to it` }]);
  expect(await told(b.id)).toMatchObject([{ title: `CBP started a detention process for entry ${b.number}` }]);
  expect(await prisma.abiDocument.findUniqueOrThrow({ where: { id: a.id } })).toMatchObject({ status: 'REJECTED', entrySummaryStatus: 'REJECTED', cbpState: 'ON_FILE' });
  expect(await prisma.abiDocument.findUniqueOrThrow({ where: { id: b.id } })).toMatchObject({ status: 'ACCEPTED', entrySummaryStatus: 'ACCEPTED' });
});

it('is told also when it comes back under the tag of our send', async () => {
  const entry = await acceptedEntry({ userDataTag: `MCL${randomUUID().replaceAll('-', '').slice(0, 17).toUpperCase()}` });
  await arrivesWith(entry.tx.userDataTag, ...notice(entry.number, 'D'));
  await run();
  expect(await told(entry.id)).toHaveLength(1);
});

it('is told about an entry we took for not received, which stays as it is', async () => {
  const entry = await acceptedEntry({ status: 'NOT_RECEIVED' });
  const m = await arrives(...notice(entry.number, '4'));
  await run();
  expect(await told(entry.id)).toHaveLength(1);
  expect(await row(m.id)).toMatchObject({ matchedEntityType: 'cbp_transmission' });
  expect(await prisma.abiDocument.findUniqueOrThrow({ where: { id: entry.id } })).toMatchObject({ status: 'ACCEPTED' });
  expect(await prisma.cbpTransmission.findUniqueOrThrow({ where: { id: entry.tx.id } })).toMatchObject({ status: 'NOT_RECEIVED' });
});

it('stays unmatched when we never sent the entry', async () => {
  const m = await arrives(...notice('S7P99999999', '4'));
  await run();
  expect(await row(m.id)).toMatchObject({ dispatchedAt: expect.any(Date), matchedEntityType: null });
});
