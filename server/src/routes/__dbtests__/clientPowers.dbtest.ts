/** Powers of attorney: valid for as long as the rules say, never erased, and seen only by those who may. */
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serve } from '../../__dbtests__/http.js';
import { makeOrg } from '../../__dbtests__/fixtures.js';
import { env } from '../../config/env.js';
import { prisma } from '../../config/database.js';
import { asDay, today } from '../../services/clients/powerDates.js';
import { remindOfPowers } from '../../services/clients/powerReminders.js';
import { uploadsDir } from '../../services/docExtraction/store.js';
import clients from '../clients.js';

let api: Awaited<ReturnType<typeof serve>>;
let before: Set<string>;
const stored = () => (fs.existsSync(uploadsDir()) ? fs.readdirSync(uploadsDir()) : []);
beforeAll(async () => { before = new Set(stored()); api = await serve({ '/api/v1/clients': clients }); });
afterAll(async () => {
  await api.stop();
  // Only what these tests stored.
  const ours = await prisma.document.findMany({ where: { documentType: { in: ['power_of_attorney', 'poa_revocation'] } }, select: { storagePath: true } });
  for (const { storagePath } of ours) if (!before.has(storagePath)) fs.rmSync(path.join(uploadsDir(), storagePath), { force: true });
  await prisma.$disconnect();
});

const day = (n: number) => asDay(new Date(today().getTime() + n * 86_400_000));
const yearsAgo = (n: number, days = 0) => { const d = today(); d.setUTCFullYear(d.getUTCFullYear() - n); return asDay(new Date(d.getTime() + days * 86_400_000)); };

async function broker(role = 'operator', legalForm: string | null = 'LLC') {
  const { org, user: maker } = await makeOrg();
  await prisma.user.update({ where: { id: maker.id }, data: { isActive: false } });
  const user = (as: string) => prisma.user.create({ data: { orgId: org.id, role: as, email: `${as}-${randomUUID()}@example.test`, passwordHash: 'x', firstName: as, lastName: 'Test' } });
  const me = await user(role);
  const client = await prisma.client.create({ data: { orgId: org.id, name: 'Acme Imports', legalForm } });
  const call = (method: string, p: string, body?: unknown, as = me.id) => api.call(as, method, `/api/v1/clients/${client.id}/powers${p}`, body);
  const add = async (over: object = {}) => {
    const res = await call('POST', '', { id: randomUUID(), power: { ...POWER, ...over } });
    expect(res.status, res.text).toBe(201);
    return res.body.power;
  };
  return { orgId: org.id, me: me.id, user, client, call, add };
}
const POWER = { kind: 'GENERAL', signerName: 'Ann Owner', signerTitle: 'President', signedOn: '2025-03-01', expiresOn: null };
const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const form = (bytes: Buffer, name = 'poa.pdf', type = 'application/pdf', revocation = false) => { const f = new FormData(); if (revocation) f.append('revocation', 'yes'); f.append('file', new Blob([new Uint8Array(bytes)], { type }), name); return f; };

