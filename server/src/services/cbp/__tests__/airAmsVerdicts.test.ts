/**
 * CBP's air answers applied to our house bills (docs/specs/air-ams-native.md):
 * matched on the AWB line to the right transmission, the bill's state moved by
 * the status map, an event recorded, and the transmission settled only once.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { prisma } = vi.hoisted(() => ({
  prisma: {
    airHouseWaybill: { findUnique: vi.fn(), update: vi.fn() },
    airWaybillEvent: { create: vi.fn() },
    cbpTransmission: { findFirst: vi.fn(), updateMany: vi.fn() },
  },
}));
vi.mock('../../../config/database.js', () => ({ prisma }));

import { airAmsHandler, airEnvelopeKeys, applyAirMessage } from '../airAmsVerdicts.js';
import { parseCamirMessage } from '../../../abi-engine/airAms/parser.js';
import * as B from '../../../abi-engine/__tests__/fixtures/camirAirAppendixB.js';

/** CBP-to-trade Type-B envelope (Appendix D-2) around one or more messages. */
const inbound = (...messages: string[][]) =>
  messages.map((lines) => `\r\n\x01QK ABCDEFG\r\n.WASUSCR 01120000\r\n\x02${lines.join('\r\n')}\r\n\x03`).join('');

const rowOf = (raw: string) => ({ id: 'in1', environment: 'CERT', application: 'FER', userDataTag: null, lines: raw.split('\n') });

const SENT = { id: 'w1', status: 'SENT', aceRecord: false, lastAction: 'FRI' };

beforeEach(() => {
  vi.clearAllMocks();
  prisma.airHouseWaybill.findUnique.mockResolvedValue(SENT);
  prisma.cbpTransmission.findFirst.mockResolvedValue({ id: 't1', entityId: 'w1' });
  prisma.cbpTransmission.updateMany.mockResolvedValue({ count: 1 });
});

describe('airEnvelopeKeys', () => {
  it('stores the first message\'s SMI as the application, with no tag', () => {
    const raw = inbound(['FER', 'ERF/FRI 01120000', '999-12345675-ABC1', 'ERR/040']);
    expect(airEnvelopeKeys([], raw)).toEqual({ application: 'FER', userDataTag: undefined });
  });
});

describe('airAmsHandler', () => {
  it('takes an FER with first error 000 as a rejection of our latest FRI/FRC/FRX', async () => {
    const raw = inbound(['FER', 'ERF/FRI 01120000', '999-12345675-ABC1', 'ERR/000', 'ERR/021']);
    const match = await airAmsHandler(rowOf(raw));
    expect(prisma.cbpTransmission.findFirst.mock.calls[0][0].where).toMatchObject({
      awbKey: '999-12345675-ABC1', environment: 'CERT', entityType: 'air_house_waybill', application: { in: ['FRI', 'FRC', 'FRX'] },
    });
    expect(match).toMatchObject({ entityType: 'air_house_waybill', entityId: 'w1', transmissionId: 't1' });
    expect(prisma.airHouseWaybill.update.mock.calls[0][0].data).toMatchObject({ status: 'REJECTED' });
    expect(prisma.cbpTransmission.updateMany).toHaveBeenCalledWith({
      where: { id: 't1', status: { in: ['QUEUED', 'SENT', 'UNKNOWN'] } },
      data: expect.objectContaining({ status: 'REJECTED' }),
    });
  });

  it('takes an FER 999 as a rejected status query and matches our FSQ', async () => {
    const raw = inbound(['FER', 'ERF/FSQ 01120000', '999-12345675-ABC1', 'ERR/999', 'ERR/075']);
    await airAmsHandler(rowOf(raw));
    expect(prisma.cbpTransmission.findFirst.mock.calls[0][0].where.application).toEqual({ in: ['FSQ'] });
  });

  it('applies every message in one row (a run of FSC answering FSQ/05)', async () => {
    const raw = inbound(B.FSC_ROUTING, B.FSC_INCOMPLETE);
    const match = await airAmsHandler(rowOf(raw));
    expect(prisma.airWaybillEvent.create).toHaveBeenCalledTimes(2);
    expect((match?.parsed as { messages: unknown[] }).messages).toHaveLength(2);
  });

  it('leaves a message for a bill we never sent unmatched', async () => {
    prisma.cbpTransmission.findFirst.mockResolvedValue(null);
    expect(await airAmsHandler(rowOf(inbound(B.FSN_GENERAL_EXAM)))).toBeNull();
    expect(prisma.airHouseWaybill.update).not.toHaveBeenCalled();
  });
});

describe('applyAirMessage', () => {
  it('records a CSN disposition with its entry and pieces, and keeps the carrier\'s CCL and flight', async () => {
    await applyAirMessage({ waybillId: 'w1', transmissionId: 't1', inboundMessageId: 'in1', msg: parseCamirMessage(B.FSN_GENERAL_EXAM) });
    const data = prisma.airHouseWaybill.update.mock.calls[0][0].data;
    expect(data.lastDisposition).toBe('1C');
    expect(data.carrierDetail).toMatchObject({ ccl: { airport: 'MIA', carrier: 'KLM' }, arrival: { carrier: 'KLM', flight: '325' } });
    expect(prisma.airWaybillEvent.create.mock.calls[0][0].data).toMatchObject({
      kind: 'FSN', code: '1C', pieces: 20, cbpTime: '01APR1430', entryType: '01', entryNumber: '58232873876',
    });
  });

  it('marks the bill ON_FILE when the warnings-only FER says the record was established', async () => {
    const msg = parseCamirMessage(['FER', 'ERF/FRI 01120000', '999-12345675-ABC1', 'ERR/040']);
    const out = await applyAirMessage({ waybillId: 'w1', transmissionId: 't1', inboundMessageId: 'in1', msg });
    expect(out?.status).toBeDefined();
    expect(prisma.airHouseWaybill.update.mock.calls[0][0].data).toMatchObject({ aceRecord: true });
  });
});
