/** Settling an unconfirmed send is for our staff only, and needs a reason and where they checked. */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { prisma, resolveSend, reviewMessage, requirePlatformAdmin } = vi.hoisted(() => ({
  prisma: { cbpTransmission: { findUnique: vi.fn() }, cbpInboundMessage: { findUnique: vi.fn() }, auditLog: { findFirst: vi.fn() } },
  resolveSend: vi.fn(), reviewMessage: vi.fn(), requirePlatformAdmin: vi.fn(),
}));
vi.mock('../../config/database.js', () => ({ prisma }));
vi.mock('../../services/cbp/transport.js', () => ({ cbpTransport: {} }));
vi.mock('../../services/cbp/inboundJob.js', () => ({ inboundEnvironment: () => 'CERT' }));
vi.mock('../../services/cbp/resolveSend.js', () => ({ resolveSend, mayBeRejected: async () => false }));
vi.mock('../../services/cbp/reviewMessage.js', () => ({ reviewMessage, reviewUnreadable: reviewMessage }));
vi.mock('../../services/auditLog.js', () => ({ getRequestMeta: () => ({ ipAddress: '10.0.0.1', userAgent: 'test' }) }));
vi.mock('../../middleware/auth.js', () => ({ authMiddleware: vi.fn(), requirePlatformAdmin }));

import router from '../cbpTraffic.js';

interface Layer { route?: { path: string; stack: { handle: (...a: unknown[]) => Promise<unknown> }[] }; handle: unknown }
const stack = (router as unknown as { stack: Layer[] }).stack;
const handler = stack.find((l) => l.route?.path === '/transmissions/:id/resolve')!.route!.stack[0].handle;
const ID = '11111111-1111-4111-8111-111111111111';
const BODY = { outcome: 'NOT_RECEIVED', reason: 'The client rep found no record', checkedWhere: 'ACE Portal' };

async function post(body: unknown, id = ID) {
  const r = { statusCode: 200, body: undefined as unknown, status(c: number) { r.statusCode = c; return r; }, json(b: unknown) { r.body = b; return r; } };
  await handler({ params: { id }, body, user: { id: 'u1' } }, r);
  return r;
}

beforeEach(() => { resolveSend.mockReset().mockResolvedValue({ ok: true, status: 'NOT_RECEIVED' }); });

it('stands behind the staff check, before any route', () => {
  expect(stack.findIndex((l) => l.handle === requirePlatformAdmin)).toBeLessThan(stack.findIndex((l) => l.route));
  expect(stack.some((l) => l.handle === requirePlatformAdmin)).toBe(true);
});

describe('POST /transmissions/:id/resolve', () => {
  it('passes on who decided, and what they said', async () => {
    expect((await post(BODY)).body).toEqual({ status: 'NOT_RECEIVED' });
    expect(resolveSend).toHaveBeenCalledWith({ id: ID, ...BODY, reviewed: [], userId: 'u1', ipAddress: '10.0.0.1', userAgent: 'test' });
  });

  it.each([
    ['no reason', { ...BODY, reason: '   ' }],
    ['a reason that says nothing', { ...BODY, reason: 'ok' }],
    ['no place where it was checked', { ...BODY, checkedWhere: '' }],
    ['a tick instead of the messages that were read', { ...BODY, reviewed: true }],
    ['another outcome', { ...BODY, outcome: 'SENT' }],
    ['someone else named as the decider', { ...BODY, userId: 'u2' }],
  ])('refuses %s', async (_what, body) => {
    expect((await post(body)).statusCode).toBe(400);
    expect(resolveSend).not.toHaveBeenCalled();
  });

  it('answers 404 to an id that is none, and 409 with the messages to read', async () => {
    expect((await post(BODY, 'x')).statusCode).toBe(404);
    const refusal = { ok: false, code: 'REVIEW_MESSAGES', error: 'Read them', messages: [{ id: 'm1' }] };
    resolveSend.mockResolvedValue(refusal);
    expect(await post(BODY)).toMatchObject({ statusCode: 409, body: refusal });
  });
});

it('GET /transmissions/:id says how a send was settled, and by whom', async () => {
  const get = stack.find((l) => l.route?.path === '/transmissions/:id')!.route!.stack[0].handle;
  const json = vi.fn();
  prisma.cbpTransmission.findUnique.mockResolvedValue({ id: ID, status: 'NOT_RECEIVED', inbound: [] });
  prisma.auditLog.findFirst.mockResolvedValue({ createdAt: 'then', newValue: { status: 'NOT_RECEIVED', reason: 'No record', checkedWhere: 'ACE Portal' }, user: { email: 'staff@example.test' } });
  await get({ params: { id: ID } }, { json });
  expect(json.mock.calls[0][0].transmission.resolution).toEqual({ status: 'NOT_RECEIVED', reason: 'No record', checkedWhere: 'ACE Portal', at: 'then', by: 'staff@example.test' });
  prisma.auditLog.findFirst.mockResolvedValue(null);
  await get({ params: { id: ID } }, { json });
  expect(json.mock.calls[1][0].transmission.resolution).toBeNull();
});

describe('POST /inbound/:id/review', () => {
  const review = stack.find((l) => l.route?.path === '/inbound/:id/review')!.route!.stack[0].handle;
  const REASON = { reason: 'Meant for another filer' };
  async function call(body: unknown, id = ID) {
    const r = { statusCode: 200, body: undefined as unknown, status(c: number) { r.statusCode = c; return r; }, json(b: unknown) { r.body = b; return r; } };
    await review({ params: { id }, body, user: { id: 'u1' } }, r);
    return r;
  }
  beforeEach(() => { reviewMessage.mockReset().mockResolvedValue('done'); });

  it('passes on who, and why', async () => {
    expect((await call(REASON)).body).toEqual({ ok: true });
    expect(reviewMessage).toHaveBeenCalledWith({ id: ID, ...REASON, userId: 'u1', ipAddress: '10.0.0.1', userAgent: 'test' });
  });

  it.each([[{}], [{ reason: 'ok        ' }], [{ ...REASON, userId: 'u2' }]])('refuses %j', async (body) => {
    expect((await call(body)).statusCode).toBe(400);
    expect(reviewMessage).not.toHaveBeenCalled();
  });

  it('answers 404 without such a message, and 409 when it is not open', async () => {
    expect((await call(REASON, 'x')).statusCode).toBe(404);
    reviewMessage.mockResolvedValueOnce('not_found');
    expect((await call(REASON)).statusCode).toBe(404);
    reviewMessage.mockResolvedValueOnce('not_open');
    expect((await call(REASON)).statusCode).toBe(409);
  });
});

it('GET /inbound/:id says who reviewed the message, and why', async () => {
  const get = stack.find((l) => l.route?.path === '/inbound/:id')!.route!.stack[0].handle;
  const at = new Date();
  prisma.cbpInboundMessage.findUnique.mockResolvedValue({ id: ID, reviewedAt: at });
  prisma.auditLog.findFirst.mockResolvedValue({ newValue: { reason: 'Not ours' }, createdAt: at, user: { email: 'staff@example.test' } });
  const json = vi.fn();
  await get({ params: { id: ID } }, { json });
  expect(json).toHaveBeenCalledWith({ message: { id: ID, reviewedAt: at, review: { reason: 'Not ours', at, by: 'staff@example.test' } } });
  expect(prisma.auditLog.findFirst.mock.lastCall![0].where).toEqual({ action: 'cbp.message_reviewed', entityId: ID });
});
