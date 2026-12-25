/** An entry summary status notification (UC), from the stored message to the entry and its people. */
import { randomUUID } from 'node:crypto';
import { it, expect, beforeEach, afterAll } from 'vitest';
import { prisma } from '../../../config/database.js';
import { makeEntry, makeOrg } from '../../../__dbtests__/fixtures.js';
import { buildBatch } from '../../../abi-engine/envelope/batch.js';
import { writeRecord } from '../../../abi-engine/records/codec.js';
import { UC_E1, UC_E3 } from '../../../abi-engine/apps/uc/recordDefs.js';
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
async function arrives(...transactionLines: string[]) {
  const lines = buildBatch({ sender: { siteCode: '1303', idCode: 'S7P', password: 'X' }, appId: 'UC', blocks: [{ port: '1303', filerCode: 'S7P', transactionLines }] });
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

it('tells about a copy of the same notice once, and about another one of the same day too', async () => {
  const entry = await acceptedEntry();
  for (const remarks of ['SEND THE INVOICE', 'SEND THE INVOICE', 'SEND THE PACKING LIST']) await arrives(...notice(entry.number, '3', remarks));
  await run();
  expect(await told(entry.id)).toHaveLength(2);
});

it('gives each of two notices in one message to its own entry', async () => {
  const [a, b] = [await acceptedEntry(), await acceptedEntry()];
  await arrives(...notice(a.number, '4'), ...notice(b.number, 'D'));
  await run();
  expect(await told(a.id)).toMatchObject([{ title: `CBP rejected the summary of entry ${a.number}` }]);
  expect(await told(b.id)).toMatchObject([{ title: `CBP is detaining goods of entry ${b.number}` }]);
});

it('stays unmatched when we never sent the entry', async () => {
  const m = await arrives(...notice('S7P99999999', '4'));
  await run();
  expect(await row(m.id)).toMatchObject({ dispatchedAt: expect.any(Date), matchedEntityType: null });
});
