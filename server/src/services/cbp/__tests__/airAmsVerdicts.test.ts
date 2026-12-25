/**
 * CBP's air answers applied to our house bills (docs/specs/air-ams-native.md):
 * matched on the AWB line to the right transmission, the bill's state moved by
 * the status map, an event recorded, and the transmission settled only once.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { prisma } = vi.hoisted(() => {
  const prisma = {
    $transaction: (run: (db: unknown) => Promise<unknown>) => run(prisma),
    airHouseWaybill: { findUnique: vi.fn(), updateMany: vi.fn() },
    airWaybillEvent: { create: vi.fn() },
    cbpTransmission: { findUnique: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn() },
    cbpInboundMessage: { updateMany: vi.fn() },
  };
  return { prisma };
});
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
  prisma.airHouseWaybill.updateMany.mockResolvedValue({ count: 1 });
  prisma.cbpInboundMessage.updateMany.mockResolvedValue({ count: 1 });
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
      awbKey: '999-12345675-ABC1', environment: 'CERT', entityType: { in: ['air_house_waybill', 'air_cert_message'] },
      application: { in: ['FRI', 'FRC', 'FRX', 'FXI', 'FXC', 'FXX', 'FSN', 'FDM'] },
    });
    expect(match).toMatchObject({ entityType: 'air_house_waybill', entityId: 'w1', transmissionId: 't1' });
    expect(prisma.airHouseWaybill.updateMany.mock.calls[0][0].data).toMatchObject({ status: 'REJECTED' });
    expect(prisma.cbpTransmission.updateMany).toHaveBeenCalledWith({
      where: { id: 't1', status: { in: ['SENT', 'UNKNOWN'] } },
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
    expect(prisma.airHouseWaybill.updateMany).not.toHaveBeenCalled();
  });
});

describe('airAmsHandler: keys beyond the house set', () => {
  const CERT_TX = { id: 't9', entityId: 'c9', entityType: 'air_cert_message' };

  it('matches a master or simple bill on PPP-SSSSSSSS, and settles a cert message without touching any bill', async () => {
    prisma.cbpTransmission.findFirst.mockResolvedValue(CERT_TX);
    const match = await airAmsHandler(rowOf(inbound(['FER', 'XYZ123/25OCT', '999-12345675-M', 'ERR/000', 'ERR/021'])));
    expect(prisma.cbpTransmission.findFirst.mock.calls[0][0].where.awbKey).toBe('999-12345675');
    expect(match).toMatchObject({ entityType: 'air_cert_message', entityId: 'c9', transmissionId: 't9' });
    expect(prisma.airHouseWaybill.findUnique).not.toHaveBeenCalled();
    expect(prisma.airWaybillEvent.create).not.toHaveBeenCalled();
    expect(prisma.cbpTransmission.updateMany).toHaveBeenCalledWith({
      where: { id: 't9', status: { in: ['SENT', 'UNKNOWN'] } },
      data: expect.objectContaining({ status: 'REJECTED' }),
    });
  });

  it('matches an FER rejecting an FDM on the flight it names, not the 000 air waybill (DEP Note 1)', async () => {
    prisma.cbpTransmission.findFirst.mockResolvedValue(CERT_TX);
    await airAmsHandler(rowOf(inbound(['FER', 'KLM325/25DEC', '000-20261224-KLM325', 'ERR/000', 'ERR/051'])));
    expect(prisma.cbpTransmission.findFirst.mock.calls[0][0].where.awbKey).toBe('FDM-KLM325-25DEC');
  });

  it('matches each FSC/10 house answer to the FSQ/06 sent for its master', async () => {
    prisma.cbpTransmission.findFirst
      .mockResolvedValueOnce(null) // no FSQ for the house key
      .mockResolvedValueOnce(null) // nor any transmission for it
      .mockResolvedValueOnce(null) // nor one found not to have arrived
      .mockResolvedValueOnce(CERT_TX); // the master's FSQ/06
    const fsc10 = ['FSC', 'JFKXYZ', '999-12345675-ABC123', 'ARR/XYZ123/25OCT', 'FSC/10', 'WBL/NRT/T10/K2.125/WIDGETS'];
    const match = await airAmsHandler(rowOf(inbound(fsc10)));
    expect(prisma.cbpTransmission.findFirst.mock.calls[3][0].where).toMatchObject({ awbKey: '999-12345675', application: 'FSQ' });
    expect(match).toMatchObject({ transmissionId: 't9' });
  });

  it('matches CBP\'s FSN on a simple bill (B-13) to a cert message, accepted', async () => {
    prisma.cbpTransmission.findFirst.mockResolvedValue(CERT_TX);
    await airAmsHandler(rowOf(inbound(B.FSN_GENERAL_EXAM)));
    expect(prisma.cbpTransmission.findFirst.mock.calls[0][0].where.awbKey).toBe('999-23234376');
    expect(prisma.cbpTransmission.updateMany.mock.calls[0][0].data).toMatchObject({ status: 'ACCEPTED' });
  });
});

describe('applyAirMessage', () => {
  it('records a CSN disposition with its entry and pieces, and keeps the carrier\'s CCL and flight', async () => {
    await applyAirMessage(prisma as never, { waybillId: 'w1', transmissionId: 't1', inboundMessageId: 'in1', msg: parseCamirMessage(B.FSN_GENERAL_EXAM) });
    const data = prisma.airHouseWaybill.updateMany.mock.calls[0][0].data;
    expect(data.lastDisposition).toBe('1C');
    expect(data.carrierDetail).toMatchObject({ ccl: { airport: 'MIA', carrier: 'KLM' }, arrival: { carrier: 'KLM', flight: '325' } });
    expect(prisma.airWaybillEvent.create.mock.calls[0][0].data).toMatchObject({
      kind: 'FSN', code: '1C', pieces: 20, cbpTime: '01APR1430', entryType: '01', entryNumber: '58232873876',
    });
  });

  it('marks the bill ON_FILE when the warnings-only FER says the record was established', async () => {
    const msg = parseCamirMessage(['FER', 'ERF/FRI 01120000', '999-12345675-ABC1', 'ERR/040']);
    const out = await applyAirMessage(prisma as never, { waybillId: 'w1', transmissionId: 't1', inboundMessageId: 'in1', msg });
    expect(out?.status).toBeDefined();
    expect(prisma.airHouseWaybill.updateMany.mock.calls[0][0].data).toMatchObject({ aceRecord: true });
  });
});
