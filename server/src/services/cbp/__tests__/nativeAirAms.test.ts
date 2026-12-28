/**
 * Native Air AMS send (docs/specs/air-ams-native.md): switches first, then
 * lifecycle, filer and originator, build (422 with CBP codes), an atomic
 * claim and an exactly-once transmit on the air queue with rollback on FAILED.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { prisma, transmit, filer, cfg, envMock, airTransport } = vi.hoisted(() => ({
  prisma: {
    airHouseWaybill: { findFirst: vi.fn(), updateMany: vi.fn() },
    airWaybillEvent: { create: vi.fn() },
  },
  transmit: { transmitNative: vi.fn(), afterSend: async (_id: string, record: () => Promise<unknown>) => { await record(); } },
  filer: { loadOrgCbpConfig: vi.fn(), resolveAirAmsFiler: vi.fn() },
  cfg: { transport: 'mqipt', environment: 'CERT' },
  envMock: { AIR_AMS_NATIVE: 'staff', AIR_AMS_PROD_ENABLED: false, NODE_ENV: 'test' },
  airTransport: { send: vi.fn() },
}));
vi.mock('../../../config/database.js', () => ({ prisma }));
vi.mock('../../../config/env.js', () => ({ env: envMock }));
vi.mock('../nativeTransmit.js', () => transmit);
vi.mock('../filerIdentity.js', () => filer);
vi.mock('../transport.js', () => ({ cbpAirTransport: airTransport, cbpTrafficConfig: cfg }));

import { transmitAirHouse, houseInputOf, airAmsVisible } from '../nativeAirAms.js';

const PAYLOAD = {
  originAirport: 'NRT',
  pieces: 10,
  weightCode: 'K',
  weight: '2.125',
  description: 'WIDGETS',
  shipper: { name: 'Speedy Manufacturing Ltd.', street: '12 Virginia Court', city: 'Taipei', country: 'TW' },
  consignee: { name: 'Total Line Intl', street: '2779 High Street', city: 'Los Angeles', country: 'US', postal: '90045', phone: '2135551212' },
};
const DRAFT = {
  id: 'w1', orgId: 'o1', mawbPrefix: '999', mawbSerial: '12345675', hawbNumber: 'ABC123456789',
  status: 'DRAFT', aceRecord: false, lastAction: null, payload: PAYLOAD, carrierDetail: null,
};
const STAFF = { waybillId: 'w1', orgId: 'o1', userId: 'u1', isPlatformAdmin: true };

/** The sender takes the bill inside its own transaction; this stands in for it. */
const sendReturns = (result: Record<string, unknown>) =>
  transmit.transmitNative.mockImplementation(async (input: any) =>
    !input.claim || (await input.claim.take(prisma, 't1')) ? { id: 't1', userDataTag: 'X', ...result } : { id: 't1', userDataTag: 'X', status: 'NOT_CLAIMED' });

beforeEach(() => {
  vi.clearAllMocks();
  cfg.transport = 'mqipt';
  cfg.environment = 'CERT';
  envMock.AIR_AMS_NATIVE = 'staff';
  envMock.AIR_AMS_PROD_ENABLED = false;
  envMock.NODE_ENV = 'test';
  prisma.airHouseWaybill.findFirst.mockResolvedValue(DRAFT);
  prisma.airHouseWaybill.updateMany.mockResolvedValue({ count: 1 });
  filer.loadOrgCbpConfig.mockResolvedValue({ filerCode: 'ABC', serviceCenterApprovedAt: new Date(), airAmsOriginator: 'ABCDEFG' });
  filer.resolveAirAmsFiler.mockReturnValue({ ok: true, filerCode: 'ABC' });
  sendReturns({ status: 'SENT' });
});

describe('switches', () => {
  it('hides air filing from everyone when the rollout is off', async () => {
    envMock.AIR_AMS_NATIVE = 'off';
    expect(airAmsVisible(true)).toBe(false);
    expect((await transmitAirHouse(STAFF, 'FRI')).body).toMatchObject({ code: 'AIR_AMS_NATIVE_OFF' });
  });

  it('refuses a non-staff user while the rollout is staff only', async () => {
    expect(airAmsVisible(false)).toBe(false);
    expect((await transmitAirHouse({ ...STAFF, isPlatformAdmin: false }, 'FRI')).httpStatus).toBe(403);
  });

  it('refuses CBP production until Air AMS is certified on our profile', async () => {
    cfg.environment = 'PROD';
    expect(await transmitAirHouse(STAFF, 'FRI')).toMatchObject({ httpStatus: 503, body: { code: 'AIR_AMS_NOT_CERTIFIED' } });
    expect(transmit.transmitNative).not.toHaveBeenCalled();
  });

  it('never pretends to send from a production server with no CBP connection', async () => {
    cfg.transport = 'mock';
    envMock.NODE_ENV = 'production';
    expect((await transmitAirHouse(STAFF, 'FRI')).body).toMatchObject({ code: 'CBP_NOT_CONNECTED' });
  });
});

