/**
 * Only an owner or admin can finish onboarding, so it is never pending for
 * anyone else: a teammate who joins early must reach the app.
 */
import { describe, it, expect, vi } from 'vitest';

const { prisma } = vi.hoisted(() => ({ prisma: { user: { findUnique: vi.fn() } } }));
vi.mock('../../config/database.js', () => ({ prisma }));

import router from '../auth.js';

interface Layer { route?: { path: string; methods: Record<string, boolean>; stack: { handle: (...a: unknown[]) => unknown }[] } }
const me = (router as unknown as { stack: Layer[] }).stack.find((l) => l.route?.path === '/me')!.route!.stack.at(-1)!.handle;

async function onboardingFor(role: string, onboardingCompleted: boolean) {
  prisma.user.findUnique.mockResolvedValue({ id: 'u1', role, organization: { id: 'o1', name: 'Org', onboardingCompleted } });
  const res = { status() { return this; }, json: vi.fn() };
  await me({ user: { id: 'u1' } }, res, vi.fn());
  return res.json.mock.calls[0][0].organization.onboardingCompleted;
}

describe('GET /auth/me onboardingCompleted', () => {
  it.each(['operator', 'viewer'])('is never pending for a %s', async (role) => {
    expect(await onboardingFor(role, false)).toBe(true);
  });
  it.each(['owner', 'admin'])('is the real state for an %s', async (role) => {
    expect(await onboardingFor(role, false)).toBe(false);
    expect(await onboardingFor(role, true)).toBe(true);
  });
});
