/** Who can send a release before its summary, and what the entry page gets to show. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { serve } from '../../__dbtests__/http.js';
import { makeEntry, makeOrg } from '../../__dbtests__/fixtures.js';
import { prisma } from '../../config/database.js';
import { CAPABILITIES } from '../../config/plans.js';
import * as entitlements from '../../services/entitlements.js';
import abiDocuments from '../abiDocuments.js';

let api: Awaited<ReturnType<typeof serve>>;
const canFile = { hasActiveTier: true, canFile: true, entryPricingSet: true, capabilities: Object.values(CAPABILITIES) };
const account = vi.spyOn(entitlements, 'getOrgEntitlements');
beforeAll(async () => {
  account.mockResolvedValue(canFile as never);
  api = await serve({ '/entry': abiDocuments });
});
afterAll(async () => { await api.stop(); await prisma.$disconnect(); });

async function setup(over: object = {}) {
  const { org, user, filerCode } = await makeOrg();
  await prisma.user.update({ where: { id: user.id }, data: { role: 'owner', isPlatformAdmin: true, emailVerified: true, ...over } });
  const entry = await makeEntry(org.id, user.id, filerCode);
  const payload = entry.payload as Record<string, any>;
  await prisma.abiDocument.update({ where: { id: entry.id }, data: { payload: { ...payload, ior: { ...payload.ior, usIorAttested: true } } } });
  const { version } = await prisma.abiDocument.findUniqueOrThrow({ where: { id: entry.id } });
  const call = (method: string, path: string, body?: object) => api.call(user.id, method, `/entry/${entry.id}${path}`, body);
  return { id: entry.id, version, call, sent: () => prisma.cbpTransmission.count({ where: { orgId: org.id } }) };
}
const SEND = { acknowledgeWarnings: true };

describe('a release before the summary', () => {
  it('is not there for users outside the rollout', async () => {
    const { call, sent } = await setup({ isPlatformAdmin: false });
    for (const path of ['/release', '/release/preflight', '/release/give-up']) expect((await call('POST', path, SEND)).status).toBe(404);
    expect(await sent()).toBe(0);
  });

  it('needs a verified email, an account that may file, and the version on screen', async () => {
    const unverified = await setup({ emailVerified: false });
    expect(await unverified.call('POST', '/release', SEND)).toMatchObject({ status: 403 });
    const { call, sent, version } = await setup();
    for (const [over, code] of [[{ canFile: false }, 'card_required'], [{ canFile: false, billingHold: true }, 'billing_hold'], [{ entryPricingSet: false }, 'entry_pricing_required']] as const) {
      account.mockResolvedValue({ ...canFile, ...over } as never);
      expect(await call('POST', '/release', SEND)).toMatchObject({ status: 402, body: { code } });
    }
    account.mockResolvedValue(canFile as never);
    expect(await call('POST', '/release', { ...SEND, version: version - 1 })).toMatchObject({ status: 409, body: { code: 'STALE_VERSION' } });
    expect(await sent()).toBe(0);
  });

  it('is checked first, sent, and shown apart from the summary', async () => {
    const { id, call, version } = await setup();
    expect(await call('POST', '/release/preflight')).toMatchObject({ status: 200, body: { ready: true } });
    expect(await call('GET', '/cbp')).toMatchObject({ body: { entry: { cargoRelease: null }, transmissions: [] } });
    expect(await call('POST', '/release', { ...SEND, version })).toMatchObject({ status: 202 });
    expect(await call('GET', '/cbp')).toMatchObject({ body: { entry: { id, status: 'DRAFT', cargoRelease: { status: 'SENT', releaseDate: null } }, transmissions: [{ application: 'SE', status: 'SENT' }] } });
    expect(await call('POST', '/release/preflight')).toMatchObject({ body: { ready: false, code: 'RELEASE_NOT_ALLOWED' } });
    expect(await call('POST', '/release/give-up')).toMatchObject({ status: 409 });
  });

  it('locks the number, type and port while CBP has, or may have, the release', async () => {
    const { id, call } = await setup();
    const payload = (await prisma.abiDocument.findUniqueOrThrow({ where: { id } })).payload as Record<string, any>;
    const port = (portOfEntry: string) => ({ payload: { location: { ...payload.location, portOfEntry } } });
    expect(await call('PATCH', '', port('5301'))).toMatchObject({ status: 200 });
    expect(await call('PATCH', '', port(payload.location.portOfEntry))).toMatchObject({ status: 200 });
    await call('POST', '/release', SEND);
    const locked = { status: 409, body: { code: 'RELEASE_LOCKED' } };
    expect(await call('PATCH', '', port('5301'))).toMatchObject(locked);
    expect(await call('PATCH', '', { payload: { entryType: '11' } })).toMatchObject(locked);
    expect(await call('PATCH', '', { payload: { firms: 'Z999' } })).toMatchObject({ status: 200 });
    // What CBP rejects most often is exactly this.
    await prisma.cargoRelease.update({ where: { abiDocumentId: id }, data: { status: 'REJECTED', pendingAction: null } });
    expect(await call('PATCH', '', port('5301'))).toMatchObject({ status: 200 });
  });

  it('lets the number, type and port go back, one by one, to what the release says', async () => {
    const { id, call } = await setup();
    const payload = (await prisma.abiDocument.findUniqueOrThrow({ where: { id } })).payload as Record<string, any>;
    const port = (portOfEntry: string) => ({ payload: { location: { ...payload.location, portOfEntry } } });
    await call('POST', '/release', SEND);
    const { lastTransmissionId } = await prisma.cargoRelease.update({ where: { abiDocumentId: id }, data: { status: 'REJECTED', pendingAction: null } });
    expect(await call('PATCH', '', port('5301'))).toMatchObject({ status: 200 });
    expect(await call('PATCH', '', { payload: { entryType: '11' } })).toMatchObject({ status: 200 });
    // CBP had accepted it after all.
    await prisma.cargoRelease.update({ where: { abiDocumentId: id }, data: { status: 'ACCEPTED', cbpState: 'ON_FILE', acceptedVersion: { payload, transmissionId: lastTransmissionId } } });
    expect(await call('PATCH', '', port('4601'))).toMatchObject({ status: 409 });
    expect(await call('PATCH', '', port(payload.location.portOfEntry))).toMatchObject({ status: 200 });
    expect(await call('PATCH', '', { payload: { entryType: '03' } })).toMatchObject({ status: 409 });
    expect(await call('PATCH', '', { payload: { entryType: payload.entryType } })).toMatchObject({ status: 200 });
  });

  it('tells the entry page and the list where it stands, without the version CBP holds', async () => {
    const { id, call } = await setup();
    expect((await call('GET', '')).body).toMatchObject({ data: { cargoRelease: null } });
    await call('POST', '/release', SEND);
    expect((await call('GET', '')).body).toMatchObject({ data: { status: 'DRAFT', cargoRelease: { status: 'SENT', live: true, locksEntry: true, canGiveUp: false, entryType: null, summaryDaysLeft: null } } });
    const { payload } = await prisma.abiDocument.findUniqueOrThrow({ where: { id } }) as { payload: Record<string, any> };
    await prisma.cargoRelease.update({ where: { abiDocumentId: id }, data: { status: 'ACCEPTED', cbpState: 'ON_FILE', pendingAction: null, releaseDate: '20200302', summaryDue: '20200316', acceptedVersion: { payload } } });
    const { data } = (await call('GET', '')).body as { data: { cargoRelease: Record<string, unknown> } };
    expect(data.cargoRelease).toMatchObject({ status: 'RELEASED', entryType: payload.entryType, portOfEntry: payload.location.portOfEntry });
    expect(data.cargoRelease.summaryDaysLeft).toBeLessThan(0);
    expect(data.cargoRelease).not.toHaveProperty('acceptedVersion');
  });

  it('can be given up also when the feature is no longer shown', async () => {
    const { id, call } = await setup();
    await call('POST', '/release', SEND);
    await prisma.cargoRelease.update({ where: { abiDocumentId: id }, data: { status: 'REJECTED', pendingAction: null } });
    await prisma.cbpTransmission.updateMany({ where: { application: 'SE' }, data: { status: 'REJECTED' } });
    const { userId } = await prisma.abiDocument.findUniqueOrThrow({ where: { id } });
    await prisma.user.update({ where: { id: userId! }, data: { isPlatformAdmin: false } });
    expect(await call('POST', '/release', SEND)).toMatchObject({ status: 404 });
    expect(await call('POST', '/release/give-up')).toMatchObject({ status: 200 });
  });

  it('keeps the number, and only that, once a send under it was settled as not received', async () => {
    const { id, call } = await setup();
    const payload = (await prisma.abiDocument.findUniqueOrThrow({ where: { id } })).payload as Record<string, any>;
    const other = await setup();
    const { entryNumber } = await prisma.abiDocument.findUniqueOrThrow({ where: { id: other.id } });
    await prisma.abiDocument.delete({ where: { id: other.id } });
    await call('POST', '/release', SEND);
    const { lastTransmissionId } = await prisma.cargoRelease.update({ where: { abiDocumentId: id }, data: { status: 'NOT_SENT', pendingAction: null } });
    await prisma.cbpTransmission.update({ where: { id: lastTransmissionId! }, data: { status: 'NOT_RECEIVED' } });
    expect((await call('GET', '')).body).toMatchObject({ data: { cargoRelease: { locksEntry: false, numberLocked: true } } });
    expect(await call('PATCH', '', { payload: { entryNumber } })).toMatchObject({ status: 409, body: { code: 'RELEASE_LOCKED' } });
    expect(await call('PATCH', '', { payload: { location: { ...payload.location, portOfEntry: '5301' } } })).toMatchObject({ status: 200 });
    // Plainly rejected: free again.
    await prisma.cbpTransmission.update({ where: { id: lastTransmissionId! }, data: { status: 'REJECTED' } });
    expect((await call('GET', '')).body).toMatchObject({ data: { cargoRelease: { numberLocked: false } } });
    expect(await call('PATCH', '', { payload: { entryNumber } })).toMatchObject({ status: 200 });
  });
});
