/** No filing goes to CBP without a record of who sent it. */
import { randomUUID } from 'node:crypto';
import { describe, it, expect, afterEach, afterAll, vi } from 'vitest';
import { prisma } from '../../../config/database.js';
import { makeAirBill, makeEntry, makeInbond, makeIsf, makeOrg } from '../../../__dbtests__/fixtures.js';
import { sendAbiDocumentToCBP } from '../../abiWrite.js';
import { submitFilingToCBP } from '../../filingWrite.js';
import { transmitAirHouse } from '../nativeAirAms.js';
import { transmitEntryNative } from '../nativeEntry.js';
import { transmitInbondAdd } from '../nativeInbond.js';
import { transmitIsfNative } from '../nativeIsf.js';
import { recordAnswer } from '../../history/answers.js';
import { settleUnsent } from '../unsentRollback.js';
import { cbpAirTransport, cbpTransport } from '../transport.js';

afterEach(async () => {
  vi.restoreAllMocks();
  await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS test_refuse_audit ON audit_logs');
});
afterAll(() => prisma.$disconnect());

type Sent = { id: string; userId: string; send: () => Promise<{ httpStatus: number }>; now: () => Promise<unknown> };

async function isf(action: 'ADD' | 'REPLACE' | 'DELETE'): Promise<Sent> {
  const { org, user } = await makeOrg();
  const { id } = await makeIsf(org.id, user.id, action === 'ADD' ? {} : { status: 'accepted', cbpState: 'ON_FILE', cbpTransactionId: 'ABC-12345678901', isfFilerCode: 'S7P' });
  const edits = action === 'REPLACE' ? { vesselName: 'NEW VESSEL' } : undefined;
  return {
    id, userId: user.id,
    send: () => transmitIsfNative({ filingId: id, orgId: org.id, userId: user.id, action, edits }),
    now: () => prisma.filing.findUniqueOrThrow({ where: { id } }),
  };
}

const kinds: Array<[string, () => Promise<Sent>]> = [
  ['filing.native_add', () => isf('ADD')],
  ['filing.native_replace', () => isf('REPLACE')],
  ['filing.native_delete', () => isf('DELETE')],
  ['entry.native_add', async () => {
    const { org, user, filerCode } = await makeOrg();
    const { id } = await makeEntry(org.id, user.id, filerCode);
    return {
      id, userId: user.id,
      send: () => transmitEntryNative({ docId: id, orgId: org.id, userId: user.id, action: 'ADD', acknowledgeWarnings: true }),
      now: () => prisma.abiDocument.findUniqueOrThrow({ where: { id } }),
    };
  }],
  ['inbond.native_add', async () => {
    const { org, user } = await makeOrg();
    const { id } = await makeInbond(org.id, user.id);
    return {
      id, userId: user.id,
      send: () => transmitInbondAdd({ filingId: id, orgId: org.id, userId: user.id, isPlatformAdmin: true }),
      now: () => prisma.inbondFiling.findUniqueOrThrow({ where: { id } }),
    };
  }],
  ['air_ams.native_fri', async () => {
    const { org, user } = await makeOrg();
    const { id } = await makeAirBill(org.id, user.id);
    return {
      id, userId: user.id,
      send: () => transmitAirHouse({ waybillId: id, orgId: org.id, userId: user.id, isPlatformAdmin: true }, 'FRI'),
      now: () => prisma.airHouseWaybill.findUniqueOrThrow({ where: { id } }),
    };
  }],
];

describe.each(kinds)('%s', (action, make) => {
  it('records who sent it and which transmission it was', async () => {
    const record = await make();
    expect((await record.send()).httpStatus).toBe(202);
    const [tx] = await prisma.cbpTransmission.findMany({ where: { entityId: record.id } });
    expect(await prisma.auditLog.findMany({ where: { entityId: record.id } })).toMatchObject([
      { action, userId: record.userId, orgId: tx.orgId, entityType: tx.entityType, newValue: { transmissionId: tx.id } },
    ]);
  });

  it('does not send, or change anything, when that cannot be recorded', async () => {
    const record = await make();
    const before = await record.now();
    const sends = [vi.spyOn(cbpTransport, 'send'), vi.spyOn(cbpAirTransport, 'send')];
    await prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION test_refuse_audit() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'database went away'; END; $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe('CREATE TRIGGER test_refuse_audit BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION test_refuse_audit()');
    await expect(record.send()).rejects.toThrow();
    for (const send of sends) expect(send).not.toHaveBeenCalled();
    expect(await record.now()).toEqual(before);
    expect(await prisma.cbpTransmission.count({ where: { entityId: record.id } })).toBe(0);
  });
});

it('records which warnings the user chose to send despite', async () => {
  const { org, user, filerCode } = await makeOrg();
  const entry = await makeEntry(org.id, user.id, filerCode);
  const payload = entry.payload as { ior: object };
  await prisma.abiDocument.update({ where: { id: entry.id }, data: { payload: { ...payload, ior: { ...payload.ior, usImporterOfRecord: false } } as never } });
  const refused = await transmitEntryNative({ docId: entry.id, orgId: org.id, userId: user.id, action: 'ADD' });
  expect(refused.httpStatus, JSON.stringify(refused.body)).toBe(409);
  expect(await prisma.auditLog.count({ where: { entityId: entry.id } })).toBe(0);
  await transmitEntryNative({ docId: entry.id, orgId: org.id, userId: user.id, action: 'ADD', acknowledgeWarnings: true });
  const [log] = await prisma.auditLog.findMany({ where: { entityId: entry.id } });
  expect((log.newValue as { sentDespite: string[] }).sentDespite).toEqual((refused.body.warnings as Array<{ code: string }>).map((w) => w.code));
});

