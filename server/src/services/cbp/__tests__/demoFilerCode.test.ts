/** S7P for the demo orgs named in the environment, on CBP CERT only. */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { env, prisma } = vi.hoisted(() => ({
  env: { ABI_TRANSPORT: 'mqipt', CBP_ENVIRONMENT: 'CERT', CERT_DEMO_ORG_ID: 'demo' } as Record<string, string>,
  prisma: { orgCbpConfig: { findUnique: vi.fn() } },
}));
vi.mock('../../../config/env.js', () => ({ env }));
vi.mock('../../../config/database.js', () => ({ prisma }));

import { checkEntryFiler, loadOrgCbpConfig } from '../filerIdentity.js';
import { computeEntryCheckDigit } from '../../../abi-engine/ae/checkDigit.js';

const row = { filerCode: null as string | null, isfFilerModeDefault: 'SIGMA', serviceCenterApprovedAt: new Date(), gateway: 'NATIVE', airAmsOriginator: null };
const number = `S7P-8800001-${computeEntryCheckDigit('S7P', '8800001')}`;

beforeEach(() => {
  Object.assign(env, { ABI_TRANSPORT: 'mqipt', CBP_ENVIRONMENT: 'CERT', CERT_DEMO_ORG_ID: 'demo' });
  prisma.orgCbpConfig.findUnique.mockResolvedValue(row);
});

describe('the demo org', () => {
  it('files entries under S7P on CERT', async () => {
    expect(checkEntryFiler(await loadOrgCbpConfig('demo'), number)).toEqual({ ok: true, filerCode: 'S7P' });
  });

  it.each([['mqipt', 'PROD'], ['mqipt', 'NONE'], ['mock', 'CERT']])('gets no filer code on %s / %s', async (ABI_TRANSPORT, CBP_ENVIRONMENT) => {
    Object.assign(env, { ABI_TRANSPORT, CBP_ENVIRONMENT });
    const cfg = await loadOrgCbpConfig('demo');
    expect(cfg?.filerCode).toBeNull();
    expect(checkEntryFiler(cfg, number)).toMatchObject({ ok: false, code: 'CBP_SETUP_INCOMPLETE' });
  });

  it('can be one of several named, and only a whole id counts', async () => {
    env.CERT_DEMO_ORG_ID = 'demo, guest';
    expect((await loadOrgCbpConfig('demo'))?.filerCode).toBe('S7P');
    expect((await loadOrgCbpConfig('guest'))?.filerCode).toBe('S7P');
    for (const id of ['other', 'gue', 'demo, guest', '']) expect((await loadOrgCbpConfig(id))?.filerCode).toBeNull();
    env.CERT_DEMO_ORG_ID = 'demo,';
    expect((await loadOrgCbpConfig(''))?.filerCode).toBeNull();
    Object.assign(env, { CERT_DEMO_ORG_ID: 'demo,guest', CBP_ENVIRONMENT: 'PROD' });
    expect((await loadOrgCbpConfig('guest'))?.filerCode).toBeNull();
  });

  it('is named: another org, or no org named, gets nothing', async () => {
    expect((await loadOrgCbpConfig('other'))?.filerCode).toBeNull();
    env.CERT_DEMO_ORG_ID = '';
    expect((await loadOrgCbpConfig('demo'))?.filerCode).toBeNull();
    expect((await loadOrgCbpConfig(''))?.filerCode).toBeNull();
  });

  it('keeps a filer code of its own', async () => {
    prisma.orgCbpConfig.findUnique.mockResolvedValue({ ...row, filerCode: 'ABC' });
    expect((await loadOrgCbpConfig('demo'))?.filerCode).toBe('ABC');
  });
});