describe('adding one', () => {
  it('keeps what was entered and shows it is valid', async () => {
    const b = await broker();
    const power = await b.add({ kind: 'LIMITED', scope: ' Port of Houston only ', signerName: ' Ann Owner ' });
    const kept = { kind: 'LIMITED', scope: 'Port of Houston only', signerName: 'Ann Owner', signerTitle: 'President', signedOn: '2025-03-01', expiresOn: null, status: 'valid', lastDay: null, twoYearLimit: false, version: 1, files: [] };
    expect(power).toMatchObject(kept);
    expect((await b.call('GET', '')).body.powers).toMatchObject([kept]);
    expect(await prisma.auditLog.findMany({ where: { orgId: b.orgId } })).toMatchObject([{ action: 'power_of_attorney.added', entityId: power.id, userId: b.me }]);
  });

  it.each([
    [{ signerName: ' ' }, 'signerName'], [{ signedOn: undefined }, 'signedOn'], [{ signedOn: null }, 'signedOn'], [{ signedOn: '' }, 'signedOn'], [{ signedOn: day(1) }, 'signedOn'], [{ signedOn: '0205-01-01' }, 'signedOn'],
    [{ expiresOn: '2025-02-28' }, 'expiresOn'], [{ expiresOn: '2026-02-30' }, 'expiresOn', 'Enter a date.'], [{ expiresOn: '12027-01-01' }, 'expiresOn', 'Enter a date.'], [{ kind: 'LIMITED' }, 'scope'], [{ kind: 'OTHER' }, 'kind'],
  ])('says which field is wrong: %j', async (over: object, field: string, message: unknown = expect.any(String)) => {
    const b = await broker();
    const res = await b.call('POST', '', { id: randomUUID(), power: { ...POWER, ...over } });
    expect(res).toMatchObject({ status: 422, body: { issues: [{ field: `power.${field}`, message }] } });
    expect(await prisma.clientPowerOfAttorney.count({ where: { orgId: b.orgId } })).toBe(0);
  });

  it('sent again after a lost answer, it is added once', async () => {
    const b = await broker();
    const sent = { id: randomUUID(), editor: randomUUID(), power: POWER };
    const answers = await Promise.all([b.call('POST', '', sent), b.call('POST', '', sent)]);
    expect(answers.map((a) => a.status).sort()).toEqual([200, 201]);
    expect((await b.call('GET', '')).body.powers).toHaveLength(1);
  });
});

describe('how long it lasts', () => {
  it('one from a partnership ends two years after it was signed, whatever later date was typed', async () => {
    const b = await broker('operator', 'PARTNERSHIP');
    expect(await b.add({ signedOn: yearsAgo(2, -1), expiresOn: day(900) })).toMatchObject({ status: 'expired', lastDay: day(-1), twoYearLimit: true });
    expect(await b.add({ signedOn: yearsAgo(2) })).toMatchObject({ status: 'ending', lastDay: day(0), twoYearLimit: true });
    expect(await b.add({ signedOn: day(-1) })).toMatchObject({ status: 'valid', twoYearLimit: true });
    expect(await b.add({ signedOn: day(-1), expiresOn: day(90) })).toMatchObject({ status: 'valid', lastDay: day(90), twoYearLimit: false });
  });

  it('one over two years old is unsure while nobody said whether the client is a partnership', async () => {
    const b = await broker('operator', null);
    expect(await b.add({ signedOn: yearsAgo(2, -1) })).toMatchObject({ status: 'unsure', lastDay: null });
    expect(await b.add({ signedOn: yearsAgo(2) })).toMatchObject({ status: 'valid' });
    expect(await b.add({ signedOn: '2001-01-01', expiresOn: day(-1) })).toMatchObject({ status: 'expired' });
  });

  it.each(['LLC', 'CORPORATION'])('any other (%s) ends only on a date the document states', async (legalForm) => {
    const b = await broker('operator', legalForm);
    expect(await b.add({ signedOn: '2001-01-01' })).toMatchObject({ status: 'valid', lastDay: null });
    expect(await b.add({ expiresOn: day(-1) })).toMatchObject({ status: 'expired' });
    expect(await b.add({ expiresOn: day(0) })).toMatchObject({ status: 'ending' });
    expect(await b.add({ expiresOn: day(61) })).toMatchObject({ status: 'valid' });
    // Those in force first.
    expect((await b.call('GET', '')).body.powers.map((p: { status: string }) => p.status).at(-1)).toBe('expired');
  });

  it('follows the client when its legal form is corrected', async () => {
    const b = await broker();
    await b.add({ signedOn: '2020-01-01' });
    await prisma.client.update({ where: { id: b.client.id }, data: { legalForm: 'PARTNERSHIP' } });
    expect((await b.call('GET', '')).body.powers).toMatchObject([{ status: 'expired', lastDay: '2022-01-01' }]);
  });
});

