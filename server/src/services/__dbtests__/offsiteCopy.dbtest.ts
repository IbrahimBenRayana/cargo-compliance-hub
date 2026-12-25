/** Nothing reaches CBP, leaves its queue or gets a number without a copy outside the server. */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

const storage = await vi.hoisted(async () => {
  const { startFakeStorage } = await import('../../__dbtests__/fakeStorage.js');
  const s = await startFakeStorage();
  Object.assign(process.env, {
    OFFSITE_COPY: 'on', OFFSITE_COPY_URL: s.config.url, OFFSITE_COPY_TOKEN: s.config.token,
    OFFSITE_COPY_PREFIX: 'test', OFFSITE_COPY_PUBLIC_KEY: s.config.publicKey,
  });
  return s;
});
const { sendMail } = vi.hoisted(() => ({ sendMail: vi.fn(async (_mail: { subject: string; text: string }) => true) }));
vi.mock('../email.js', async (original) => ({ ...(await original<object>()), sendMail }));

import { prisma } from '../../config/database.js';
import { makeEntry, makeIsf, makeOrg } from '../../__dbtests__/fixtures.js';
import { MockTransport } from '../../abi-engine/transport/mockTransport.js';
import { drawEntryNumber, EntryNumberDrawError } from '../entryNumberBlocks.js';
import { pullInbound } from '../cbp/inbound.js';
import { transmitEntryNative } from '../cbp/nativeEntry.js';
import { transmitIsfNative } from '../cbp/nativeIsf.js';
import { cbpTransport } from '../cbp/transport.js';
import { copyNumbers, OffsiteCopyError, reportFailure } from '../offsiteCopy.js';

const NOT_COPIED = new OffsiteCopyError('').forCustomer('Nothing was sent to CBP');

const lastCopy = async () => (await storage.copies()).at(-1);
const down = () => { storage.faults.push('down', 'down'); };

afterEach(() => { vi.restoreAllMocks(); storage.faults.length = 0; });
afterAll(async () => { await storage.stop(); await prisma.$disconnect(); });

