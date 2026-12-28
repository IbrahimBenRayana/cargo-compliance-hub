/** What a broker looked at before calling a client a U.S. importer of record (19 CFR 111.29(a)(2)): kept as it was, for its team only. */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serve } from '../../__dbtests__/http.js';
import { makeOrg } from '../../__dbtests__/fixtures.js';
import { prisma } from '../../config/database.js';
import { asDay, today } from '../../services/clients/powerDates.js';
import { uploadsDir } from '../../services/docExtraction/store.js';
import clients from '../clients.js';

let api: Awaited<ReturnType<typeof serve>>;
beforeAll(async () => { api = await serve({ '/api/v1/clients': clients }); });
const orgs: string[] = [];
afterAll(async () => {
  await api.stop();
  for (const { storagePath } of await prisma.document.findMany({ where: { orgId: { in: orgs } }, select: { storagePath: true } })) fs.rmSync(path.join(uploadsDir(), storagePath), { force: true });
  await prisma.$disconnect();
});

const day = (n: number) => asDay(new Date(today().getTime() + n * 86_400_000));
const CHECK = { checkedOn: day(-10), checkedBy: 'Ann Broker', result: 'QUALIFIES', basis: 'OWNERSHIP', records: ['FORMATION', 'OWNERSHIP'], otherRecords: null, note: null, nextCheckOn: null };
const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n');
const pdf = (name = 'charter.pdf') => { const f = new FormData(); f.append('file', new Blob([new Uint8Array(PDF)], { type: 'application/pdf' }), name); return f; };

async function broker(role = 'operator') {
  const { org } = await makeOrg();
  orgs.push(org.id);
  const user = (as: string) => prisma.user.create({ data: { orgId: org.id, role: as, email: `${as}-${randomUUID()}@example.test`, passwordHash: 'x', firstName: as, lastName: 'Test' } });
  const me = await user(role);
  const client = await prisma.client.create({ data: { orgId: org.id, name: 'Acme Imports', legalForm: 'LLC' } });
  const call = (method: string, p = '', body?: unknown, as = me.id) => api.call(as, method, `/api/v1/clients/${client.id}/checks${p}`, body);
  const add = async (over: object = {}) => {
    const res = await call('POST', '', { id: randomUUID(), check: { ...CHECK, ...over } });
    expect(res.status, res.text).toBe(201);
    return res.body.check;
  };
  return { orgId: org.id, me: me.id, user, client, call, add };
}