describe('changing one', () => {
  it('saves a correction, and refuses one made on an older copy', async () => {
    const b = await broker();
    const p = await b.add();
    const change = (version: number, over: object) => b.call('PUT', `/${p.id}`, { version, editor: randomUUID(), power: { ...POWER, ...over } });
    expect(await change(1, { signerName: 'Bob Owner' })).toMatchObject({ status: 200, body: { power: { signerName: 'Bob Owner', version: 2 } } });
    expect(await change(1, { signerName: 'Cy Owner' })).toMatchObject({ status: 409, body: { code: 'STALE_VERSION' } });
    // Nothing changed: no new version, nothing in the history.
    expect(await change(2, { signerName: 'Bob Owner' })).toMatchObject({ status: 200, body: { power: { version: 2 } } });
    expect(await prisma.auditLog.findMany({ where: { orgId: b.orgId, action: 'power_of_attorney.updated' } })).toMatchObject([{ newValue: { changed: ['signerName'], was: { signerName: 'Ann Owner' } } }]);
  });

  it('only an admin or owner revokes, and what was revoked stays as it was', async () => {
    const b = await broker();
    const p = await b.add();
    const revoke = { version: 1, revokedOn: day(-1), note: 'New broker' };
    expect((await b.call('POST', `/${p.id}/revoke`, revoke)).status).toBe(403);
    const admin = (await b.user('admin')).id;
    expect(await b.call('POST', `/${p.id}/revoke`, { ...revoke, revokedOn: day(1) }, admin)).toMatchObject({ status: 422 });
    expect(await b.call('POST', `/${p.id}/revoke`, { ...revoke, revokedOn: '2025-02-01' }, admin)).toMatchObject({ status: 422, body: { issues: [{ field: 'revokedOn' }] } });
    expect(await b.call('POST', `/${p.id}/revoke`, { ...revoke, version: 9 }, admin)).toMatchObject({ status: 409, body: { code: 'STALE_VERSION' } });
    const done = await b.call('POST', `/${p.id}/revoke`, revoke, admin);
    expect(done).toMatchObject({ status: 200, body: { power: { status: 'revoked', revokedOn: day(-1), revokedNote: 'New broker', version: 2 } } });
    // Sent again: the same answer, once in the history.
    expect((await b.call('POST', `/${p.id}/revoke`, revoke, admin)).status).toBe(200);
    expect(await prisma.auditLog.count({ where: { orgId: b.orgId, action: 'power_of_attorney.revoked' } })).toBe(1);
    expect(await b.call('POST', `/${p.id}/revoke`, { ...revoke, version: 2, revokedOn: day(0) }, admin)).toMatchObject({ status: 409, body: { code: 'REVOKED' } });
    expect(await b.call('PUT', `/${p.id}`, { version: 2, power: { ...POWER, signerName: 'X' } }, admin)).toMatchObject({ status: 409, body: { code: 'REVOKED' } });
    // The letter that revoked it is kept with it.
    await b.call('POST', `/${p.id}/files`, form(PDF, 'letter.pdf', undefined, true));
    // The signed one, added late, is not a letter.
    expect((await b.call('POST', `/${p.id}/files`, form(PNG, 'signed.png', 'image/png'))).body.power.files).toMatchObject([{ fileName: 'letter.pdf', revocation: true }, { fileName: 'signed.png', revocation: false }]);
    // Somebody else's note is not dropped in silence.
    expect(await b.call('POST', `/${p.id}/revoke`, { ...revoke, note: 'Other' }, admin)).toMatchObject({ status: 409, body: { code: 'REVOKED' } });
  });

  it('removed by mistake or not, it and its files are hidden and kept', async () => {
    const b = await broker('admin');
    const p = await b.add();
    const file = (await b.call('POST', `/${p.id}/files`, form(PDF))).body.power.files[0];
    expect((await b.call('DELETE', `/${p.id}`, undefined, (await b.user('operator')).id)).status).toBe(403);
    expect((await b.call('DELETE', `/${p.id}`)).status).toBe(200);
    expect((await b.call('GET', '')).body.powers).toEqual([]);
    expect((await b.call('GET', `/${p.id}/files/${file.id}`)).status).toBe(404);
    expect((await b.call('PUT', `/${p.id}`, { version: 1, power: POWER })).status).toBe(404);
    expect(await prisma.clientPowerOfAttorney.findUnique({ where: { id: p.id } })).toMatchObject({ deletedAt: expect.any(Date) });
    const doc = await prisma.document.findUniqueOrThrow({ where: { id: file.id }, include: { links: true } });
    expect(doc).toMatchObject({ deletedAt: expect.any(Date), deletedById: b.me, links: [{ entityId: p.id }] });
    expect(fs.readFileSync(path.join(uploadsDir(), doc.storagePath))).toEqual(PDF);
  });
});