describe('sending', () => {
  it('saves the exact message, and what it is about, before it leaves', async () => {
    const { org, user, filerCode } = await makeOrg();
    const entry = await makeEntry(org.id, user.id, filerCode);
    let savedBefore: unknown;
    vi.spyOn(cbpTransport, 'send').mockImplementation(async () => { savedBefore = await lastCopy(); return { messageId: 'm1' }; });
    await transmitEntryNative({ docId: entry.id, orgId: org.id, userId: user.id, action: 'ADD', acknowledgeWarnings: true });
    const row = await prisma.cbpTransmission.findFirstOrThrow({ where: { entityId: entry.id } });
    expect(savedBefore).toMatchObject({
      kind: 'sent', id: row.id, orgId: org.id, entityType: row.entityType, entityId: entry.id, action: row.action, environment: row.environment,
      application: row.application, entryNumber: row.entryNumber, userDataTag: row.userDataTag, wireText: row.wireText,
      priorState: { status: 'DRAFT' }, record: [{ table: 'abi_documents', row: { id: entry.id, last_transmission_id: row.id } }],
    });
  });

  it('sends nothing without its copy: the entry is a draft again and can be sent later', async () => {
    const { org, user, filerCode } = await makeOrg();
    const entry = await makeEntry(org.id, user.id, filerCode);
    const send = vi.spyOn(cbpTransport, 'send');
    const args = { docId: entry.id, orgId: org.id, userId: user.id, action: 'ADD' as const, acknowledgeWarnings: true };
    down();
    expect(await transmitEntryNative(args)).toMatchObject({ httpStatus: 502, body: { error: NOT_COPIED } });
    expect(send).not.toHaveBeenCalled();
    expect(await prisma.abiDocument.findUniqueOrThrow({ where: { id: entry.id } })).toMatchObject({ status: 'DRAFT', pendingAction: null, lastTransmissionId: null });
    expect(await prisma.cbpTransmission.findFirstOrThrow({ where: { entityId: entry.id } })).toMatchObject({ status: 'FAILED', sendStartedAt: null });
    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({ subject: expect.stringContaining('Filing is stopped') }));

    expect(await transmitEntryNative(args)).toMatchObject({ httpStatus: 202 });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('says the same for an ISF', async () => {
    const { org, user } = await makeOrg();
    const isf = await makeIsf(org.id, user.id);
    const send = vi.spyOn(cbpTransport, 'send');
    down();
    expect(await transmitIsfNative({ filingId: isf.id, orgId: org.id, userId: user.id, action: 'ADD' })).toMatchObject({ httpStatus: 502, body: { error: NOT_COPIED } });
    expect(send).not.toHaveBeenCalled();
    expect(await prisma.filing.findUniqueOrThrow({ where: { id: isf.id } })).toMatchObject({ status: 'draft', lastTransmissionId: null });
  });
});

describe('receiving', () => {
  const answers = () => {
    const transport = new MockTransport();
    transport.prime(['A3001S7P ONE']);
    transport.prime(['A3001S7P TWO']);
    return transport;
  };

  it('saves each message, as it came, before taking it off the queue', async () => {
    const transport = answers();
    let saved: unknown[] = [];
    const ack = vi.spyOn(transport, 'ack').mockImplementation(async (ids) => { saved = (await storage.copies()).slice(-2); return { acked: ids, missing: [] }; });
    await pullInbound({ transport, environment: 'MOCK' });
    expect(saved).toMatchObject([{ kind: 'received', environment: 'MOCK', rawText: 'A3001S7P ONE' }, { rawText: 'A3001S7P TWO' }]);
    expect(ack).toHaveBeenCalledWith(saved.map((m) => (m as { mqMessageId: string }).mqMessageId));
  });

  it('takes those it could save off the queue when a later one cannot be', async () => {
    const transport = answers();
    storage.faults.push('ok', 'down', 'down');
    expect(await pullInbound({ transport, environment: 'MOCK' })).toMatchObject({ stored: 2, acked: 1 });
    expect((await transport.browse()).messages).toMatchObject([{ lines: ['A3001S7P TWO'] }]);
  });

  it('does not let one it cannot save hold back the others', async () => {
    const transport = answers();
    down();
    expect(await pullInbound({ transport, environment: 'MOCK' })).toMatchObject({ stored: 2, acked: 1 });
    expect((await transport.browse()).messages).toMatchObject([{ lines: ['A3001S7P ONE'] }]);
  });

  it('does not save a message again when only taking it off the queue failed', async () => {
    const transport = answers();
    vi.spyOn(transport, 'ack').mockRejectedValueOnce(new Error('MQ went away'));
    const before = storage.files.size;
    await expect(pullInbound({ transport, environment: 'MOCK' })).rejects.toThrow('MQ went away');
    expect(await pullInbound({ transport, environment: 'MOCK' })).toMatchObject({ acked: 2 });
    expect(storage.files.size).toBe(before + 2);
  });

  it('leaves messages on the queue without a copy, but already has them to show', async () => {
    const transport = answers();
    down();
    down();
    expect(await pullInbound({ transport, environment: 'MOCK' })).toMatchObject({ stored: 2, acked: 0 });
    expect((await transport.browse()).messages).toHaveLength(2);
    expect(await pullInbound({ transport, environment: 'MOCK' })).toMatchObject({ stored: 0, duplicates: 2, acked: 2 });
    expect((await transport.browse()).messages).toHaveLength(0);
  });

  it('makes no copy when nothing was waiting', async () => {
    const before = storage.files.size;
    await pullInbound({ transport: new MockTransport(), environment: 'MOCK' });
    expect(storage.files.size).toBe(before);
  });
});

describe('assigning an entry number', () => {
  const withBlock = async () => {
    const { org, filerCode } = await makeOrg();
    await prisma.entryNumberBlock.create({ data: { orgId: org.id, filerCode, rangeStart: 100, rangeEnd: 199, nextSequence: 100 } });
    return org.id;
  };

  it('saves the number before anyone gets it', async () => {
    const orgId = await withBlock();
    const drawn = await drawEntryNumber(orgId);
    expect(await lastCopy()).toMatchObject({ kind: 'entry-number', orgId, entryNumber: drawn.entryNumber, blockId: drawn.blockId });
  });

  it('gives out no number without its copy, and never gives that one out later', async () => {
    const orgId = await withBlock();
    down();
    await expect(drawEntryNumber(orgId)).rejects.toMatchObject({ constructor: EntryNumberDrawError, code: 'not_copied' });
    expect((await drawEntryNumber(orgId)).sequence).toBe('0000101');
  });
});

describe('after an older backup is restored', () => {
  it('sends nothing, however often it is tried', async () => {
    const { org, user } = await makeOrg();
    const isf = await makeIsf(org.id, user.id);
    const send = vi.spyOn(cbpTransport, 'send');
    sendMail.mockClear();
    const { nextNumber } = await prisma.offsiteCopyState.findUniqueOrThrow({ where: { id: 1 } });
    await prisma.offsiteCopyState.update({ where: { id: 1 }, data: { nextNumber: nextNumber - 3, maybeStored: false } });
    for (let i = 0; i < 3; i++) {
      expect(await transmitIsfNative({ filingId: isf.id, orgId: org.id, userId: user.id, action: 'ADD' })).toMatchObject({ httpStatus: 502, body: { error: expect.stringContaining('trying again will not help') } });
    }
    expect(send).not.toHaveBeenCalled();
    expect(await copyNumbers.start()).toMatchObject({ restored: true });
    // Staff heard of another failure within the hour, whose advice would be wrong here.
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMail.mock.calls[0][0].text).toContain('Do NOT switch the copies off');
    reportFailure(new OffsiteCopyError('again', true));
    expect(sendMail).toHaveBeenCalledTimes(1);
  });
});
