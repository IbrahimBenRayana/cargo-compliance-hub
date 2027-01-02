/** GET /organization/cbp: what a member reads about their company's CBP setup. */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { prisma, env } = vi.hoisted(() => ({
  prisma: { orgCbpConfig: { findUnique: vi.fn() }, organization: { findUnique: vi.fn(async () => ({ ctpatStatus: 'NONE' })) } },
  env: { INBOND_NATIVE: 'all' } as Record<string, unknown>,
}));
vi.mock('../../config/database.js', () => ({ prisma }));
vi.mock('../../config/env.js', async (original) => ({ env: { ...(await original<{ env: object }>()).env, ...env } }));

import router from '../organization.js';
import { env as liveEnv } from '../../config/env.js';

interface Layer { route?: { path: string; methods: Record<string, boolean>; stack: { handle: (...a: unknown[]) => unknown }[] } }
async function read(isPlatformAdmin = false) {
  const route = (router as unknown as { stack: Layer[] }).stack.find((l) => l.route?.path === '/cbp' && l.route.methods.get)!.route!;
  let body: { cbp: Record<string, unknown> } | undefined;
  await route.stack.at(-1)!.handle({ user: { id: 'u1', orgId: 'o1', isPlatformAdmin } }, { json: (b: typeof body) => { body = b; } }, vi.fn());
  return body!.cbp;
}

const date = new Date('2027-01-02');
beforeEach(() => {
  Object.assign(liveEnv, { INBOND_NATIVE: 'all' });
  prisma.orgCbpConfig.findUnique.mockResolvedValue({ filerCode: 'ABC', gateway: 'NATIVE', isfFilerModeDefault: 'CLIENT', serviceCenterApprovedAt: null, inbondApprovedAt: date, airAmsOriginator: null });
});

describe('the in-bond approval', () => {
  it('is given apart from the one for entries', async () => {
    expect(await read()).toMatchObject({ serviceCenterApprovedAt: null, inbondApprovedAt: date });
  });

  it('is null, not left out, for a company with no setup', async () => {
    prisma.orgCbpConfig.findUnique.mockResolvedValue(null);
    expect(await read()).toHaveProperty('inbondApprovedAt', null);
  });

  it('is left out for who does not see in-bond sending', async () => {
    Object.assign(liveEnv, { INBOND_NATIVE: 'staff' });
    expect(await read()).not.toHaveProperty('inbondApprovedAt');
    expect(await read(true)).toHaveProperty('inbondApprovedAt', date);
    Object.assign(liveEnv, { INBOND_NATIVE: 'off' });
    expect(await read(true)).not.toHaveProperty('inbondApprovedAt');
  });
});

it('says what to put in the letter of intent', async () => {
  expect(await read()).toMatchObject({ sigmaFilerCode: 'S7P', sigmaPortCode: '1303' });
});