describe('its files', () => {
  it('gives back exactly what was added, as a download', async () => {
    const b = await broker();
    const p = await b.add();
    const res = await b.call('POST', `/${p.id}/files`, form(PDF, 'Vollmacht für Acme.pdf'));
    expect(res).toMatchObject({ status: 201, body: { power: { files: [{ fileName: 'Vollmacht für Acme.pdf', size: PDF.length, revocation: false }] } } });
    const got = await b.call('GET', `/${p.id}/files/${res.body.power.files[0].id}`);
    expect(got).toMatchObject({ status: 200, text: PDF.toString() });
    expect(got.headers.get('content-type')).toBe('application/octet-stream');
    expect(got.headers.get('content-disposition')).toMatch(/^attachment; /);
    expect(got.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await prisma.document.findFirstOrThrow({ where: { orgId: b.orgId } })).toMatchObject({ sha256: createHash('sha256').update(PDF).digest('hex'), uploadedById: b.me });
  });

  it('a very long name with an emoji at the cut still downloads', async () => {
    const b = await broker();
    const p = await b.add();
    const res = await b.call('POST', `/${p.id}/files`, form(PDF, `${'a'.repeat(9)}📄${'b'.repeat(250)}.pdf`));
    expect(res.status).toBe(201);
    expect((await b.call('GET', `/${p.id}/files/${res.body.power.files[0].id}`)).status).toBe(200);
  });

  it('refuses what is not a PDF or picture, too large or missing, and leaves nothing behind', async () => {
    const b = await broker();
    const p = await b.add();
    const had = stored().length;
    const refused = async (status: number, body?: FormData) => expect((await b.call('POST', `/${p.id}/files`, body)).status).toBe(status);
    await refused(400, form(Buffer.from('<script>alert(1)</script>')));
    await refused(400, form(PDF, 'poa.html', 'text/html'));
    await refused(400, form(Buffer.from('GIF89a..........................'), 'a.png', 'image/png'));
    await refused(413, form(Buffer.concat([PDF, Buffer.alloc(10 * 1024 * 1024)])));
    await refused(400, new FormData());
    await expect.poll(() => stored().length).toBe(had);
    expect(await prisma.document.count({ where: { orgId: b.orgId } })).toBe(0);
  });

  it('the same file twice is kept once', async () => {
    const b = await broker();
    const p = await b.add();
    const had = stored().length;
    const [x, y] = await Promise.all([b.call('POST', `/${p.id}/files`, form(PNG, 'a.png', 'image/png')), b.call('POST', `/${p.id}/files`, form(PNG, 'a.png', 'image/png'))]);
    expect([x.status, y.status].sort()).toEqual([200, 201]);
    expect((await b.call('GET', '')).body.powers[0].files).toHaveLength(1);
    await expect.poll(() => stored().length).toBe(had + 1);
  });

  it('only an admin or owner takes one off, and it is kept', async () => {
    const b = await broker();
    const p = await b.add();
    const file = (await b.call('POST', `/${p.id}/files`, form(PDF))).body.power.files[0];
    expect((await b.call('DELETE', `/${p.id}/files/${file.id}`)).status).toBe(403);
    const owner = (await b.user('owner')).id;
    expect(await b.call('DELETE', `/${p.id}/files/${file.id}`, undefined, owner)).toMatchObject({ status: 200, body: { power: { files: [] } } });
    expect(await prisma.document.findUnique({ where: { id: file.id } })).toMatchObject({ deletedById: owner });
    expect((await b.call('GET', `/${p.id}/files/${file.id}`)).status).toBe(404);
    // Added again, it is there again.
    expect((await b.call('POST', `/${p.id}/files`, form(PDF))).status).toBe(201);
  });
});

