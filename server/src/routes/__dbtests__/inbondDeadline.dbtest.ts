/** The list and the page of an in-bond show its next deadline. */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { prisma } from '../../config/database.js';
import { makeInbond, makeOrg } from '../../__dbtests__/fixtures.js';
import router from '../inbond.js';

interface Layer { route?: { path: string; methods: Record<string, boolean>; stack: { handle: (...a: unknown[]) => unknown }[] } }
async function get(path: string, req: object) {
  const layer = (router as unknown as { stack: Layer[] }).stack.find((l) => l.route?.path === path && l.route.methods.get)!;
  const res = { statusCode: 200, body: undefined as any, status(c: number) { this.statusCode = c; return this; }, json(b: unknown) { this.body = b; return this; } };
  await layer.route!.stack.at(-1)!.handle({ query: {}, params: {}, headers: {}, ...req }, res, vi.fn());
  return res.body;
}

beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-31T17:00:00Z') }); });
afterAll(async () => { vi.useRealTimers(); await prisma.$disconnect(); });

it('names it, and keeps what it was counted from out of the list', async () => {
  const { org, user } = await makeOrg();
  const at = new Date('2027-01-04T17:00:00Z');
  const filing = await makeInbond(org.id, user.id, { status: 'AUTHORIZED', cbpState: 'ON_FILE', acceptedAt: at });
  const draft = await makeInbond(org.id, user.id, { status: 'DRAFT' });
  const as = { user: { id: user.id, orgId: org.id } };
  const deadline = { kind: 'TRANSIT', due: '20270203', left: 3 };
  const { filings } = await get('/', as);
  expect(filings.find((f: { id: string }) => f.id === filing.id).deadline).toEqual(deadline);
  expect(filings.find((f: { id: string }) => f.id === draft.id).deadline).toBeNull();
  expect(Object.keys(filings[0])).not.toEqual(expect.arrayContaining(['payload']));
  expect((await get('/:id', { ...as, params: { id: filing.id } })).deadline).toEqual(deadline);
});
