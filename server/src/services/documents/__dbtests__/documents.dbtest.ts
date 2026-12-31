/** ISF documents show up as documents, whoever writes them, and their files are checked. */
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import { prisma } from '../../../config/database.js';
import { makeIsf, makeOrg } from '../../../__dbtests__/fixtures.js';

const tellStaff = vi.hoisted(() => vi.fn());
vi.mock('../../cbp/failingMessages.js', async (orig) => ({ ...(await orig<object>()), tellStaff }));
const { checkFilesAgain, checkNewFiles } = await import('../fileCheck.js');

const uploads = fs.mkdtempSync(path.join(os.tmpdir(), 'mcl-docs-'));
let org: Awaited<ReturnType<typeof makeOrg>>;
beforeAll(async () => { org = await makeOrg(); });
afterAll(async () => { fs.rmSync(uploads, { recursive: true }); await prisma.$disconnect(); });

async function attach(filingId: string, over: Record<string, unknown> = {}) {
  return prisma.filingDocument.create({ data: { filingId, uploadedById: org.user.id, fileName: 'invoice.pdf', fileType: 'application/pdf', fileSizeBytes: 7, storagePath: `${randomUUID()}.pdf`, documentType: 'commercial_invoice', ...over } });
}
const stored = (id: string) => prisma.document.findUnique({ where: { id }, include: { links: true } });

describe('an ISF document', () => {
  it('is a document with the same id, linked to its ISF', async () => {
    const isf = await makeIsf(org.org.id, org.user.id);
    const { id, storagePath, createdAt } = await attach(isf.id);
    expect(await stored(id)).toMatchObject({
      orgId: org.org.id, fileName: 'invoice.pdf', fileType: 'application/pdf', fileSizeBytes: 7, storagePath, documentType: 'commercial_invoice',
      uploadedById: org.user.id, deletedAt: null, createdAt, links: [{ entityType: 'filing', entityId: isf.id }],
    });
  });

  it('deleted there is deleted here, and keeps its checksum', async () => {
    const isf = await makeIsf(org.org.id, org.user.id);
    const { id } = await attach(isf.id);
    await prisma.document.update({ where: { id }, data: { sha256: 'abc' } });
    await prisma.filingDocument.update({ where: { id }, data: { deletedAt: new Date(), deletedById: org.user.id } });
    expect(await stored(id)).toMatchObject({ deletedAt: expect.any(Date), deletedById: org.user.id, sha256: 'abc', links: [{ entityId: isf.id }] });
  });

  it('outlives a deleted draft, as a deleted document', async () => {
    const isf = await makeIsf(org.org.id, org.user.id);
    const { id } = await attach(isf.id);
    await prisma.filing.delete({ where: { id: isf.id } });
    expect(await stored(id)).toMatchObject({ deletedAt: expect.any(Date) });
  });
});

it('the documents that were there before the change are copied', async () => {
  const isf = await makeIsf(org.org.id, org.user.id);
  const [kept, deleted] = [await attach(isf.id), await attach(isf.id, { deletedAt: new Date(), deletedById: org.user.id })];
  const before = [await stored(kept.id), await stored(deleted.id)];
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    // Undo the migration and run it again over what is there, without keeping any of it.
    await db.query('BEGIN');
    await db.query('DROP TABLE dis_submissions; DROP TRIGGER filing_documents_mirror ON filing_documents; DROP FUNCTION mirror_filing_document; DROP TABLE document_links; DROP TABLE documents');
    await db.query(fs.readFileSync('prisma/migrations/zy_documents/migration.sql', 'utf8'));
    const count = async (table: string) => Number((await db.query(`SELECT count(*) FROM ${table}`)).rows[0].count);
    expect(await count('documents')).toBe(await count('filing_documents'));
    expect(await count('document_links')).toBe(await count('filing_documents'));
    const { rows } = await db.query('SELECT d.*, l.entity_id FROM documents d JOIN document_links l ON l.document_id = d.id WHERE d.id = ANY($1) ORDER BY d.created_at', [[kept.id, deleted.id]]);
    expect(rows).toMatchObject(before.map((d) => ({ id: d!.id, org_id: d!.orgId, storage_path: d!.storagePath, deleted_at: d!.deletedAt, deleted_by: d!.deletedById, created_at: d!.createdAt, entity_id: isf.id })));
  } finally {
    await db.query('ROLLBACK');
    await db.end();
  }
});

