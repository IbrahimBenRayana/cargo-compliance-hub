/**
 * Air AMS CERT sends: every new message type builds through one entry point,
 * staff only, CERT only (never production), under our own organization's test
 * originator, recorded as a cert transmission with no bill behind it.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { transmit, filer, cfg, envMock, airTransport } = vi.hoisted(() => ({
  transmit: { transmitNative: vi.fn() },
  filer: { loadOrgCbpConfig: vi.fn(), SIGMA_FILER_CODE: 'S7P' },
  cfg: { transport: 'mqipt', environment: 'CERT' },
  envMock: { AIR_AMS_NATIVE: 'staff', AIR_AMS_PROD_ENABLED: false, NODE_ENV: 'test' },
  airTransport: { send: vi.fn() },
}));
vi.mock('../../../config/database.js', () => ({ prisma: {} }));
vi.mock('../../../config/env.js', () => ({ env: envMock }));
vi.mock('../nativeTransmit.js', () => transmit);
vi.mock('../filerIdentity.js', () => filer);
vi.mock('../transport.js', () => ({ cbpAirTransport: airTransport, cbpTrafficConfig: cfg }));

import { buildCertMessage, sendCertMessage, type CertMessage } from '../airAmsCert.js';
import * as B from '../../../abi-engine/__tests__/fixtures/camirAirAppendixB.js';

const STAFF = { orgId: 'sigma', isPlatformAdmin: true };

const FDM: CertMessage = { smi: 'FDM', input: { carrier: 'KLM', flight: '325', scheduledArrival: '25DEC', liftoff: '2026-12-24T14:30:00Z' } };
const MASTER_FRX: CertMessage = {
  smi: 'FRX',
  input: { level: 'master', mawb: { prefix: '999', serial: '12345678' }, ccl: { airport: 'JFK', carrier: 'TWA' }, arrival: { carrier: 'TWA', flight: '1', date: '06NOV', partRef: 'B' } },
  amendment: { code: '07' },
};
const ASN3: CertMessage = {
  smi: 'FSN',
  input: { level: 'simple', mawb: { prefix: '999', serial: '23234376' }, ccl: { airport: 'MIA', carrier: 'KLM' }, arrival: { carrier: 'KLM', flight: '325', date: '01APR' }, code: '3' },
};

beforeEach(() => {
  vi.clearAllMocks();
  cfg.transport = 'mqipt';
  cfg.environment = 'CERT';
  envMock.AIR_AMS_NATIVE = 'staff';
  envMock.NODE_ENV = 'test';
  filer.loadOrgCbpConfig.mockResolvedValue({ airAmsOriginator: 'TESTORG' });
  transmit.transmitNative.mockResolvedValue({ id: 't1', userDataTag: 'MCLX', status: 'SENT' });
});

describe('buildCertMessage', () => {
  it('builds each type the same way the engine does (Appendix B)', () => {
    const now = new Date('2026-12-24T15:00:00Z');
    expect(buildCertMessage(FDM, now)).toMatchObject({ lines: B.FDM_DEPARTURE, awbKey: 'FDM-KLM325-25DEC' });
    expect(buildCertMessage(MASTER_FRX, now)).toMatchObject({ lines: B.FRX_PART });
    expect(buildCertMessage(ASN3, now)).toMatchObject({ lines: B.FSN_ASN3 });
    expect(buildCertMessage({ smi: 'FSQ', input: { mawb: { prefix: '999', serial: '12345675' }, code: '06' } }, now)).toMatchObject({ lines: ['FSQ', '999-12345675', 'FSQ/06'] });
  });

  it('answers 422 with every issue, and 400 when a required part of the input is missing', () => {
    expect(buildCertMessage({ ...MASTER_FRX, amendment: undefined })).toMatchObject({ httpStatus: 422, body: { code: 'AIR_AMS_DATA_INCOMPLETE' } });
    expect(buildCertMessage({ smi: 'FRI', input: { level: 'simple' } })).toMatchObject({ httpStatus: 400, body: { code: 'AIR_AMS_BAD_INPUT' } });
  });
});

describe('sendCertMessage', () => {
  it('sends to CBP CERT under our test originator, as a cert transmission keyed for CBP\'s answers', async () => {
    const out = await sendCertMessage(STAFF, ASN3);
    expect(out.httpStatus).toBe(202);
    const call = transmit.transmitNative.mock.calls[0][0];
    expect(call).toMatchObject({ environment: 'CERT', application: 'FSN', entityType: 'air_cert_message', filerCode: 'S7P', awbKey: '999-23234376', transport: airTransport });
    const wire = call.buildWire('X');
    expect(wire[2]).toBe('.TESTORG ');
    expect(wire[1]).toContain('WASUSCR');
    expect(wire).toContain('ASN3');
  });

  it('never sends to production, whatever AIR_AMS_PROD_ENABLED says', async () => {
    cfg.environment = 'PROD';
    envMock.AIR_AMS_PROD_ENABLED = true as unknown as false;
    expect(await sendCertMessage(STAFF, FDM)).toMatchObject({ httpStatus: 409, body: { code: 'AIR_AMS_CERT_ONLY' } });
    expect(transmit.transmitNative).not.toHaveBeenCalled();
    envMock.AIR_AMS_PROD_ENABLED = false;
  });

  it('is for staff inside the rollout only', async () => {
    expect((await sendCertMessage({ orgId: 'o1', isPlatformAdmin: false }, FDM)).httpStatus).toBe(403);
    envMock.AIR_AMS_NATIVE = 'off';
    expect((await sendCertMessage(STAFF, FDM)).httpStatus).toBe(403);
    expect(transmit.transmitNative).not.toHaveBeenCalled();
  });

  it('refuses without a test originator, and with invalid data, before anything is sent', async () => {
    filer.loadOrgCbpConfig.mockResolvedValue({ airAmsOriginator: null });
    expect(await sendCertMessage(STAFF, ASN3)).toMatchObject({ httpStatus: 409, body: { code: 'AIR_AMS_NOT_CONFIGURED' } });
    filer.loadOrgCbpConfig.mockResolvedValue({ airAmsOriginator: 'TESTORG' });
    expect((await sendCertMessage(STAFF, { ...ASN3, input: { ...ASN3.input, code: '9' } })).httpStatus).toBe(422);
    expect(transmit.transmitNative).not.toHaveBeenCalled();
  });

  it('says so when CBP has not assigned the air queues yet', async () => {
    transmit.transmitNative.mockResolvedValue({ id: 't1', status: 'FAILED', lastError: 'mq-bridge refused before sending: air queues are not configured' });
    expect(await sendCertMessage(STAFF, ASN3)).toMatchObject({ httpStatus: 503, body: { code: 'AIR_AMS_QUEUES_NOT_CONFIGURED' } });
  });
});