describe('who may', () => {
  it('a viewer sees the dates and changes nothing, nor opens the document with its full numbers', async () => {
    const b = await broker();
    const p = await b.add();
    const file = (await b.call('POST', `/${p.id}/files`, form(PDF))).body.power.files[0];
    const viewer = (await b.user('viewer')).id;
    expect((await b.call('GET', '', undefined, viewer)).body.powers).toHaveLength(1);
    const had = stored().length;
    for (const [method, at, body] of [['POST', '', { id: randomUUID(), power: POWER }], ['PUT', `/${p.id}`, { version: 1, power: POWER }], ['POST', `/${p.id}/revoke`, {}], ['DELETE', `/${p.id}`], ['POST', `/${p.id}/files`, form(PNG, 'a.png', 'image/png')], ['GET', `/${p.id}/files/${file.id}`], ['DELETE', `/${p.id}/files/${file.id}`]] as const) {
      expect((await b.call(method, at, body, viewer)).status, `${method} ${at}`).toBe(403);
    }
    expect(stored().length).toBe(had);
  });

  it('another organization, or the wrong client, finds nothing', async () => {
    const b = await broker('admin'); const other = await broker('admin');
    const p = await b.add();
    const file = (await b.call('POST', `/${p.id}/files`, form(PDF))).body.power.files[0];
    const second = await prisma.client.create({ data: { orgId: b.orgId, name: 'Second' } });
    const had = stored().length;
    const tries = [['GET', `/${p.id}/files/${file.id}`], ['PUT', `/${p.id}`, { version: 1, power: POWER }], ['POST', `/${p.id}/revoke`, { version: 1, revokedOn: day(0) }], ['DELETE', `/${p.id}`], ['DELETE', `/${p.id}/files/${file.id}`], ['POST', `/${p.id}/files`, form(PNG, 'a.png', 'image/png')], ['POST', '', { id: p.id, power: POWER }]] as const;
    for (const [as, client] of [[other.me, b.client.id], [other.me, other.client.id], [b.me, second.id]]) {
      for (const [method, at, body] of tries) expect((await api.call(as, method, `/api/v1/clients/${client}/powers${at}`, body)).status, `${method} ${at}`).toBe(404);
    }
    expect((await b.call('GET', '', undefined, other.me)).status).toBe(404);
    expect((await b.call('GET', '/nope/files/nope')).status).toBe(404);
    expect(stored().length).toBe(had);
    expect((await b.call('GET', '')).body.powers).toMatchObject([{ version: 1, status: 'valid', files: [{ id: file.id }] }]);
  });
});