it('records the warnings an air waybill was sent with', async () => {
  const { org, user } = await makeOrg();
  const bill = await makeAirBill(org.id, user.id, { mawbSerial: '12345674' }); // wrong check digit
  const sent = await transmitAirHouse({ waybillId: bill.id, orgId: org.id, userId: user.id, isPlatformAdmin: true }, 'FRI');
  const warnings = (sent.body as { warnings: Array<{ field: string; cbpError?: string }> }).warnings;
  expect(warnings, JSON.stringify(sent.body)).not.toHaveLength(0);
  const [log] = await prisma.auditLog.findMany({ where: { entityId: bill.id } });
  expect((log.newValue as { sentDespite: unknown }).sentDespite).toEqual(JSON.parse(JSON.stringify(warnings.map(({ field, cbpError }) => ({ field, cbpError })))));
});

it('a change to an ISF says what stands at CBP and what it is to become', async () => {
  const { org, user } = await makeOrg();
  const made = await makeIsf(org.id, user.id, { vesselName: 'OLD VESSEL', status: 'accepted', cbpState: 'ON_FILE', cbpTransactionId: 'ABC-12345678901', isfFilerCode: 'S7P', estimatedArrival: new Date('2027-01-10') });
  const sent = await transmitIsfNative({ filingId: made.id, orgId: org.id, userId: user.id, action: 'REPLACE', edits: { vesselName: 'NEW VESSEL', estimatedArrival: '2027-01-10' } });
  expect(sent.httpStatus, JSON.stringify(sent.body)).toBe(202);
  const [log] = await prisma.auditLog.findMany({ where: { entityId: made.id } });
  expect((log.newValue as { changes: unknown }).changes).toEqual([{ field: 'vesselName', from: 'OLD VESSEL', to: 'NEW VESSEL' }]);
});

it('a send that never left is in the history as that', async () => {
  const record = await isf('ADD');
  await record.send();
  const { id } = await prisma.cbpTransmission.findFirstOrThrow({ where: { entityId: record.id } });
  await prisma.cbpTransmission.update({ where: { id }, data: { status: 'QUEUED' } });
  expect(await settleUnsent(id, 'the bridge refused it', 'sender')).toBe(true);
  expect(await settleUnsent(id, 'again', 'sender')).toBe(false);
  expect((await prisma.auditLog.findMany({ where: { entityId: record.id }, orderBy: { seq: 'asc' } })).map((r) => [r.action, r.via])).toEqual([['filing.native_add', 'APP'], ['cbp.not_sent', 'SYSTEM']]);
});

it('an answer to a send we had given up is found on the filing', async () => {
  const record = await isf('ADD');
  await record.send();
  const { id } = await prisma.cbpTransmission.findFirstOrThrow({ where: { entityId: record.id } });
  await prisma.$transaction((tx) => recordAnswer(tx, { messageId: randomUUID(), application: 'SN', entityType: 'cbp_transmission', entityId: id, transmissionId: id, verdict: 'ACCEPTED' }));
  expect((await prisma.auditLog.findFirstOrThrow({ where: { entityId: record.id, action: 'cbp.answered' } })).newValue).toMatchObject({ verdict: 'ACCEPTED', answerTo: { application: 'SF', action: 'A' } });
});

describe('submitted through the public API', () => {
  const apiKeyId = randomUUID();
  const payingOrg = async () => {
    const made = await makeOrg();
    await prisma.plan.upsert({ where: { id: 'test-api' }, update: {}, create: { id: 'test-api', name: 'Test', perFilingCents: 100, capabilities: ['ISF_FILING', 'ABI_ENTRY'], features: [] } });
    await prisma.subscription.create({ data: { orgId: made.org.id, planId: 'test-api', status: 'active', billingMode: 'invoiced', isfCents: 100, entryLinkedCents: 100, entryOnlyCents: 100 } });
    return made;
  };
  const sendAudit = (entityId: string, action: string) => prisma.auditLog.findFirstOrThrow({ where: { entityId, action } });

  it('an ISF names the API key, and says it was late', async () => {
    const { org, user } = await payingOrg();
    const isf = await makeIsf(org.id, user.id, { filingDeadline: new Date(Date.now() - 86_400_000) });
    const out = await submitFilingToCBP({ filingId: isf.id, orgId: org.id, userId: user.id, apiKeyId });
    expect(out.httpStatus, JSON.stringify(out.body)).toBe(200);
    expect((await sendAudit(isf.id, 'filing.native_add')).newValue).toMatchObject({ apiKeyId, sentDespite: ['DEADLINE_PASSED'] });
  });

  it('an entry names the API key', async () => {
    const { org, user, filerCode } = await payingOrg();
    const entry = await makeEntry(org.id, user.id, filerCode);
    const out = await sendAbiDocumentToCBP({ docId: entry.id, orgId: org.id, userId: user.id, acknowledgeWarnings: true, apiKeyId });
    expect(out.httpStatus, JSON.stringify(out.body)).toBe(200);
    expect((await sendAudit(entry.id, 'entry.native_add')).newValue).toMatchObject({ apiKeyId });
  });
});
