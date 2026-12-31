/**
 * The stored side of extraction, against an in-memory stand-in for the
 * database and a temporary uploads folder. The pipeline itself is stubbed.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface Row { [key: string]: any }
const db = vi.hoisted(() => ({ extractions: [] as Row[], documents: [] as Row[], filingDocuments: [] as Row[], filings: [] as Row[], hts: [] as string[], seq: 0 }));

/** Enough of Prisma's `where` for these queries: equality, in, lt, gte, gt, OR, startsWith, null. */
const matches = vi.hoisted(() => function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'OR') return (cond as Row[]).some((w) => matches(row, w));
    const v = row[key];
    if (cond === null || typeof cond !== 'object' || cond instanceof Date) return v === cond || (v instanceof Date && cond instanceof Date && +v === +cond);
    if ('in' in cond) return cond.in.includes(v);
    if ('lt' in cond) return v != null && v < cond.lt;
    if ('gte' in cond) return v != null && v >= cond.gte;
    if ('gt' in cond) return v != null && v > cond.gt;
    if ('startsWith' in cond) return String(v).startsWith(cond.startsWith);
    return false;
  });
});

vi.mock('../../../config/database.js', () => {
  const withDocs = (e: Row | undefined) => (e ? { ...e, documents: db.documents.filter((d) => d.extractionId === e.id) } : null);
  const id = () => `00000000-0000-4000-8000-${String(++db.seq).padStart(12, '0')}`;
  const prisma: Row = {
    documentExtraction: {
      create: async ({ data }: Row) => {
        const { documents, ...rest } = data;
        const row = { id: id(), failure: null, result: null, decisions: null, model: null, pages: 0, inputTokens: 0, outputTokens: 0, latencyMs: null, appliedAt: null, createdAt: new Date(), updatedAt: new Date(), ...rest };
        db.extractions.push(row);
        for (const d of documents.create) db.documents.push({ id: id(), extractionId: row.id, detectedType: null, pages: 0, filingDocumentId: null, createdAt: new Date(), ...d });
        return withDocs(row);
      },
      findFirst: async ({ where }: Row) => withDocs(db.extractions.find((e) => matches(e, where))),
      findUnique: async ({ where }: Row) => withDocs(db.extractions.find((e) => e.id === where.id)),
      findMany: async ({ where, orderBy, take }: Row) => {
        const rows = db.extractions.filter((e) => matches(e, where));
        if (orderBy?.createdAt === 'desc') rows.sort((x, y) => +y.createdAt - +x.createdAt);
        return rows.slice(0, take ?? rows.length).map(withDocs);
      },
      count: async ({ where }: Row) => db.extractions.filter((e) => matches(e, where)).length,
      update: async ({ where, data }: Row) => Object.assign(db.extractions.find((e) => e.id === where.id)!, data, { updatedAt: new Date() }),
      updateMany: async ({ where, data }: Row) => {
        const rows = db.extractions.filter((e) => matches(e, where));
        rows.forEach((r) => Object.assign(r, data));
        return { count: rows.length };
      },
      deleteMany: async ({ where }: Row) => {
        const gone = db.extractions.filter((e) => matches(e, where));
        db.extractions = db.extractions.filter((e) => !gone.includes(e));
        db.documents = db.documents.filter((d) => !gone.some((e) => e.id === d.extractionId));
        return { count: gone.length };
      },
    },
    extractionDocument: {
      updateMany: async ({ where, data }: Row) => {
        const rows = db.documents.filter((d) => matches(d, where));
        rows.forEach((r) => Object.assign(r, data));
        return { count: rows.length };
      },
    },
    filingDocument: { findMany: async () => [], create: async ({ data }: Row) => { const row = { id: id(), ...data }; db.filingDocuments.push(row); return row; } },
    document: { update: async () => ({}) }, auditLog: { create: async () => ({}) },
    // Deliberately no `update`: nothing in extraction may write a filing's fields.
    filing: { findFirst: async ({ where }: Row) => db.filings.find((f) => matches(f, where)) ?? null },
    htsRateLine: { findFirst: async ({ where }: Row) => (db.hts.some((h) => h.startsWith(where.htsNumber.startsWith)) ? { htsNumber: 'x' } : null) },
    $transaction: async (arg: any) => (typeof arg === 'function' ? arg(prisma) : Promise.all(arg)),
  };
  return { prisma };
});