describe('reminders', () => {
  const at = (n: number) => new Date(today().getTime() + n * 86_400_000 + 12 * 3_600_000);
  const notices = (orgId: string) => prisma.notification.findMany({ where: { orgId, type: 'poa_expiring' }, orderBy: { createdAt: 'asc' } });

  it('come once each at 60, 30 and 7 days and when it has ended', async () => {
    const b = await broker();
    await b.user('viewer');
    await b.add({ expiresOn: day(61) });
    const counts: number[] = [];
    for (const n of [0, 1, 2, 30, 31, 32, 53, 54, 55, 61, 62, 63, 200]) { await remindOfPowers(at(n)); counts.push((await notices(b.orgId)).length); }
    expect(counts).toEqual([0, 1, 1, 1, 2, 2, 2, 3, 3, 3, 4, 4, 4]);
    const [first, , , last] = await notices(b.orgId);
    // To those who can act on it, and not to viewers.
    expect(first).toMatchObject({ userId: b.me, severity: 'warning', title: 'A power of attorney ends soon', linkUrl: `/clients/${b.client.id}#powers` });
    expect(first.message).toMatch(/^Acme Imports: ends .+, in 60 days\.$/);
    expect(last).toMatchObject({ title: 'A power of attorney has ended', message: expect.stringMatching(/^Acme Imports: ended /) });
    expect(await prisma.notificationDelivery.count({ where: { notification: { orgId: b.orgId } } })).toBe(4);
  });

  it('start again when its last day changes', async () => {
    const b = await broker();
    const p = await b.add({ expiresOn: day(5) });
    await remindOfPowers(at(0));
    await b.call('PUT', `/${p.id}`, { version: 1, power: { ...POWER, expiresOn: day(6) } });
    await remindOfPowers(at(0)); await remindOfPowers(at(0));
    expect(await notices(b.orgId)).toHaveLength(2);
  });

  it('none for one revoked, removed, long over, without an end, of an archived client, or that another outlasts', async () => {
    const admin = async () => broker('admin');
    const revoked = await admin(); const removed = await admin(); const over = await admin(); const endless = await admin(); const archived = await admin(); const renewed = await admin();
    const soon = { expiresOn: day(5) };
    await revoked.call('POST', `/${(await revoked.add(soon)).id}/revoke`, { version: 1, revokedOn: day(0) });
    await removed.call('DELETE', `/${(await removed.add(soon)).id}`);
    await over.add({ expiresOn: day(-1) });
    await endless.add();
    await archived.add(soon); await prisma.client.update({ where: { id: archived.client.id }, data: { archivedAt: new Date() } });
    await renewed.add(soon); await renewed.add({ expiresOn: day(400) });
    await remindOfPowers(at(0));
    for (const b of [revoked, removed, over, endless, archived, renewed]) expect(await notices(b.orgId)).toEqual([]);
  });

  it('a limited one does not stand in for a general one, nor another client\'s', async () => {
    const b = await broker();
    await b.add({ expiresOn: day(5) });
    await b.add({ kind: 'LIMITED', scope: 'One shipment' });
    const second = await prisma.client.create({ data: { orgId: b.orgId, name: 'Second' } });
    await api.call(b.me, 'POST', `/api/v1/clients/${second.id}/powers`, { id: randomUUID(), power: POWER });
    await remindOfPowers(at(0));
    expect(await notices(b.orgId)).toHaveLength(1);
  });

  it('several on one day are one notice, soonest first', async () => {
    const b = await broker();
    await b.add({ expiresOn: day(50) });
    const second = await prisma.client.create({ data: { orgId: b.orgId, name: 'Second' } });
    await api.call(b.me, 'POST', `/api/v1/clients/${second.id}/powers`, { id: randomUUID(), power: { ...POWER, expiresOn: day(1) } });
    await remindOfPowers(at(0));
    expect(await notices(b.orgId)).toMatchObject([{ title: '2 powers of attorney have ended or end soon', message: expect.stringMatching(/^Second: ends .+, in 1 day\. Acme Imports: ends /), linkUrl: '/clients' }]);
  });

  it('more than fit in one notice follow the next day, each named', async () => {
    const b = await broker();
    for (let i = 0; i < 23; i++) {
      const c = await prisma.client.create({ data: { orgId: b.orgId, name: `C${i}.` } });
      await prisma.clientPowerOfAttorney.create({ data: { orgId: b.orgId, clientId: c.id, kind: 'GENERAL', signerName: 'X', signedOn: new Date('2026-01-01'), expiresOn: new Date(day(50)) } });
    }
    await remindOfPowers(at(0));
    expect((await notices(b.orgId))[0].message).toContain('3 more follow tomorrow.');
    await remindOfPowers(at(1)); await remindOfPowers(at(2));
    const sent = await notices(b.orgId);
    expect(sent).toHaveLength(2);
    for (let i = 0; i < 23; i++) expect(sent.filter((n) => n.message!.includes(`C${i}.:`))).toHaveLength(1);
  });

  it('nothing about one that ended long ago when what replaced it is revoked', async () => {
    const b = await broker('admin');
    const old = await b.add({ signedOn: '2020-01-01', expiresOn: day(-100) });
    await prisma.clientPowerOfAttorney.update({ where: { id: old.id }, data: { createdAt: new Date('2020-01-01') } });
    const newer = await b.add();
    await b.call('POST', `/${newer.id}/revoke`, { version: 1, revokedOn: day(0) });
    await remindOfPowers(at(0));
    expect(await notices(b.orgId)).toEqual([]);
  });

  it('go only to those who see client records, and wait until someone can be told', async () => {
    const b = await broker();
    await b.add({ expiresOn: day(5) });
    const setting = env.CLIENT_FILES;
    try {
      env.CLIENT_FILES = 'off'; await remindOfPowers(at(0));
      env.CLIENT_FILES = 'staff'; await remindOfPowers(at(0));
      expect(await notices(b.orgId)).toEqual([]);
    } finally { env.CLIENT_FILES = setting; }
    await prisma.user.update({ where: { id: b.me }, data: { isActive: false } });
    await remindOfPowers(at(0));
    await prisma.user.update({ where: { id: b.me }, data: { isActive: true } });
    await remindOfPowers(at(0));
    expect(await notices(b.orgId)).toHaveLength(1);
  });
});
