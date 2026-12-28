/** The Compliance page's numbers: the score, the counts and the brief must tell one story. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { prisma, ai } = vi.hoisted(() => ({
  prisma: {
    filing: { findMany: vi.fn(), findFirst: vi.fn() },
    filingScoreSnapshot: { findMany: vi.fn() },
    abiDocument: { findMany: vi.fn(async () => []) },
  },
  ai: { isConfigured: () => true, getStatus: vi.fn(), complete: vi.fn(), stream: vi.fn() },
}));
vi.mock('../../config/database.js', () => ({ prisma }));
vi.mock('../../config/logger.js', () => ({ default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock('../../services/ai.js', () => ai);
// Perfect data everywhere, so any deduction comes from CBP's answer.
vi.mock('../../services/validation.js', () => ({ validateFiling: () => ({ errors: [], criticalCount: 0, warningCount: 0, infoCount: 0 }) }));

import router from '../compliance.js';

interface Layer { route?: { path: string; stack: { handle: (...a: unknown[]) => unknown }[] } }
const handler = (path: string) => (router as unknown as { stack: Layer[] }).stack.find((l) => l.route?.path === path)!.route!.stack.at(-1)!.handle;

let org = 0;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function get(path: string, params = {}, orgId = `o${(org += 1)}`): Promise<any> {
  const res = { status() { return this; }, json: vi.fn() };
  await handler(path)({ user: { id: 'u1', orgId }, params }, res, vi.fn());
  return res.json.mock.calls[0][0];
}

const NATIVE = JSON.stringify({ summary: 'ISF REJECTED', errors: [{ code: '1', narrative: 'BOND NOT ON FILE', blocking: true }] });
let n = 0;
const filing = (status: string, over: Record<string, unknown> = {}) => ({
  id: `f${(n += 1)}`, filingType: 'ISF-10', status, masterBol: `MB${n}`, houseBol: null, createdAt: new Date(Date.now() - 86_400_000),
  submittedAt: null, acceptedAt: null, rejectedAt: null, rejectionReason: status === 'rejected' ? NATIVE : null,
  estimatedDeparture: null, estimatedLading: null, manufacturer: null, seller: null, buyer: null, shipToParty: null, consigneeAddress: null, commodities: [], ...over,
});
const mixed = () => [
  ...Array.from({ length: 5 }, () => filing('rejected')), ...Array.from({ length: 15 }, () => filing('accepted')),
  filing('on_hold'), filing('draft', { estimatedDeparture: new Date() }), filing('draft'), filing('submitted'), filing('pending_cbp'),
];

beforeEach(() => {
  vi.clearAllMocks();
  ai.getStatus.mockReturnValue({ enabled: false });
});

describe('counts', () => {
  it('counts only rejected filings as rejected, the same in the brief', async () => {
    prisma.filing.findMany.mockResolvedValue(mixed());
    const queue = await get('/action-queue');
    const brief = await get('/health-narrative');
    expect(queue.stats).toMatchObject({ rejected: 5, awaitingCbp: 2 });
    expect(brief.signals).toMatchObject({ rejected: 5, awaitingCbp: 2 });
    expect(brief.narrative).toMatch(/^5 filings rejected by CBP/);
  });

  it('counts a rejection however old, since it is still owed', async () => {
    prisma.filing.findMany.mockResolvedValue([]);
    await get('/action-queue');
    await get('/health-narrative');
    for (const [q] of prisma.filing.findMany.mock.calls) expect(q.where.OR).toContainEqual({ status: 'rejected' });
  });

  it('scores the share of filings CBP answered or holds, not drafts', async () => {
    prisma.filing.findMany.mockResolvedValue(mixed());
    const { score, stats } = await get('/action-queue');
    expect(stats.sent).toBe(23);
    expect(score).toBe(78); // 18 of 23
  });

  it('has no score before anything is sent', async () => {
    prisma.filing.findMany.mockResolvedValue([filing('draft')]);
    expect((await get('/action-queue')).score).toBeNull();
  });

  it('gives a rejected filing one card, with the reason and the cutoff', async () => {
    prisma.filing.findMany.mockResolvedValue([filing('rejected', { id: 'r1', masterBol: 'MB', estimatedDeparture: new Date(Date.now() - 5 * 86_400_000) })]);
    const { actionQueue } = await get('/action-queue');
    expect(actionQueue).toHaveLength(1);
    expect(actionQueue[0]).toMatchObject({ id: 'rejection:r1', title: 'Rejected by CBP: MB' });
    expect(actionQueue[0].context).toContain('Bond not on file');
    expect(actionQueue[0].context).toContain('cutoff has passed');
  });

  it('groups repeat rejections by the reason, not by CBP’s headline', async () => {
    prisma.filing.findMany.mockResolvedValue([filing('rejected'), filing('rejected'), filing('rejected')]);
    const { actionQueue } = await get('/action-queue');
    expect(actionQueue.find((i: { kind: string }) => i.kind === 'bulk-fix').context).toContain('Bond not on file');
  });
});

describe('rejected entries', () => {
  const entry = { id: 'e9', entryNumber: 'XYZ12345678', mbolNumber: 'MB', iorName: 'IMPORTER', lastError: null, cbpState: 'NOT_ON_FILE', cargoReleaseStatus: null, respondedAt: new Date(), updatedAt: new Date() };
  const answer = (over = {}) => prisma.abiDocument.findMany.mockImplementation((async (q: { where: { status?: string } }) => (q.where.status !== 'ACCEPTED' ? [{ ...entry, ...over }] : [])) as never);
  beforeEach(() => { prisma.filing.findMany.mockResolvedValue([]); });
  afterEach(() => { prisma.abiDocument.findMany.mockImplementation(async () => []); });

  it('are on the page and in the brief, never "nothing needs you"', async () => {
    answer();
    const { actionQueue, score } = await get('/action-queue');
    expect(actionQueue).toHaveLength(1);
    expect(actionQueue[0]).toMatchObject({ kind: 'rejection', severity: 'critical', title: 'Entry rejected by CBP: XYZ-1234567-8', actions: [{ href: '/abi-documents/e9' }] });
    expect(score).toBeNull();
    expect((await get('/health-narrative')).narrative).toMatch(/^1 entry rejected by CBP/);
  });
  it('counts a rejected replacement, since CBP may have deleted the entry', async () => {
    answer({ cbpState: 'ON_FILE', onFileUncertain: true, lastError: 'Not sent' });
    const [card] = (await get('/action-queue')).actionQueue;
    expect(card.title).toMatch(/^Entry replacement rejected/);
    expect(card.context).toContain('may have deleted');
  });
  it('says when only the release was rejected', async () => {
    answer({ cbpState: 'ON_FILE', cargoReleaseStatus: 'REJECTED' });
    expect((await get('/action-queue')).actionQueue[0].title).toMatch(/^Cargo release rejected/);
  });
  it('says when CBP rejected the entry after accepting it, also when it had rejected the release', async () => {
    answer({ cbpState: 'ON_FILE', entrySummaryStatus: 'REJECTED', cargoReleaseStatus: 'REJECTED' });
    const [card] = (await get('/action-queue')).actionQueue;
    expect(card.title).toMatch(/^Entry rejected by CBP/);
    expect(card.context).toContain('accepted this entry and rejected it since');
  });
});

describe('score', () => {
  it('never scores a rejected filing as good, however clean its data', async () => {
    prisma.filing.findMany.mockResolvedValue([filing('rejected')]);
    expect((await get('/action-queue')).actionQueue[0].score).toBeLessThan(50);
  });

  it('corrects rejected snapshots stored as 100', async () => {
    const id = '3f1b2c4d-0000-4000-8000-000000000001';
    prisma.filing.findFirst.mockResolvedValue({ id, status: 'rejected', createdAt: new Date() });
    prisma.filingScoreSnapshot.findMany.mockResolvedValue([
      { score: 100, status: 'submitted', triggerEvent: 'submitted', criticalCount: 0, warningCount: 0, infoCount: 0, createdAt: new Date() },
      { score: 100, status: 'rejected', triggerEvent: 'rejected', criticalCount: 0, warningCount: 0, infoCount: 0, createdAt: new Date() },
    ]);
    const { currentScore, points } = await get('/filings/:id/score-history', { id });
    expect(points[0].score).toBe(100);
    expect(currentScore).toBeLessThan(50);
  });
});

describe('corrections', () => {
  beforeEach(() => {
    prisma.filing.findMany.mockResolvedValue([]);
    // Entered 290 days ago: the correction window is open and closes within 14 days.
    const at = new Date(Date.now() - 290 * 86_400_000);
    prisma.abiDocument.findMany.mockImplementation((async (q: { where: { status: string } }) => (q.where.status === 'ACCEPTED' ? [{ id: 'e1', entryNumber: 'XYZ-1', mbolNumber: null, entryType: '01', payload: {}, respondedAt: at, sentAt: at }] : [])) as never);
  });
  afterEach(() => { prisma.abiDocument.findMany.mockImplementation(async () => []); });

  it('says they are filed in ACE, which this app cannot do', async () => {
    const { actionQueue } = await get('/action-queue');
    expect(actionQueue.find((i: { kind: string }) => i.kind === 'psc').context).toBe('PSC window open. File corrections in ACE for now.');
    expect((await get('/health-narrative')).narrative).toContain('File corrections in ACE for now.');
  });
});

describe('the brief', () => {
  it('is rewritten as soon as the counts change', async () => {
    prisma.filing.findMany.mockResolvedValue([filing('rejected')]);
    expect((await get('/health-narrative', {}, 'same')).narrative).toMatch(/^1 filing rejected/);
    prisma.filing.findMany.mockResolvedValue([filing('rejected'), filing('rejected')]);
    expect((await get('/health-narrative', {}, 'same')).narrative).toMatch(/^2 filings rejected/);
  });

  it('drops an AI sentence whose numbers are not ours', async () => {
    ai.getStatus.mockReturnValue({ enabled: true, model: 'm' });
    ai.complete.mockResolvedValue('You have 8 rejected filings to fix.');
    prisma.filing.findMany.mockResolvedValue([filing('rejected')]);
    expect(await get('/health-narrative')).toMatchObject({ model: null, narrative: expect.stringMatching(/^1 filing rejected/) });
  });
});