describe('a check', () => {
  it('keeps who checked, when, what they looked at and what they found, and until when to keep it', async () => {
    const b = await broker();
    const check = await b.add({ checkedOn: '2026-12-01', checkedBy: ' Ann Broker ', records: ['OWNERSHIP', 'OTHER', 'FORMATION', 'OWNERSHIP'], otherRecords: ' Site visit ', note: ' Fine ' });
    const kept = { checkedOn: '2026-12-01', checkedBy: 'Ann Broker', result: 'QUALIFIES', basis: 'OWNERSHIP', records: ['FORMATION', 'OWNERSHIP', 'OTHER'], otherRecords: 'Site visit', note: 'Fine', nextCheckOn: null, keepUntil: '2031-12-01', status: 'qualifies', version: 1, files: [] };
    expect(check).toMatchObject(kept);
    expect((await b.call('GET')).body.checks).toMatchObject([kept]);
    expect(await prisma.auditLog.findMany({ where: { orgId: b.orgId } })).toMatchObject([{ action: 'importer_check.added', entityId: check.id, userId: b.me, newValue: { clientId: b.client.id, result: 'QUALIFIES', checkedOn: '2026-12-01' } }]);
  });

  it('one on February 29 is kept five full years', async () => {
    const b = await broker();
    expect(await b.add({ checkedOn: '2024-02-29' })).toMatchObject({ keepUntil: '2029-03-01' });
  });

  it.each([
    [{ checkedOn: null }, 'checkedOn'], [{ checkedOn: day(1) }, 'checkedOn'], [{ checkedOn: '0206-01-01' }, 'checkedOn'], [{ checkedBy: ' ' }, 'checkedBy'], [{ result: '' }, 'result'],
    [{ basis: '' }, 'basis'], [{ basis: 'MAYBE' }, 'basis'], [{ records: [] }, 'records'], [{ records: ['GUESS'] }, 'records.0'], [{ records: undefined }, 'records'], [{ records: ['OTHER'] }, 'otherRecords'],
    [{ nextCheckOn: CHECK.checkedOn }, 'nextCheckOn'], [{ nextCheckOn: '2027-02-30' }, 'nextCheckOn'],
  ])('says which field is wrong: %j', async (over: object, field: string) => {
    const b = await broker();
    expect(await b.call('POST', '', { id: randomUUID(), check: { ...CHECK, ...over } })).toMatchObject({ status: 422, body: { issues: [{ field: `check.${field}`, message: expect.stringMatching(/^[A-Z][a-z ].*\.$/) }] } });
    expect(await prisma.clientImporterCheck.count({ where: { orgId: b.orgId } })).toBe(0);
  });

  it('says everything that is missing at once', async () => {
    const b = await broker();
    const fields = async (check: object) => (await b.call('POST', '', { id: randomUUID(), check })).body.issues.map((i: { field: string }) => i.field.replace('check.', '')).sort();
    expect(await fields({ checkedOn: '', checkedBy: '', result: '', basis: '', records: [] })).toEqual(['checkedBy', 'checkedOn', 'records', 'result']);
    expect(await fields({ checkedOn: '', checkedBy: 'Ann', result: 'QUALIFIES', basis: '', records: [] })).toEqual(['basis', 'checkedOn', 'records']);
    expect((await b.call('POST', '', { id: randomUUID(), check: { ...CHECK, note: 'x'.repeat(2001) } })).body.issues).toEqual([{ field: 'check.note', message: 'Use 2,000 characters or fewer.' }]);
  });

  it('one that did not work out needs no basis and no records, and says why', async () => {
    const b = await broker();
    expect((await b.call('POST', '', { id: randomUUID(), check: { ...CHECK, result: 'NOT_PROVEN', records: [] } })).body.issues).toMatchObject([{ field: 'check.note' }]);
    // A basis left over from before the answer was changed says nothing any more.
    expect(await b.add({ result: 'NOT_PROVEN', records: [], note: 'Would not send its share ledger' })).toMatchObject({ status: 'not_proven', basis: null, records: [] });
  });

  it('is due again on the day somebody set, not before', async () => {
    const b = await broker();
    expect(await b.add({ nextCheckOn: day(1) })).toMatchObject({ status: 'qualifies' });
    expect(await b.add({ nextCheckOn: day(0) })).toMatchObject({ status: 'due' });
    expect(await b.add({ nextCheckOn: day(0), result: 'NOT_PROVEN', note: 'x' })).toMatchObject({ status: 'not_proven' });
  });

  it('the latest check comes first, by its own date', async () => {
    const b = await broker();
    await b.add({ checkedOn: day(-3), checkedBy: 'Latest' });
    await b.add({ checkedOn: day(-30), checkedBy: 'Typed in later' });
    expect((await b.call('GET')).body.checks.map((c: { checkedBy: string }) => c.checkedBy)).toEqual(['Latest', 'Typed in later']);
  });
});

describe('correcting one', () => {
  it('the history shows what it said before', async () => {
    const b = await broker();
    const c = await b.add();
    expect(await b.call('PUT', `/${c.id}`, { version: 1, check: { ...CHECK, basis: 'PROPERTY', records: ['PROPERTY'] } })).toMatchObject({ status: 200, body: { check: { version: 2, basis: 'PROPERTY' } } });
    expect(await prisma.auditLog.findFirst({ where: { orgId: b.orgId, action: 'importer_check.updated' } })).toMatchObject({ newValue: { changed: ['basis', 'records'], basis: 'PROPERTY', was: { basis: 'OWNERSHIP', records: ['FORMATION', 'OWNERSHIP'] } } });
    // The same again changes nothing, on an old page it is refused.
    expect(await b.call('PUT', `/${c.id}`, { version: 2, check: { ...CHECK, basis: 'PROPERTY', records: ['PROPERTY'] } })).toMatchObject({ body: { check: { version: 2 } } });
    expect((await b.call('PUT', `/${c.id}`, { version: 1, check: CHECK })).status).toBe(409);
  });

  it('a note that is replaced stays in the history, without a Social Security number', async () => {
    const b = await broker();
    const c = await b.add({ note: 'Owner 123-45-6789 is not a citizen' });
    expect(c.correctedOn).toBeNull();
    const after = await b.call('PUT', `/${c.id}`, { version: 1, check: { ...CHECK, note: 'Waiting' } });
    expect(after.body.check).toMatchObject({ note: 'Waiting', correctedOn: day(0) });
    const { newValue } = await prisma.auditLog.findFirstOrThrow({ where: { orgId: b.orgId, action: 'importer_check.updated' } });
    expect(newValue).toMatchObject({ changed: ['note'], was: { note: 'Owner ***-**-6789 is not a citizen' } });
  });

  it('changed after its answer got lost, it is one check that says the last thing typed', async () => {
    const b = await broker();
    const by = { id: randomUUID(), editor: randomUUID() };
    await b.call('POST', '', { ...by, check: CHECK });
    expect((await b.call('POST', '', { ...by, check: { ...CHECK, note: 'More' } })).status).toBe(200);
    expect((await b.call('GET')).body.checks).toMatchObject([{ note: 'More' }]);
  });

  it('sent again after a lost answer, it is added once', async () => {
    const b = await broker();
    const sent = { id: randomUUID(), editor: randomUUID(), check: CHECK };
    expect((await Promise.all([b.call('POST', '', sent), b.call('POST', '', sent)])).map((a) => a.status).sort()).toEqual([200, 201]);
    expect((await b.call('GET')).body.checks).toHaveLength(1);
  });
});