it('the file check keeps a checksum, and notes a file that is missing or was cut off', async () => {
  const isf = await makeIsf(org.org.id, org.user.id);
  const [good, cut, missing] = [await attach(isf.id), await attach(isf.id), await attach(isf.id)];
  fs.writeFileSync(path.join(uploads, good.storagePath), 'invoice');
  fs.writeFileSync(path.join(uploads, cut.storagePath), 'inv');
  await checkNewFiles(uploads);
  expect(await stored(good.id)).toMatchObject({ sha256: createHash('sha256').update('invoice').digest('hex'), fileProblem: null });
  expect(await stored(cut.id)).toMatchObject({ sha256: null, fileProblem: 'size' });
  expect(await stored(missing.id)).toMatchObject({ sha256: null, fileProblem: 'missing' });
  expect(await checkNewFiles(uploads)).toEqual({ checked: 0, problems: 0 });
});

describe('each night', () => {
  const DAY = 86_400_000;
  const NOW = new Date('2027-01-10T05:40:00Z');
  const again = (days = 0) => checkFilesAgain(uploads, new Date(NOW.getTime() + days * DAY));
  const write = (storagePath: string, text: string) => fs.writeFileSync(path.join(uploads, storagePath), text);
  const lines = () => tellStaff.mock.calls.flatMap((c) => c[2] as string[]);
  const file = async (text = 'invoice') => {
    const isf = await makeIsf(org.org.id, org.user.id);
    const d = await attach(isf.id);
    write(d.storagePath, text);
    await checkNewFiles(uploads);
    return d;
  };
  beforeEach(async () => {
    tellStaff.mockReset().mockResolvedValue(true);
    // Only the files of the test itself.
    await prisma.document.deleteMany();
  });

  it('a good file is read again after 25 days, not before', async () => {
    const { id } = await file();
    expect(await again()).toEqual({ checked: 1, problems: 0 });
    expect(await stored(id)).toMatchObject({ checkedAt: NOW, fileProblem: null });
    expect(await again(24)).toEqual({ checked: 0, problems: 0 });
    expect(await again(26)).toEqual({ checked: 1, problems: 0 });
    expect(tellStaff).not.toHaveBeenCalled();
  });

  it('one that was changed without changing its size, and one that is gone, are told once a month', async () => {
    const [changed, gone] = [await file(), await file()];
    write(changed.storagePath, 'invoicX');
    fs.rmSync(path.join(uploads, gone.storagePath));
    expect(await again()).toEqual({ checked: 2, problems: 2 });
    expect(lines().sort()).toEqual([`changed: document ${changed.id}, organization ${org.org.id}`, `missing: document ${gone.id}, organization ${org.org.id}`]);
    expect(await again(1)).toEqual({ checked: 2, problems: 2 });
    expect(tellStaff).toHaveBeenCalledTimes(1);
    await again(26);
    expect(tellStaff).toHaveBeenCalledTimes(2);
  });

  it('one that was put back is good again the next night', async () => {
    const { id, storagePath } = await file();
    fs.rmSync(path.join(uploads, storagePath));
    await again();
    write(storagePath, 'invoice');
    expect(await again(1)).toEqual({ checked: 1, problems: 0 });
    expect(await stored(id)).toMatchObject({ fileProblem: null });
  });

  it('a problem found right after the upload is told as well, and told again when the email failed', async () => {
    const isf = await makeIsf(org.org.id, org.user.id);
    await attach(isf.id);
    await checkNewFiles(uploads);
    tellStaff.mockResolvedValueOnce(false);
    await expect(again()).rejects.toThrow('could not be told');
    await again(1);
    expect(tellStaff).toHaveBeenCalledTimes(2);
  });

  it('a file that cannot be read is told, and the others are read all the same', async () => {
    const [bad, good] = [await file(), await file()];
    fs.rmSync(path.join(uploads, bad.storagePath));
    fs.mkdirSync(path.join(uploads, bad.storagePath));
    expect(await again()).toEqual({ checked: 2, problems: 1 });
    expect(lines()).toEqual([`unreadable: document ${bad.id}, organization ${org.org.id}`]);
    expect(await stored(good.id)).toMatchObject({ checkedAt: NOW, fileProblem: null });
    fs.rmdirSync(path.join(uploads, bad.storagePath));
  });
});