describe('preconditions', () => {
  it('scopes the bill to the caller\'s organization', async () => {
    prisma.airHouseWaybill.findFirst.mockResolvedValue(null);
    expect((await transmitAirHouse(STAFF, 'FRI')).httpStatus).toBe(404);
    expect(prisma.airHouseWaybill.findFirst).toHaveBeenCalledWith({ where: { id: 'w1', orgId: 'o1' } });
  });

  it('refuses an action the bill\'s state does not allow (FRI once ACE holds a record)', async () => {
    prisma.airHouseWaybill.findFirst.mockResolvedValue({ ...DRAFT, status: 'ON_FILE', aceRecord: true, lastAction: 'FRI' });
    const out = await transmitAirHouse(STAFF, 'FRI');
    expect(out).toMatchObject({ httpStatus: 409, body: { code: 'AIR_AMS_ACTION_NOT_ALLOWED' } });
    expect(out.body.allowed).toContain('FRC');
  });

  it('refuses until the client\'s filer code and service center approval are in place', async () => {
    filer.resolveAirAmsFiler.mockReturnValue({ ok: false, code: 'SERVICE_CENTER_NOT_APPROVED', message: 'not yet' });
    expect((await transmitAirHouse(STAFF, 'FRI')).body).toMatchObject({ code: 'SERVICE_CENTER_NOT_APPROVED' });
  });

  it('refuses without the org\'s originator before anything is claimed, built or sent to the bridge', async () => {
    filer.loadOrgCbpConfig.mockResolvedValue({ filerCode: 'ABC', serviceCenterApprovedAt: new Date(), airAmsOriginator: null });
    for (const [action, bill] of [['FRI', DRAFT], ['FSQ', { ...DRAFT, status: 'SENT', lastAction: 'FRI' }]] as const) {
      prisma.airHouseWaybill.findFirst.mockResolvedValue(bill);
      const out = await transmitAirHouse(STAFF, action);
      expect(out.httpStatus).toBe(409);
      expect(out.body).toMatchObject({ code: 'AIR_AMS_NOT_CONFIGURED', error: expect.stringMatching(/originator/i) });
    }
    expect(prisma.airHouseWaybill.updateMany).not.toHaveBeenCalled();
    expect(transmit.transmitNative).not.toHaveBeenCalled();
    expect(airTransport.send).not.toHaveBeenCalled();
    expect(prisma.airWaybillEvent.create).not.toHaveBeenCalled();
  });

  it('puts the org\'s own originator on the Type-B envelope', async () => {
    filer.loadOrgCbpConfig.mockResolvedValue({ filerCode: 'ABC', serviceCenterApprovedAt: new Date(), airAmsOriginator: 'ZYX9876' });
    await transmitAirHouse(STAFF, 'FRI');
    expect(transmit.transmitNative.mock.calls[0][0].buildWire('X')[2]).toBe('.ZYX9876 ');
  });

  it('answers 422 with the field and CBP error code when the house data is incomplete', async () => {
    prisma.airHouseWaybill.findFirst.mockResolvedValue({ ...DRAFT, payload: { ...PAYLOAD, shipper: undefined } });
    const out = await transmitAirHouse(STAFF, 'FRI');
    expect(out.httpStatus).toBe(422);
    expect(out.body.issues).toEqual(expect.arrayContaining([expect.objectContaining({ field: expect.stringContaining('shipper') })]));
    expect(prisma.airHouseWaybill.updateMany).not.toHaveBeenCalled();
  });
});