describe('its files, and who sees what', () => {
  it('a file is kept with the check and comes back as it was', async () => {
    const b = await broker();
    const c = await b.add();
    const res = await b.call('POST', `/${c.id}/files`, pdf());
    expect(res).toMatchObject({ status: 201, body: { check: { files: [{ fileName: 'charter.pdf', size: PDF.length }] } } });
    expect(await prisma.document.findFirst({ where: { orgId: b.orgId } })).toMatchObject({ documentType: 'importer_check', uploadedById: b.me });
    const down = await b.call('GET', `/${c.id}/files/${res.body.check.files[0].id}`);
    expect(down).toMatchObject({ status: 200, text: PDF.toString() });
    // A Social Security number in a file's name is seen by nobody.
    const second = await b.add();
    const named = await b.call('POST', `/${second.id}/files`, pdf('Jane 123-45-6789 passport.pdf'));
    expect(named.body.check.files).toMatchObject([{ fileName: 'Jane ***-**-6789 passport.pdf' }]);
    expect(JSON.stringify(await prisma.auditLog.findMany({ where: { orgId: b.orgId } }))).not.toContain('123-45');
    // It is this record's file, not any record's.
    const other = await b.add();
    expect((await b.call('GET', `/${other.id}/files/${res.body.check.files[0].id}`)).status).toBe(404);
  });

  it('a viewer reads and downloads nothing, an operator does not remove, and a removed one is hidden and kept', async () => {
    const b = await broker();
    const c = await b.add();
    const file = (await b.call('POST', `/${c.id}/files`, pdf())).body.check.files[0].id;
    const [viewer, admin] = [(await b.user('viewer')).id, (await b.user('admin')).id];
    expect((await b.call('GET', '', undefined, viewer)).body.checks).toHaveLength(1);
    expect((await b.call('GET', `/${c.id}/files/${file}`, undefined, viewer)).status).toBe(403);
    expect((await b.call('POST', '', { id: randomUUID(), check: CHECK }, viewer)).status).toBe(403);
    expect((await b.call('PUT', `/${c.id}`, { version: 1, check: CHECK }, viewer)).status).toBe(403);
    expect((await b.call('DELETE', `/${c.id}`)).status).toBe(403);
    expect((await b.call('DELETE', `/${c.id}/files/${file}`)).status).toBe(403);
    expect((await b.call('DELETE', `/${c.id}`, undefined, admin)).status).toBe(200);
    expect((await b.call('GET')).body.checks).toEqual([]);
    expect((await b.call('GET', `/${c.id}/files/${file}`)).status).toBe(404);
    expect(await prisma.auditLog.findFirst({ where: { orgId: b.orgId, action: 'importer_check.removed' } })).toMatchObject({ entityId: c.id, userId: admin, newValue: { files: ['charter.pdf'] } });
    expect(await prisma.clientImporterCheck.findUnique({ where: { id: c.id } })).toMatchObject({ checkedBy: 'Ann Broker', deletedAt: expect.any(Date) });
    expect(fs.existsSync(path.join(uploadsDir(), (await prisma.document.findUniqueOrThrow({ where: { id: file } })).storagePath))).toBe(true);
  });

  it('another company finds none of it', async () => {
    const b = await broker();
    const c = await b.add();
    const file = (await b.call('POST', `/${c.id}/files`, pdf())).body.check.files[0].id;
    const { me: stranger } = await broker('admin');
    for (const [method, p, body] of [['GET', ''], ['POST', '', { id: randomUUID(), check: CHECK }], ['POST', '', { id: c.id, check: CHECK }], ['PUT', `/${c.id}`, { version: 1, check: CHECK }], ['DELETE', `/${c.id}`], ['GET', `/${c.id}/files/${file}`], ['DELETE', `/${c.id}/files/${file}`]] as const) {
      expect((await b.call(method, p, body, stranger)).status, `${method} ${p}`).toBe(404);
    }
    expect((await b.call('POST', `/${c.id}/files`, pdf(), stranger)).status).toBe(404);
    expect((await b.call('GET')).body.checks).toMatchObject([{ version: 1, files: [{ id: file }] }]);
  });
});
