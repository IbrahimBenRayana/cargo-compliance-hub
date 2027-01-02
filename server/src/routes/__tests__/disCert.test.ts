/** The DIS certification card exists only for platform admins inside the DIS_NATIVE rollout. */
import { beforeEach, expect, it, vi } from 'vitest';

const { envMock, sendTest, previewTest } = vi.hoisted(() => ({ envMock: { DIS_NATIVE: 'staff', DIS_CERT_SEND: false }, sendTest: vi.fn(), previewTest: vi.fn() }));
vi.mock('../../config/database.js', () => ({ prisma: {} }));
vi.mock('../../config/env.js', () => ({ env: envMock }));
vi.mock('../../services/cbp/transport.js', () => ({ cbpDisTransport: {}, cbpTrafficConfig: { transport: 'mqipt', environment: 'CERT' } }));
vi.mock('../../services/cbp/nativeTransmit.js', () => ({ transmitNative: vi.fn() }));
vi.mock('../../services/auditLog.js', () => ({ writeAuditLog: vi.fn(), getRequestMeta: () => ({}) }));
vi.mock('../../services/dis/cert.js', async (real) => ({ ...(await real<object>()), sendTest, previewTest, sentTests: async () => [] }));
vi.mock('../../middleware/rateLimiter.js', () => ({ ccApiLimiter: () => 'limit' }));
vi.mock('../../middleware/requireVerifiedEmail.js', () => ({ requireVerifiedEmail: () => 'email' }));
vi.mock('../../middleware/requireMfaEnrolled.js', () => ({ requireMfaEnrolled: () => 'mfa' }));
vi.mock('../../middleware/auth.js', () => ({
  authMiddleware: (_q: unknown, _s: unknown, n: () => void) => n(),
  requirePlatformAdmin: (_q: unknown, _s: unknown, n: () => void) => n(),
}));

import { writeAuditLog } from '../../services/auditLog.js';
import { ccApiLimiter } from '../../middleware/rateLimiter.js';
import { requireMfaEnrolled } from '../../middleware/requireMfaEnrolled.js';
import { requireVerifiedEmail } from '../../middleware/requireVerifiedEmail.js';
import router from '../disCert.js';

interface Layer { route?: { path: string; stack: { handle: (...a: unknown[]) => unknown }[] }; handle: (...a: unknown[]) => unknown }
const stack = (router as unknown as { stack: Layer[] }).stack;
const gate = stack.filter((l) => !l.route)[1].handle;
const handlers = (path: string) => stack.find((l) => l.route?.path === path)!.route!.stack.map((l) => l.handle);
const route = (path: string) => handlers(path).at(-1)!;
const user = { id: 'u', orgId: 'o', email: 'a@example.test', isPlatformAdmin: true };
const res = () => {
  const r = { statusCode: 200, body: undefined as unknown, status(c: number) { r.statusCode = c; return r; }, json(b: unknown) { r.body = b; return r; } };
  return r;
};

it('sends only for who could send a filing too', () => {
  expect(handlers('/send').slice(0, -1)).toEqual([ccApiLimiter, requireVerifiedEmail, requireMfaEnrolled]);
});

beforeEach(() => { envMock.DIS_NATIVE = 'staff'; vi.clearAllMocks(); });

it.each([
  ['someone who is not our staff', false, 'staff', false],
  ['a customer, also once it is on for all', false, 'all', false],
  ['everyone while it is off', true, 'off', false],
  ['our staff', true, 'staff', true],
])('%s', (_who, isPlatformAdmin, flag, allowed) => {
  envMock.DIS_NATIVE = flag;
  const [r, next] = [res(), vi.fn()];
  gate({ user: { isPlatformAdmin } }, r, next);
  expect(next).toHaveBeenCalledTimes(allowed ? 1 : 0);
  expect(r.statusCode).toBe(allowed ? 200 : 404);
});

it('says why nothing can be sent while sending is off', async () => {
  const r = res();
  await route('/')({ user }, r);
  expect(r.body).toMatchObject({ cannotSend: expect.stringContaining('Sending is off'), sent: [] });
});

it('refuses what the form does not have, before anything is built or sent', async () => {
  for (const path of ['/preview', '/send']) {
    const r = res();
    await route(path)({ user, body: { test: 'invoice-pdf', environment: 'PROD' } }, r);
    expect(r.statusCode).toBe(400);
  }
  expect(sendTest).not.toHaveBeenCalled();
  expect(previewTest).not.toHaveBeenCalled();
});

it('keeps in the history who sent what', async () => {
  sendTest.mockResolvedValue({ httpStatus: 202, body: { submissionId: 's', transmissionId: 't', status: 'SENT' } });
  const r = res();
  await route('/send')({ user, body: { test: 'invoice-pdf', entryNumber: 'S7P-1234567-8' } }, r);
  expect(r.statusCode).toBe(202);
  expect(writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'dis_cert.sent', userId: 'u', entityId: 's', newValue: { test: 'invoice-pdf', transmissionId: 't', status: 'SENT' } }));
});
