/** GET /submission-logs: native CBP traffic and older gateway calls in one list, for one org, paged as one. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { prisma, store } = vi.hoisted(() => {
  const store = { logs: [] as any[], tx: [] as any[], filings: [] as any[], entries: [] as any[] };
  const typed = (r: any, w: any) => !w.entityType || (w.entityType.in ? w.entityType.in.includes(r.entityType) : w.entityType === r.entityType);
  const pick = (rows: any[], { where = {}, take, skip = 0 }: any) => rows
    .filter((r) => (!where.orgId || r.orgId === where.orgId)
      && (!where.id?.in || where.id.in.includes(r.id))
      && typed(r, where)
      && (!where.OR || where.OR.some((w: any) => typed(r, w) && (!w.priorState || !!r.priorState)))
      && (!where.entityId || r.entityId === where.entityId)
      && (!where.filingId || r.filingId === where.filingId)
      && (!where.method?.not || r.method !== where.method.not))
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
    .slice(skip, take === undefined ? undefined : skip + take);
  const table = (rows: () => any[]) => ({
    findMany: vi.fn(async (a: any) => pick(rows(), a)),
    count: vi.fn(async (a: any) => pick(rows(), a).length),
  });
  return {
    store,
    prisma: {
      submissionLog: table(() => store.logs), cbpTransmission: table(() => store.tx),
      filing: table(() => store.filings), abiDocument: table(() => store.entries), inbondEvent: table(() => []), cargoRelease: table(() => []), disSubmission: table(() => [{ id: 'd1', orgId: 'o1', abiDocumentId: 'e1' }]),
    },
  };
});
vi.mock('../../config/database.js', () => ({ prisma }));

import router from '../submissionLogs.js';

interface Layer { route?: { stack: { handle: (...a: unknown[]) => unknown }[] } }
const handler = (router as unknown as { stack: Layer[] }).stack.find((l) => l.route)!.route!.stack.at(-1)!.handle;
async function list(query: Record<string, string> = {}, orgId = 'o1') {
  const json = vi.fn();
  await handler({ query, user: { id: 'u1', orgId } }, { json }, vi.fn());
  return json.mock.calls[0][0] as { data: any[]; pagination: { total: number } };
}

const at = (minute: number) => new Date(Date.UTC(2026, 11, 20, 12, minute));
const log = (n: number, over = {}) => ({ id: `log${n}`, orgId: 'o1', filingId: null, method: 'POST', url: '/api/duty-calculation-tool', requestPayload: {}, responseBody: {}, responseStatus: 200, createdAt: at(n), ...over });
const sent = (n: number, over = {}) => ({
  id: `tx${n}`, orgId: 'o1', environment: 'CERT', application: 'SF', action: 'A', entityType: 'filing', entityId: 'f1', filerCode: 'QA1',
  entryNumber: null, reference: null, status: 'ACCEPTED', wireText: 'A9901QA1SECRET', lastError: null, createdAt: at(n), sentAt: at(n), respondedAt: new Date(at(n).getTime() + 12_000), inbound: [], ...over,
});

beforeEach(() => {
  store.logs = []; store.tx = [];
  store.filings = [{ id: 'f1', orgId: 'o1', houseBol: 'ABCD0001', masterBol: 'ABCD9999' }];
  store.entries = [{ id: 'e1', orgId: 'o1', entryNumber: 'QA1-0000123-4' }];
});

describe('GET /submission-logs', () => {
  it('shows a native ISF send with CBP’s answer, how long it took and where to open it', async () => {
    store.tx = [sent(1, {
      status: 'REJECTED',
      inbound: [{ id: 'm1', application: 'SN', receivedAt: at(1), parsed: { verdict: 'REJECTED', narrative: 'ISF REJECTED', conditions: [{ code: 'S75', narrative: 'BOND NOT ON FILE', explanation: null, blocking: true }] } }],
    })];
    const { data } = await list();
    expect(data[0].cbp).toMatchObject({
      what: 'ISF add', reference: 'ABCD0001', href: '/shipments/f1', filerCode: 'QA1', status: 'REJECTED', tookMs: 12_000, environment: 'CERT',
      answers: [{ verdict: 'REJECTED', conditions: [{ code: 'S75', narrative: 'BOND NOT ON FILE' }] }],
    });
  });

  it('names an entry replace by its entry number', async () => {
    store.tx = [sent(1, { application: 'AE', action: 'R', entityType: 'abi_document', entityId: 'e1', entryNumber: 'QA100001234' })];
    expect((await list()).data[0].cbp).toMatchObject({ what: 'Entry summary replace', reference: 'QA1-0000123-4', href: '/abi-documents/e1' });
  });

  it('never sends the raw message or our own connection errors to the browser', async () => {
    store.tx = [sent(1, { status: 'FAILED', respondedAt: null, sentAt: null, lastError: 'mq-bridge unreachable: ECONNREFUSED 10.0.0.4' })];
    const wire = JSON.stringify(await list());
    expect(wire).not.toMatch(/SECRET|mq-bridge|10\.0\.0\.4/);
  });

  it('keeps every other org’s traffic out', async () => {
    store.tx = [sent(1), sent(2, { orgId: 'o2', entityId: 'f2' })];
    store.logs = [log(3, { orgId: 'o2' })];
    const { data, pagination } = await list();
    expect(data.map((r) => r.id)).toEqual(['tx1']);
    expect(pagination.total).toBe(1);
  });

  it('leaves out certification console traffic', async () => {
    store.tx = [sent(1, { entityType: 'cert_transmission' }), sent(2, { application: 'DIS', entityType: 'dis_submission', entityId: 'd1' })];
    expect((await list()).pagination.total).toBe(0);
  });

  it('shows a document sent for an entry', async () => {
    store.tx = [sent(1, { application: 'DIS', entityType: 'dis_submission', entityId: 'd1', entryNumber: 'QA100001234', priorState: { kind: 'dis_submission' } })];
    expect((await list()).data[0].cbp).toMatchObject({ what: 'Document', reference: 'QA100001234', href: '/abi-documents/e1' });
  });

  it('pages both sources as one list, newest first, nothing lost or repeated', async () => {
    store.tx = [1, 4, 5, 9].map((n) => sent(n));
    store.logs = [2, 3, 6, 7, 8].map((n) => log(n));
    const pages = await Promise.all(['1', '2', '3'].map((page) => list({ page, limit: '4' })));
    expect(pages.map((p) => p.data.map((r) => r.id))).toEqual([
      ['tx9', 'log8', 'log7', 'log6'], ['tx5', 'tx4', 'log3', 'log2'], ['tx1'],
    ]);
    expect(pages[0].pagination.total).toBe(9);
  });

  it('narrows both sources to one shipment', async () => {
    store.tx = [sent(1), sent(2, { entityId: 'f9' })];
    store.logs = [log(3, { filingId: 'f1' }), log(4)];
    expect((await list({ filingId: 'f1' })).data.map((r) => r.id)).toEqual(['log3', 'tx1']);
  });

  it('keeps the vendor’s name out of older rows', async () => {
    store.logs = [log(1, { responseBody: { message: 'Sent via CustomsCity' }, errorMessage: 'customs city down' })];
    expect(JSON.stringify(await list())).not.toMatch(/customs\s*city/i);
  });
});
