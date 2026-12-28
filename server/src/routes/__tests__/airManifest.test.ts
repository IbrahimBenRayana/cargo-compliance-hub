/**
 * Air manifest routes (docs/specs/air-ams-native.md): hidden (404) outside the
 * rollout, org-scoped, the engine's preview or issues on read, AWB keys locked
 * once CBP holds the record, drafts-only delete, and send delegated to the
 * native service.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { prisma, cbp, envMock } = vi.hoisted(() => ({
  prisma: {
    airHouseWaybill: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() },
  },
  cbp: { transmitAirHouse: vi.fn() },
  envMock: { AIR_AMS_NATIVE: 'staff' },
}));
const { entitlements } = vi.hoisted(() => ({ entitlements: { getOrgEntitlements: vi.fn() } }));
vi.mock('../../services/entitlements.js', () => entitlements);
vi.mock('../../config/database.js', () => ({ prisma }));
vi.mock('../../config/env.js', () => ({ env: envMock }));
vi.mock('../../services/cbp/transport.js', () => ({ cbpAirTransport: {}, cbpTrafficConfig: {} }));
vi.mock('../../services/cbp/nativeTransmit.js', () => ({ transmitNative: vi.fn() }));
vi.mock('../../services/cbp/filerIdentity.js', () => ({ loadOrgCbpConfig: vi.fn(), resolveAirAmsFiler: vi.fn() }));
vi.mock('../../services/auditLog.js', () => ({ writeAuditLog: vi.fn(), getRequestMeta: () => ({}) }));
vi.mock('../../middleware/auth.js', () => ({ authMiddleware: (_q: unknown, _s: unknown, n: () => void) => n() }));
vi.mock('../../services/cbp/nativeAirAms.js', async (orig) => ({
  ...(await orig<typeof import('../../services/cbp/nativeAirAms.js')>()),
  transmitAirHouse: cbp.transmitAirHouse,
}));

import router from '../airManifest.js';

interface Layer { route?: { path: string; methods: Record<string, boolean>; stack: { handle: (...a: unknown[]) => unknown }[] }; handle: (...a: unknown[]) => unknown }
const stack = (router as unknown as { stack: Layer[] }).stack;
const handler = (path: string, method: string) =>
  stack.find((l) => l.route?.path === path && l.route.methods[method])!.route!.stack.at(-1)!.handle;
const middleware = stack.filter((l) => !l.route).map((l) => l.handle);
const gate = middleware[1];
const capabilityGate = middleware[2];

const staff = { id: 'u1', orgId: 'o1', role: 'admin', isPlatformAdmin: true };
const res = () => ({
  statusCode: 200,
  status(c: number) { this.statusCode = c; return this; },
  json: vi.fn(),
  end: vi.fn(),
});

const PAYLOAD = {
  originAirport: 'NRT', pieces: 10, weightCode: 'K', weight: '2.125', description: 'WIDGETS',
  shipper: { name: 'Speedy Manufacturing Ltd.', street: '12 Virginia Court', city: 'Taipei', country: 'TW' },
  consignee: { name: 'Total Line Intl', street: '2779 High Street', city: 'Los Angeles', country: 'US', postal: '90045', phone: '2135551212' },
};
const DRAFT = {
  id: 'w1', orgId: 'o1', mawbPrefix: '999', mawbSerial: '12345675', hawbNumber: 'ABC123456789',
  status: 'DRAFT', aceRecord: false, lastAction: null, payload: PAYLOAD, carrierDetail: null, lastTransmissionId: null, events: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  envMock.AIR_AMS_NATIVE = 'staff';
  prisma.airHouseWaybill.findFirst.mockResolvedValue(DRAFT);
  prisma.airHouseWaybill.updateMany.mockResolvedValue({ count: 1 });
});

describe('rollout gate', () => {
  it('answers 404 to a user outside the rollout', () => {
    const r = res();
    const next = vi.fn();
    gate({ user: { ...staff, isPlatformAdmin: false } }, r, next);
    expect(r.statusCode).toBe(404);
    expect(next).not.toHaveBeenCalled();
  });

  it('lets staff through while the rollout is staff only', () => {
    const next = vi.fn();
    gate({ user: staff }, res(), next);
    expect(next).toHaveBeenCalled();
  });
});

describe('plan capability (inside the rollout)', () => {
  const run = async (ent: object) => {
    entitlements.getOrgEntitlements.mockResolvedValue(ent);
    const r = res();
    const next = vi.fn();
    await capabilityGate({ user: staff }, r, next);
    return { r, next };
  };

  it('runs after the rollout switch, so a user outside it still sees 404 first', () => {
    expect(middleware).toHaveLength(3);
    expect(gate).not.toBe(capabilityGate);
  });

  it('refuses an org whose plan lacks AIR_MANIFEST with 403 feature_not_in_plan', async () => {
    const { r, next } = await run({ hasActiveTier: true, planId: 'isf', capabilities: ['ISF_FILING', 'HTS_CLASSIFICATION'] });
    expect(r.statusCode).toBe(403);
    expect(r.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'feature_not_in_plan', requiredCapability: 'AIR_MANIFEST' }));
    expect(next).not.toHaveBeenCalled();
  });

  it('refuses an org with no plan with 402', async () => {
    const { r, next } = await run({ hasActiveTier: false, planId: null, capabilities: [] });
    expect(r.statusCode).toBe(402);
    expect(next).not.toHaveBeenCalled();
  });

  it('lets an org whose plan carries AIR_MANIFEST through', async () => {
    const { next } = await run({ hasActiveTier: true, planId: 'entry', capabilities: ['ISF_FILING', 'AIR_MANIFEST'] });
    expect(next).toHaveBeenCalled();
  });
});

describe('create and read', () => {
  it('normalises the AWB numbers and stores the house data under the caller\'s org', async () => {
    prisma.airHouseWaybill.create.mockImplementation(async ({ data }: { data: object }) => ({ id: 'w1', ...data }));
    const r = res();
    await handler('/', 'post')({ user: staff, headers: {}, body: { mawbPrefix: '999', mawbSerial: '1234 5675', hawbNumber: 'abc-123', payload: PAYLOAD } }, r);
    expect(r.statusCode).toBe(201);
    expect(prisma.airHouseWaybill.create.mock.calls[0][0].data).toMatchObject({
      orgId: 'o1', createdById: 'u1', mawbPrefix: '999', mawbSerial: '12345675', hawbNumber: 'ABC123',
    });
  });

  it('saves a half-keyed draft; the engine reports what is missing', async () => {
    prisma.airHouseWaybill.create.mockImplementation(async ({ data }: { data: object }) => ({ id: 'w1', ...data }));
    const r = res();
    await handler('/', 'post')({ user: staff, headers: {}, body: { mawbPrefix: '999', mawbSerial: '12345675', hawbNumber: 'H1', payload: { ...PAYLOAD, consignee: { country: 'US' } } } }, r);
    expect(r.statusCode).toBe(201);
  });

  it('refuses a house number of "M" and a short serial', async () => {
    const r = res();
    await handler('/', 'post')({ user: staff, headers: {}, body: { mawbPrefix: '999', mawbSerial: '1234', hawbNumber: 'M', payload: PAYLOAD } }, r);
    expect(r.statusCode).toBe(400);
    const fields = r.json.mock.calls[0][0].issues.map((i: { field: string }) => i.field);
    expect(fields).toEqual(expect.arrayContaining(['mawbSerial', 'hawbNumber']));
  });

  it('returns the FRI wire preview and allowed actions for a complete draft', async () => {
    const r = res();
    await handler('/:id', 'get')({ user: staff, headers: {}, params: { id: 'w1' } }, r);
    const body = r.json.mock.calls[0][0];
    expect(prisma.airHouseWaybill.findFirst.mock.calls[0][0].where).toEqual({ id: 'w1', orgId: 'o1' });
    expect(body.allowedActions).toContain('FRI');
    expect(body.preview).toMatchObject({ action: 'FRI', issues: [] });
    expect(body.preview.lines[0]).toBe('FRI');
  });

  it('returns the engine\'s issues instead of a preview when data is missing', async () => {
    prisma.airHouseWaybill.findFirst.mockResolvedValue({ ...DRAFT, payload: { ...PAYLOAD, consignee: undefined } });
    const r = res();
    await handler('/:id', 'get')({ user: staff, headers: {}, params: { id: 'w1' } }, r);
    const { preview } = r.json.mock.calls[0][0];
    expect(preview.lines).toBeNull();
    expect(preview.issues.length).toBeGreaterThan(0);
  });
});

describe('edit and delete', () => {
  it('locks the AWB numbers once CBP holds the record', async () => {
    prisma.airHouseWaybill.findFirst.mockResolvedValue({ ...DRAFT, status: 'ON_FILE', aceRecord: true });
    const r = res();
    await handler('/:id', 'patch')({ user: staff, headers: {}, params: { id: 'w1' }, body: { hawbNumber: 'NEW1' } }, r);
    expect(r.statusCode).toBe(409);
    expect(r.json.mock.calls[0][0]).toMatchObject({ code: 'AIR_AMS_KEY_LOCKED' });
  });

  it('refuses edits while a send is in flight', async () => {
    prisma.airHouseWaybill.findFirst.mockResolvedValue({ ...DRAFT, status: 'SENDING' });
    const r = res();
    await handler('/:id', 'patch')({ user: staff, headers: {}, params: { id: 'w1' }, body: { payload: PAYLOAD } }, r);
    expect(r.statusCode).toBe(409);
  });

  it('deletes only an unsent draft of the caller\'s org', async () => {
    prisma.airHouseWaybill.deleteMany.mockResolvedValue({ count: 0 });
    const r = res();
    await handler('/:id', 'delete')({ user: staff, headers: {}, params: { id: 'w1' } }, r);
    expect(prisma.airHouseWaybill.deleteMany).toHaveBeenCalledWith({ where: { id: 'w1', orgId: 'o1', status: 'DRAFT', lastTransmissionId: null } });
    expect(r.statusCode).toBe(409);
  });
});

describe('send', () => {
  it('passes the caller and action to the native service and returns its outcome', async () => {
    cbp.transmitAirHouse.mockResolvedValue({ httpStatus: 202, body: { transmissionStatus: 'SENT' } });
    const r = res();
    await handler('/:id/send', 'post')({ user: staff, headers: {}, params: { id: 'w1' }, body: { action: 'FRC', amendment: { code: '03' } } }, r);
    expect(cbp.transmitAirHouse).toHaveBeenCalledWith(
      { waybillId: 'w1', orgId: 'o1', userId: 'u1', isPlatformAdmin: true },
      'FRC',
      { amendment: { code: '03' }, fsqCode: undefined },
    );
    expect(r.statusCode).toBe(202);
  });

  it('refuses an unknown action before reaching the service', async () => {
    const r = res();
    await handler('/:id/send', 'post')({ user: staff, headers: {}, params: { id: 'w1' }, body: { action: 'FDM' } }, r);
    expect(r.statusCode).toBe(400);
    expect(cbp.transmitAirHouse).not.toHaveBeenCalled();
  });
});
