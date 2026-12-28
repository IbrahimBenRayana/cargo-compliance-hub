/** The Air AMS CERT console API exists only for platform admins inside the AIR_AMS_NATIVE rollout. */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { envMock } = vi.hoisted(() => ({ envMock: { AIR_AMS_NATIVE: 'staff' } }));
vi.mock('../../config/database.js', () => ({ prisma: {} }));
vi.mock('../../config/env.js', () => ({ env: envMock }));
vi.mock('../../services/cbp/transport.js', () => ({ cbpAirTransport: {}, cbpTrafficConfig: { transport: 'mqipt', environment: 'CERT' } }));
vi.mock('../../services/cbp/nativeTransmit.js', () => ({ transmitNative: vi.fn() }));
vi.mock('../../services/auditLog.js', () => ({ writeAuditLog: vi.fn(), getRequestMeta: () => ({}) }));
vi.mock('../../middleware/auth.js', () => ({
  authMiddleware: (_q: unknown, _s: unknown, n: () => void) => n(),
  requirePlatformAdmin: (_q: unknown, _s: unknown, n: () => void) => n(),
}));

import router from '../airManifestCert.js';

interface Layer { route?: { path: string; methods: Record<string, boolean>; stack: { handle: (...a: unknown[]) => unknown }[] }; handle: (...a: unknown[]) => unknown }
const stack = (router as unknown as { stack: Layer[] }).stack;
const gate = stack.filter((l) => !l.route)[1].handle;
const preview = stack.find((l) => l.route?.path === '/preview')!.route!.stack[0].handle;

const res = () => {
  const r = { statusCode: 200, body: undefined as unknown, status(c: number) { r.statusCode = c; return r; }, json(b: unknown) { r.body = b; return r; } };
  return r;
};

beforeEach(() => { envMock.AIR_AMS_NATIVE = 'staff'; });

describe('air cert console gate', () => {
  it('answers 404 to a non-admin, and to everyone when the rollout is off', () => {
    for (const [user, flag] of [[{ isPlatformAdmin: false }, 'staff'], [{ isPlatformAdmin: true }, 'off']] as const) {
      envMock.AIR_AMS_NATIVE = flag;
      const r = res();
      const next = vi.fn();
      gate({ user }, r, next);
      expect(r.statusCode).toBe(404);
      expect(next).not.toHaveBeenCalled();
    }
  });

  it('lets a platform admin through when air is on for staff', () => {
    const next = vi.fn();
    gate({ user: { isPlatformAdmin: true } }, res(), next);
    expect(next).toHaveBeenCalled();
  });
});

describe('POST /preview', () => {
  it('returns the wire lines of a master cancel of a split part (B-12)', () => {
    const r = res();
    preview({ body: {
      smi: 'FRX',
      input: { level: 'master', mawb: { prefix: '999', serial: '12345678' }, ccl: { airport: 'JFK', carrier: 'TWA' }, arrival: { carrier: 'TWA', flight: '1', date: '06NOV', partRef: 'B' } },
      amendment: { code: '07' },
    } }, r);
    expect(r.body).toMatchObject({ smi: 'FRX', lines: ['FRX', 'JFKTWA', '999-12345678-M', 'ARR/TWA001/06NOV-B', 'RFA/07'] });
  });

  it('refuses an unknown message type', () => {
    const r = res();
    preview({ body: { smi: 'FXZ', input: {} } }, r);
    expect(r.statusCode).toBe(400);
  });
});