describe('send', () => {
  it('claims the bill, then sends a Type-B FRI on the air queue under the client\'s filer code', async () => {
    const out = await transmitAirHouse(STAFF, 'FRI');
    expect(out).toMatchObject({ httpStatus: 202, body: { transmissionId: 't1', transmissionStatus: 'SENT', action: 'FRI' } });
    expect(prisma.airHouseWaybill.updateMany.mock.calls[0][0]).toMatchObject({
      where: { id: 'w1', status: 'DRAFT' }, data: { status: 'SENDING', lastAction: 'FRI', lastTransmissionId: 't1' },
    });
    const call = transmit.transmitNative.mock.calls[0][0];
    expect(call).toMatchObject({
      transport: airTransport, application: 'FRI', entityType: 'air_house_waybill', entityId: 'w1',
      filerCode: 'ABC', awbKey: '999-12345675-ABC123456789', environment: 'CERT',
    });
    const wire: string[] = call.buildWire('MCLIGNORED');
    expect(wire[1]).toBe('\x01WASUSCR');
    expect(wire[2]).toBe('.ABCDEFG ');
    expect(wire[3]).toBe('\x02FRI');
    expect(wire[wire.length - 1]).toBe('\x03');
    expect(wire).toContain('999-12345675-ABC123456789');
    const settle = prisma.airHouseWaybill.updateMany.mock.calls[1][0];
    expect(settle).toEqual({ where: { id: 'w1', status: 'SENDING', lastTransmissionId: 't1' }, data: { status: 'SENT' } });
    expect(prisma.airWaybillEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({ waybillId: 'w1', kind: 'FRI', transmissionId: 't1' }) });
  });

  it('addresses CBP production as WASUCCR once production is enabled', async () => {
    cfg.environment = 'PROD';
    envMock.AIR_AMS_PROD_ENABLED = true;
    await transmitAirHouse(STAFF, 'FRI');
    const call = transmit.transmitNative.mock.calls[0][0];
    expect(call.environment).toBe('PROD');
    expect(call.buildWire('X')[1]).toBe('\x01WASUCCR');
  });

  it('does not send twice when a second click finds the bill already claimed', async () => {
    prisma.airHouseWaybill.updateMany.mockResolvedValueOnce({ count: 0 });
    expect((await transmitAirHouse(STAFF, 'FRI')).body).toMatchObject({ code: 'AIR_AMS_CONFLICT' });
    expect(prisma.airWaybillEvent.create).not.toHaveBeenCalled();
  });

  it('hands over what to put back when the message provably never left', async () => {
    sendReturns({ status: 'FAILED', lastError: 'mq-bridge unreachable' });
    const out = await transmitAirHouse(STAFF, 'FRI');
    expect(out.httpStatus).toBe(502);
    expect(transmit.transmitNative.mock.calls[0][0].claim.prior).toMatchObject({ kind: 'air_house_waybill', status: 'DRAFT' });
    expect(prisma.airHouseWaybill.updateMany).toHaveBeenCalledTimes(1); // the claim; putting it back is the sender's
  });

  it('answers cleanly while CBP has not assigned the air queues', async () => {
    sendReturns({
      status: 'FAILED',
      lastError: 'CBP transport is not healthy: mq-bridge refused before sending: air queues are not configured on this bridge',
    });
    const out = await transmitAirHouse(STAFF, 'FRI');
    expect(out).toMatchObject({ httpStatus: 503, body: { code: 'AIR_AMS_QUEUES_NOT_CONFIGURED' } });
    expect(transmit.transmitNative.mock.calls[0][0].claim.prior).toMatchObject({ kind: 'air_house_waybill', status: 'DRAFT' });
    expect(prisma.airHouseWaybill.updateMany).toHaveBeenCalledTimes(1); // the claim; putting it back is the sender's
  });

  it('keeps an UNKNOWN send waiting on CBP rather than rolling it back', async () => {
    sendReturns({ status: 'UNKNOWN', lastError: 'timeout' });
    const out = await transmitAirHouse(STAFF, 'FRI');
    expect(out).toMatchObject({ httpStatus: 202, body: { transmissionStatus: 'UNKNOWN' } });
    expect(prisma.airHouseWaybill.updateMany.mock.calls[1][0].data).toMatchObject({ status: 'SENT' });
  });

  it('sends an FRC with its amendment code once ACE holds the record', async () => {
    prisma.airHouseWaybill.findFirst.mockResolvedValue({ ...DRAFT, status: 'ON_FILE', aceRecord: true, lastAction: 'FRI' });
    await transmitAirHouse(STAFF, 'FRC', { amendment: { code: '03' } });
    const call = transmit.transmitNative.mock.calls[0][0];
    expect(call.application).toBe('FRC');
    expect(call.buildWire('X')).toContain('RFA/03');
  });

  it('sends an FSQ without claiming or changing the bill', async () => {
    prisma.airHouseWaybill.findFirst.mockResolvedValue({ ...DRAFT, status: 'SENT', lastAction: 'FRI' });
    const out = await transmitAirHouse(STAFF, 'FSQ', { fsqCode: '05' });
    expect(out.httpStatus).toBe(202);
    expect(prisma.airHouseWaybill.updateMany).not.toHaveBeenCalled();
    expect(transmit.transmitNative.mock.calls[0][0].buildWire('X')).toContain('FSQ/05');
  });
});

describe('houseInputOf', () => {
  it('carries the CCL, flight and permit to proceed the carrier reported (FSC/10) into later messages', () => {
    const input = houseInputOf({
      ...DRAFT,
      carrierDetail: {
        ccl: { airport: 'JFK', carrier: 'BA' },
        arrival: { carrier: 'BA', flight: '0117', date: '24OCT' },
        permitToProceed: { airport: 'ORD', date: '24OCT' },
      },
    });
    expect(input).toMatchObject({
      mawb: { prefix: '999', serial: '12345675' }, hawb: 'ABC123456789',
      ccl: { airport: 'JFK', carrier: 'BA' }, arrival: { flight: '0117' }, permitToProceed: { airport: 'ORD' },
    });
  });

  it('leaves CCL and ARR out until the carrier reported both', () => {
    const input = houseInputOf({ ...DRAFT, carrierDetail: { ccl: { airport: 'JFK', carrier: 'BA' }, arrival: null } });
    expect(input.ccl).toBeUndefined();
    expect(input.arrival).toBeUndefined();
  });
});