const extractForIsf = vi.hoisted(() => vi.fn());
vi.mock('../index.js', async (original) => ({ ...(await original<typeof import('../index.js')>()), extractForIsf }));

import { ExtractionRefused } from '../index.js';
import { DocLimitError, reserve, usageFor } from '../limits.js';
import {
  createExtraction, deleteExtraction, getExtraction, listExtractions, pageImagePath, recordDecisions, runExtraction, STUCK_AFTER_MS,
  submitExtraction, sweepExtractions, uploadsDir,
} from '../store.js';

const ORG = 'org-a';
const OTHER = 'org-b';
let cwd: string;

function upload(name: string, content = name) {
  mkdirSync(uploadsDir(), { recursive: true });
  const storedName = `${name}.bin`;
  writeFileSync(path.join(uploadsDir(), storedName), content);
  return { originalName: `${name}.pdf`, storedName, mime: 'application/pdf', size: content.length };
}
const start = (over: Row = {}) => createExtraction({ orgId: ORG, userId: 'user-1', filingType: 'ISF-10', files: [upload('bill'), upload('invoice')], ...over });
const output = (over: Row = {}) => ({
  fields: [{ path: 'houseBol', state: 'filled', value: 'TOC17336569', candidates: [] }],
  notices: {}, missing: [{ element: 'Seller', reason: 'NOT_IN_DOCUMENTS', usualSource: 'commercial invoice' }], crossChecks: [],
  usage: { inputTokens: 5000, outputTokens: 900, pages: 3 }, ...over,
});

beforeEach(() => {
  cwd = mkdtempSync(path.join(tmpdir(), 'doc-extraction-'));
  vi.spyOn(process, 'cwd').mockReturnValue(cwd);
  Object.assign(db, { extractions: [], documents: [], filingDocuments: [], filings: [{ id: 'filing-a', orgId: ORG }, { id: 'filing-b', orgId: OTHER }], hts: ['8471300100'], seq: 0 });
  extractForIsf.mockReset().mockImplementation(async (docs: Row[]) => output({ documents: docs.map((d, i) => ({ id: d.id, kind: i === 0 ? 'bill_of_lading_house' : 'commercial_invoice', pages: i + 1 })) }));
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(cwd, { recursive: true, force: true });
});

