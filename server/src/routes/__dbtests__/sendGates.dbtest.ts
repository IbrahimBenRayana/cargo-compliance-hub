/** Nothing reaches CBP for a user without a verified email, or without the two-step login they must have. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { serve } from '../../__dbtests__/http.js';
import { makeAirBill, makeInbond, makeOrg } from '../../__dbtests__/fixtures.js';
import { prisma } from '../../config/database.js';
import { CAPABILITIES } from '../../config/plans.js';
import * as entitlements from '../../services/entitlements.js';
import airManifest from '../airManifest.js';
import inbond from '../inbond.js';

let api: Awaited<ReturnType<typeof serve>>;
beforeAll(async () => {
  vi.spyOn(entitlements, 'getOrgEntitlements').mockResolvedValue({ hasActiveTier: true, capabilities: Object.values(CAPABILITIES) } as never);
  api = await serve({ '/inbond': inbond, '/air': airManifest });
});
afterAll(async () => { await api.stop(); await prisma.$disconnect(); });

/** A platform admin: in-bond and air are for staff in these tests. */
async function setup(user: { emailVerified: boolean; mfaEnforced: boolean; mfaEnabled: boolean }) {
  const made = await makeOrg();
  await prisma.user.update({ where: { id: made.user.id }, data: { ...user, role: 'owner', isPlatformAdmin: true } });
  const filed = { status: 'AUTHORIZED', cbpState: 'ON_FILE', filerCode: made.filerCode };
  const draft = await makeInbond(made.org.id, made.user.id, { filerCode: made.filerCode });
  const held = await makeInbond(made.org.id, made.user.id, filed);
  const event = await prisma.inbondEvent.create({ data: { filingId: held.id, action: '1', payload: {}, wireText: 'WP10', occurredAt: new Date() } });
  const bill = await makeAirBill(made.org.id, made.user.id);
  const send = {
    'an in-bond': () => api.call(made.user.id, 'POST', `/inbond/${draft.id}/transmit`),
    'an in-bond cancellation': () => api.call(made.user.id, 'POST', `/inbond/${held.id}/cancel`),
    'an in-bond event': () => api.call(made.user.id, 'POST', `/inbond/${held.id}/events/${event.id}/transmit`),
    'an air waybill': () => api.call(made.user.id, 'POST', `/air/${bill.id}/send`, { action: 'FRI' }),
  };
  return { send, sent: () => prisma.cbpTransmission.count({ where: { orgId: made.org.id } }) };
}
const THINGS = ['an in-bond', 'an in-bond cancellation', 'an in-bond event', 'an air waybill'] as const;

describe('sending to CBP', () => {
  it.each(THINGS)('%s needs a verified email', async (thing) => {
    const { send, sent } = await setup({ emailVerified: false, mfaEnforced: false, mfaEnabled: false });
    expect(await send[thing]()).toMatchObject({ status: 403, body: { code: 'email_not_verified' } });
    expect(await sent()).toBe(0);
  });

  it.each(THINGS)('%s needs two-step login where that is required', async (thing) => {
    const { send, sent } = await setup({ emailVerified: true, mfaEnforced: true, mfaEnabled: false });
    expect(await send[thing]()).toMatchObject({ status: 403, body: { code: 'mfa_enrollment_required' } });
    expect(await sent()).toBe(0);
  });

  it.each(THINGS)('%s goes out for a user who has both', async (thing) => {
    const { send, sent } = await setup({ emailVerified: true, mfaEnforced: true, mfaEnabled: true });
    expect(await send[thing]()).toMatchObject({ status: 202 });
    expect(await sent()).toBe(1);
  });
});
