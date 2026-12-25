/**
 * What a filing says after its send is interrupted. `it.fails` marks a gap
 * that exists today and is closed by the next change.
 */
import { describe, it, expect, afterEach, afterAll, vi } from 'vitest';
import { prisma } from '../../../config/database.js';
import { makeEntry, makeIsf, makeOrg } from '../../../__dbtests__/fixtures.js';
import { transmitIsfNative } from '../nativeIsf.js';
import { transmitEntryNative } from '../nativeEntry.js';
import { cbpTransport } from '../transport.js';

afterEach(async () => {
  vi.restoreAllMocks();
  await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS test_refuse_insert ON cbp_transmissions');
});
afterAll(() => prisma.$disconnect());

/** The database stops accepting transmission rows, as if it went away at that moment. */
async function transmissionRowCannotBeWritten() {
  await prisma.$executeRawUnsafe(
    `CREATE OR REPLACE FUNCTION test_refuse_insert() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'database went away'; END; $$ LANGUAGE plpgsql`,
  );
  await prisma.$executeRawUnsafe('CREATE TRIGGER test_refuse_insert BEFORE INSERT ON cbp_transmissions FOR EACH ROW EXECUTE FUNCTION test_refuse_insert()');
}

describe('a normal send', () => {
  it('records the ISF as sent, with its transmission', async () => {
    const { org, user } = await makeOrg();
    const isf = await makeIsf(org.id, user.id);
    const out = await transmitIsfNative({ filingId: isf.id, orgId: org.id, userId: user.id, action: 'ADD' });
    expect(out).toMatchObject({ httpStatus: 202, body: { outcome: 'SENT' } });
    const after = await prisma.filing.findUniqueOrThrow({ where: { id: isf.id } });
    expect(after).toMatchObject({ status: 'submitted', pendingAction: 'ADD' });
    expect(await prisma.cbpTransmission.findUnique({ where: { id: after.lastTransmissionId! } })).toMatchObject({ status: 'SENT', entityId: isf.id });
  });

  it('records the entry as sent, with its transmission', async () => {
    const { org, user, filerCode } = await makeOrg();
    const entry = await makeEntry(org.id, user.id, filerCode);
    const out = await transmitEntryNative({ docId: entry.id, orgId: org.id, userId: user.id, action: 'ADD', acknowledgeWarnings: true });
    expect(out).toMatchObject({ httpStatus: 202, body: { outcome: 'SENT' } });
    const after = await prisma.abiDocument.findUniqueOrThrow({ where: { id: entry.id } });
    expect(after).toMatchObject({ status: 'SENT', pendingAction: 'ADD' });
    expect(await prisma.cbpTransmission.findUnique({ where: { id: after.lastTransmissionId! } })).toMatchObject({ status: 'SENT', entityId: entry.id });
  });
});

describe('the transmission row cannot be written', () => {
  it.fails('leaves the ISF a draft, not "submitted" with nothing sent', async () => {
    const { org, user } = await makeOrg();
    const isf = await makeIsf(org.id, user.id);
    const send = vi.spyOn(cbpTransport, 'send');
    await transmissionRowCannotBeWritten();
    await expect(transmitIsfNative({ filingId: isf.id, orgId: org.id, userId: user.id, action: 'ADD' })).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
    expect(await prisma.filing.findUniqueOrThrow({ where: { id: isf.id } })).toMatchObject({ status: 'draft', pendingAction: null, lastTransmissionId: null });
  });

  it.fails('leaves the entry a draft, not "sent" with nothing sent', async () => {
    const { org, user, filerCode } = await makeOrg();
    const entry = await makeEntry(org.id, user.id, filerCode);
    const send = vi.spyOn(cbpTransport, 'send');
    await transmissionRowCannotBeWritten();
    await expect(transmitEntryNative({ docId: entry.id, orgId: org.id, userId: user.id, action: 'ADD', acknowledgeWarnings: true })).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
    expect(await prisma.abiDocument.findUniqueOrThrow({ where: { id: entry.id } })).toMatchObject({ status: 'DRAFT', pendingAction: null, lastTransmissionId: null });
  });
});