describe('createExtraction', () => {
  it('stores the run queued, with each file fingerprinted and an expiry seven days out', async () => {
    const row = await start();
    expect(row).toMatchObject({ orgId: ORG, userId: 'user-1', filingType: 'ISF-10', status: 'queued', pipelineVersion: '6' });
    expect(row.documents.map((d) => d.fileName)).toEqual(['bill.pdf', 'invoice.pdf']);
    expect(row.documents[0].sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(row.documents[0].sha256).not.toBe(row.documents[1].sha256);
    const days = (row.expiresAt!.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThan(7.1);
  });
});

describe('getExtraction: tenant isolation', () => {
  it('returns the extraction to its own organization and nothing to another', async () => {
    const row = await start();
    expect((await getExtraction(row.id, ORG))?.id).toBe(row.id);
    expect(await getExtraction(row.id, OTHER)).toBeNull();
  });
});

describe('runExtraction', () => {
  it('stores the proposals, what each file was and the token counts', async () => {
    const row = await start();
    await runExtraction(row.id);
    const done = (await getExtraction(row.id, ORG))!;
    expect(done).toMatchObject({ status: 'ready', failure: null, pages: 3, inputTokens: 5000, outputTokens: 900 });
    expect((done.result as Row).fields[0]).toMatchObject({ path: 'houseBol', state: 'filled' });
    expect((done.result as Row).missing[0].element).toBe('Seller');
    expect(done.documents.map((d) => [d.detectedType, d.pages])).toEqual([['bill_of_lading_house', 1], ['commercial_invoice', 2]]);
  });

  it('gives the pipeline the files\' bytes, the filing type and the user', async () => {
    const row = await start({ filingType: 'ISF-5' });
    await runExtraction(row.id);
    const [docs, opts] = extractForIsf.mock.calls[0];
    expect(docs.map((d: Row) => d.bytes.toString())).toEqual(['bill', 'invoice']);
    expect(opts).toEqual({ filingType: 'ISF-5', userId: 'user-1' });
  });

  it('keeps the page images we rendered, and only those', async () => {
    extractForIsf.mockImplementation(async (docs: Row[], _opts: Row, hooks: Row) => {
      await hooks.ingested({ id: docs[0].id, mime: 'application/pdf', pages: [{ number: 1, imageMime: 'image/png', image: Buffer.from('rendered') }] });
      await hooks.ingested({ id: docs[1].id, mime: 'image/jpeg', pages: [{ number: 1, imageMime: 'image/jpeg', image: Buffer.from('as uploaded') }] });
      return output();
    });
    const row = await start();
    await runExtraction(row.id);
    expect(readFileSync(pageImagePath(row.id, row.documents[0].id, 1)).toString()).toBe('rendered');
    expect(existsSync(pageImagePath(row.id, row.documents[1].id, 1))).toBe(false);
  });

  it('checks HS codes against the tariff schedule', async () => {
    const row = await start();
    await runExtraction(row.id);
    const { htsExists } = extractForIsf.mock.calls[0][2];
    expect(await htsExists('847130')).toBe(true);
    expect(await htsExists('123456')).toBe(false);
  });

  it('ends as failed, with a reason, when the reader is unavailable', async () => {
    extractForIsf.mockRejectedValue(new Error('503 upstream'));
    const row = await start();
    await expect(runExtraction(row.id)).resolves.toBeUndefined();
    expect(await getExtraction(row.id, ORG)).toMatchObject({ status: 'failed', failure: 'READER_UNAVAILABLE', result: null });
  });

  it('ends as failed with the refusal code when the documents are over a limit', async () => {
    extractForIsf.mockRejectedValue(new ExtractionRefused('TOO_MANY_PAGES', 'These documents have 40 pages together.'));
    const row = await start();
    await runExtraction(row.id);
    expect(await getExtraction(row.id, ORG)).toMatchObject({ status: 'failed', failure: 'TOO_MANY_PAGES' });
  });

  it('does not read the same extraction twice', async () => {
    const row = await start();
    await runExtraction(row.id);
    await runExtraction(row.id);
    expect(extractForIsf).toHaveBeenCalledTimes(1);
  });
});

describe('recordDecisions', () => {
  const decisions = [{ path: 'houseBol', action: 'accepted' as const }, { path: 'seller.name', action: 'rejected' as const }];

  it('records the decisions and attaches the files to the filing as documents', async () => {
    const row = await start();
    await runExtraction(row.id);
    const saved = (await recordDecisions(row.id, { orgId: ORG, userId: 'user-1' }, { filingId: 'filing-a', decisions }))!;
    expect(saved).toMatchObject({ filingId: 'filing-a', expiresAt: null, decisions });
    expect(saved.appliedAt).toBeInstanceOf(Date);
    expect(db.filingDocuments.map((d) => [d.filingId, d.fileName, d.documentType, d.uploadedById])).toEqual([
      ['filing-a', 'bill.pdf', 'bol', 'user-1'], ['filing-a', 'invoice.pdf', 'commercial_invoice', 'user-1'],
    ]);
    expect(saved.documents.every((d) => d.filingDocumentId)).toBe(true);
  });

  it('attaches each file once, however often it is called', async () => {
    const row = await start();
    await recordDecisions(row.id, { orgId: ORG, userId: 'user-1' }, { filingId: 'filing-a', decisions });
    await recordDecisions(row.id, { orgId: ORG, userId: 'user-1' }, { filingId: 'filing-a', decisions });
    expect(db.filingDocuments).toHaveLength(2);
  });

  it('records decisions without a filing and leaves the run to expire', async () => {
    const row = await start();
    const saved = (await recordDecisions(row.id, { orgId: ORG, userId: 'user-1' }, { decisions }))!;
    expect(saved.decisions).toEqual(decisions);
    expect(saved.appliedAt).toBeNull();
    expect(saved.expiresAt).toBeInstanceOf(Date);
    expect(db.filingDocuments).toEqual([]);
  });

  it('refuses another organization\'s extraction, and another organization\'s filing', async () => {
    const row = await start();
    expect(await recordDecisions(row.id, { orgId: OTHER, userId: 'user-9' }, { filingId: 'filing-b', decisions })).toBeNull();
    expect(await recordDecisions(row.id, { orgId: ORG, userId: 'user-1' }, { filingId: 'filing-b', decisions })).toBeNull();
    expect(db.filingDocuments).toEqual([]);
    expect((await getExtraction(row.id, ORG))!.decisions).toBeNull();
  });
});

describe('recordDecisions: a review stays with its filing', () => {
  it('refuses to move a run that was started from, or applied to, one filing onto another', async () => {
    db.filings.push({ id: 'filing-c', orgId: ORG });
    const fromDraft = await start({ filingId: 'filing-a' });
    expect(await recordDecisions(fromDraft.id, { orgId: ORG, userId: 'user-1' }, { filingId: 'filing-c', decisions: [] })).toBeNull();
    const applied = await start();
    await recordDecisions(applied.id, { orgId: ORG, userId: 'user-1' }, { filingId: 'filing-a', decisions: [] });
    expect(await recordDecisions(applied.id, { orgId: ORG, userId: 'user-1' }, { filingId: 'filing-c', decisions: [] })).toBeNull();
    expect(db.filingDocuments.every((d) => d.filingId === 'filing-a')).toBe(true);
    expect((await getExtraction(applied.id, ORG))!.filingId).toBe('filing-a');
  });

  it('takes later decisions for the same filing', async () => {
    const row = await start();
    await recordDecisions(row.id, { orgId: ORG, userId: 'user-1' }, { filingId: 'filing-a', decisions: [] });
    const again = await recordDecisions(row.id, { orgId: ORG, userId: 'user-1' }, { filingId: 'filing-a', decisions: [{ path: 'houseBol', action: 'accepted' }] });
    expect(again!.decisions).toEqual([{ path: 'houseBol', action: 'accepted' }]);
  });
});

describe('listExtractions', () => {
  const who = { orgId: ORG, userId: 'user-1' };
  const at = (row: Row, minutesAgo: number) => { db.extractions.find((e) => e.id === row.id)!.createdAt = new Date(Date.now() - minutesAgo * 60_000); };

  it('without a filing: the caller\'s own runs that were never applied, newest first', async () => {
    const old = await start(); at(old, 30);
    const recent = await start(); at(recent, 5);
    const someoneElses = await start({ userId: 'user-2' });
    const applied = await start();
    await recordDecisions(applied.id, who, { filingId: 'filing-a', decisions: [] });
    const failed = await start();
    db.extractions.find((e) => e.id === failed.id)!.status = 'failed';
    const listed = (await listExtractions(who)).map((e) => e.id);
    expect(listed).toEqual([recent.id, old.id]);
    expect(listed).not.toContain(someoneElses.id);
  });

  it('for a filing: that filing\'s runs, whoever started them, and no other filing\'s', async () => {
    db.filings.push({ id: 'filing-c', orgId: ORG });
    const mine = await start();
    await recordDecisions(mine.id, who, { filingId: 'filing-a', decisions: [] });
    const colleagues = await start({ userId: 'user-2', filingId: 'filing-a' });
    const other = await start({ filingId: 'filing-c' });
    const listed = (await listExtractions(who, 'filing-a')).map((e) => e.id);
    expect(listed.sort()).toEqual([mine.id, colleagues.id].sort());
    expect(listed).not.toContain(other.id);
  });

  it('never crosses organizations, even with the right filing id', async () => {
    const row = await start({ filingId: 'filing-a' });
    expect(await listExtractions({ orgId: OTHER, userId: 'user-1' }, 'filing-a')).toEqual([]);
    expect(await listExtractions({ orgId: OTHER, userId: 'user-1' })).toEqual([]);
    expect((await listExtractions(who, 'filing-a'))[0].id).toBe(row.id);
  });

  it('returns at most three', async () => {
    for (let i = 0; i < 5; i += 1) await start();
    expect(await listExtractions(who)).toHaveLength(3);
  });
});

describe('deleteExtraction', () => {
  it('deletes the run, its files and its page images', async () => {
    const row = await start();
    mkdirSync(path.dirname(pageImagePath(row.id, 'd', 1)), { recursive: true });
    writeFileSync(pageImagePath(row.id, 'd', 1), 'png');
    expect(await deleteExtraction(row.id, ORG)).toBe('deleted');
    expect(await getExtraction(row.id, ORG)).toBeNull();
    expect(existsSync(path.join(uploadsDir(), 'bill.bin'))).toBe(false);
    expect(existsSync(pageImagePath(row.id, 'd', 1))).toBe(false);
  });

  it('refuses a run that has been applied to a filing: it is that filing\'s record now', async () => {
    const row = await start();
    await recordDecisions(row.id, { orgId: ORG, userId: 'user-1' }, { filingId: 'filing-a', decisions: [] });
    expect(await deleteExtraction(row.id, ORG)).toBe('applied');
    expect(await getExtraction(row.id, ORG)).not.toBeNull();
    expect(existsSync(path.join(uploadsDir(), 'bill.bin'))).toBe(true);
    expect(db.filingDocuments).toHaveLength(2);
  });

  it.each(['deleted by hand', 'swept'])('applied to a filing just before it is %s: the files stay', async (how) => {
    const row = await start();
    db.extractions.find((e) => e.id === row.id)!.expiresAt = new Date(0);
    const { prisma } = await import('../../../config/database.js');
    const real = prisma.documentExtraction.deleteMany;
    const between = vi.spyOn(prisma.documentExtraction, 'deleteMany').mockImplementationOnce((async (q: never) => {
      await recordDecisions(row.id, { orgId: ORG, userId: 'user-1' }, { filingId: 'filing-a', decisions: [] });
      return real(q);
    }) as never);
    if (how === 'swept') await sweepExtractions(); else expect(await deleteExtraction(row.id, ORG)).toBe('applied');
    between.mockRestore();
    expect(db.filingDocuments).toHaveLength(2);
    expect(existsSync(path.join(uploadsDir(), 'bill.bin'))).toBe(true);
  });

  it('does nothing for another organization', async () => {
    const row = await start();
    expect(await deleteExtraction(row.id, OTHER)).toBe('not_found');
    expect(await getExtraction(row.id, ORG)).not.toBeNull();
    expect(existsSync(path.join(uploadsDir(), 'bill.bin'))).toBe(true);
  });
});

describe('sweepExtractions', () => {
  it('fails a read that has been running too long and leaves a recent one alone', async () => {
    const stuck = await start();
    const fresh = await start();
    db.extractions.find((e) => e.id === stuck.id)!.updatedAt = new Date(Date.now() - STUCK_AFTER_MS - 1000);
    expect(await sweepExtractions()).toMatchObject({ timedOut: 1 });
    expect(await getExtraction(stuck.id, ORG)).toMatchObject({ status: 'failed', failure: 'TIMED_OUT' });
    expect((await getExtraction(fresh.id, ORG))!.status).toBe('queued');
  });

  it('deletes expired runs that were never applied, with their files, and keeps applied ones', async () => {
    const unused = await createExtraction({ orgId: ORG, userId: 'user-1', filingType: 'ISF-10', files: [upload('old')] });
    const applied = await createExtraction({ orgId: ORG, userId: 'user-1', filingType: 'ISF-10', files: [upload('kept')] });
    await recordDecisions(applied.id, { orgId: ORG, userId: 'user-1' }, { filingId: 'filing-a', decisions: [] });
    const later = new Date(Date.now() + 8 * 86_400_000);
    expect(await sweepExtractions(later)).toMatchObject({ expired: 1 });
    expect(await getExtraction(unused.id, ORG)).toBeNull();
    expect(existsSync(path.join(uploadsDir(), 'old.bin'))).toBe(false);
    expect(await getExtraction(applied.id, ORG)).not.toBeNull();
    expect(existsSync(path.join(uploadsDir(), 'kept.bin'))).toBe(true);
  });
});

describe('usage limits', () => {
  const who = { userId: 'user-1', orgId: ORG };
  const spent = (over: Row = {}) => db.extractions.push({ id: `x${db.extractions.length}`, orgId: ORG, userId: 'user-1', status: 'ready', inputTokens: 100, createdAt: new Date(), ...over });

  it('allows one extraction at a time per user', async () => {
    const release = await reserve(who);
    await expect(reserve(who)).rejects.toMatchObject({ name: 'DocLimitError', scope: 'in_flight' });
    release();
    (await reserve(who))();
  });

  it('stops at the user\'s daily limit, counting only runs that reached the model', async () => {
    for (let i = 0; i < 20; i += 1) spent();
    await expect(reserve(who)).rejects.toMatchObject({ scope: 'user_daily' });
    // A refused run cost nothing and is not counted.
    db.extractions[0].inputTokens = 0;
    db.extractions[0].status = 'failed';
    (await reserve(who))();
  });

  it('stops at the organization\'s monthly limit, whoever used it', async () => {
    for (let i = 0; i < 100; i += 1) spent({ userId: `colleague-${i}` });
    const err = await reserve(who).catch((e) => e);
    expect(err).toBeInstanceOf(DocLimitError);
    expect(err.scope).toBe('org_monthly');
    // Another organization is unaffected.
    (await reserve({ userId: 'user-2', orgId: OTHER }))();
  });

  it('does not hold the user\'s slot after a refusal', async () => {
    for (let i = 0; i < 20; i += 1) spent();
    await expect(reserve(who)).rejects.toMatchObject({ scope: 'user_daily' });
    db.extractions.length = 0;
    (await reserve(who))();
  });

  it('reports what has been used', async () => {
    spent();
    spent({ userId: 'colleague' });
    spent({ status: 'queued', inputTokens: 0 });
    expect(await usageFor(who)).toMatchObject({ user: { used: 2, limit: 20, period: 'day' }, organization: { used: 3, limit: 100, period: 'month' } });
  });

  it('submitExtraction stores nothing when a limit is reached, and frees the slot when the read ends', async () => {
    for (let i = 0; i < 20; i += 1) spent();
    await expect(submitExtraction({ orgId: ORG, userId: 'user-1', filingType: 'ISF-10', files: [upload('x')] })).rejects.toBeInstanceOf(DocLimitError);
    expect(db.documents).toEqual([]);
    db.extractions.length = 0;
    const row = await submitExtraction({ orgId: ORG, userId: 'user-1', filingType: 'ISF-10', files: [upload('y')] });
    await vi.waitFor(async () => expect((await getExtraction(row.id, ORG))!.status).toBe('ready'));
    await vi.waitFor(async () => (await reserve(who))());
  });
});
