/** Permission to use another party's bond (docs/specs/native-inbond.md, P2-3): one per bonded carrier, a warning and never a block. */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { serve } from '../../__dbtests__/http.js';
import { makeInbond, makeOrg } from '../../__dbtests__/fixtures.js';
import { prisma } from '../../config/database.js';
import { CAPABILITIES } from '../../config/plans.js';
import * as entitlements from '../../services/entitlements.js';
import { asDay, today } from '../../services/clients/powerDates.js';
import { uploadsDir } from '../../services/docExtraction/store.js';
import inbond from '../inbond.js';

let api: Awaited<ReturnType<typeof serve>>;
beforeAll(async () => {
  vi.spyOn(entitlements, 'getOrgEntitlements').mockResolvedValue({ hasActiveTier: true, capabilities: Object.values(CAPABILITIES) } as never);
  api = await serve({ '/api/v1/inbond': inbond });
});
afterAll(async () => {
  await api.stop();
  const ours = await prisma.document.findMany({ where: { documentType: 'bond_permission' }, select: { storagePath: true } });
  for (const { storagePath } of ours) fs.rmSync(path.join(uploadsDir(), storagePath), { force: true });
  await prisma.$disconnect();
});

const day = (n: number) => asDay(new Date(today().getTime() + n * 86_400_000));
const GIVEN = { own: false, givenBy: 'Ann Owner, Sample Trucking', givenOn: '2026-03-01', expiresOn: null };
const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n');
const form = (bytes = PDF, name = 'letter.pdf') => { const f = new FormData(); f.append('file', new Blob([new Uint8Array(bytes)], { type: 'application/pdf' }), name); return f; };

async function company(role = 'owner') {
  const { org } = await makeOrg();
  const person = (as: string) => prisma.user.create({ data: { orgId: org.id, role: as, email: `${as}-${randomUUID()}@example.test`, passwordHash: 'x', firstName: as, lastName: 'Test' } });
  const me = await person(role);
  const filing = (bondedCarrierId?: string) => makeInbond(org.id, me.id, { payload: { entryType: '61', bondedCarrierId } });
  const call = (method: string, p: string, body?: unknown, as = me.id) => api.call(as, method, `/api/v1/inbond/${p}`, body);
  const shown = async (id: string, as = me.id) => (await call('GET', id, undefined, as)).body.bondPermission;
  const save = (id: string, permission: object = GIVEN, over: object = {}) => call('PUT', `${id}/permission`, { version: 0, carrierId: '12-3456789', permission, ...over });
  /** What a screen that shows the saved one sends with a change. */
  const on = async (id: string) => { const { id: permissionId, version } = await shown(id); return { permissionId, version }; };
  return { orgId: org.id, me, person, filing, call, shown, save, on };
}

it('is asked for once per bonded carrier, however its number is typed', async () => {
  const c = await company();
  const [one, same, other, none] = [await c.filing('12-3456789'), await c.filing('123456789 '), await c.filing('98-7654321'), await c.filing()];
  expect(await c.shown(one.id)).toEqual({ status: 'none', files: [] });
  expect(await c.shown(none.id)).toBeNull();
  expect((await c.save(one.id)).body.permission).toMatchObject({ ...GIVEN, status: 'valid', version: 1, files: [] });
  expect(await c.shown(same.id)).toMatchObject({ ...GIVEN, status: 'valid' });
  expect(await c.shown(other.id)).toEqual({ status: 'none', files: [] });
  // Another company has its own.
  const them = await company();
  expect(await them.shown((await them.filing('12-3456789')).id)).toEqual({ status: 'none', files: [] });
});

it('ends after its last day, and is not needed for an own bond', async () => {
  const c = await company();
  const { id } = await c.filing('12-3456789');
  expect((await c.save(id, { ...GIVEN, expiresOn: day(0) })).body.permission.status).toBe('valid');
  expect((await c.save(id, { ...GIVEN, expiresOn: day(-1) }, await c.on(id))).body.permission.status).toBe('expired');
  expect((await c.save(id, { ...GIVEN, own: true, givenOn: day(1) }, await c.on(id))).body.permission).toMatchObject({ status: 'own', givenBy: null, givenOn: null, expiresOn: null });
});

it.each([
  [{ ...GIVEN, givenBy: ' ' }, 'givenBy'], [{ ...GIVEN, givenOn: '' }, 'givenOn'], [{ ...GIVEN, givenOn: day(1) }, 'givenOn'], [{ ...GIVEN, expiresOn: '2026-02-28' }, 'expiresOn'],
])('says which field is wrong: %j', async (permission, field) => {
  const c = await company();
  const res = await c.save((await c.filing('12-3456789')).id, permission);
  expect(res).toMatchObject({ status: 422, body: { code: 'INVALID', issues: [{ field: `permission.${field}` }] } });
});

it('is never saved over what somebody else saved, nor for another carrier than the screen showed', async () => {
  const c = await company();
  const { id } = await c.filing('12-3456789');
  const editor = randomUUID();
  expect((await c.save(id, GIVEN, { editor })).status).toBe(200);
  // This tab again, after a lost answer.
  expect((await c.save(id, { ...GIVEN, givenBy: 'Ann' }, { editor })).body.permission).toMatchObject({ givenBy: 'Ann', version: 2 });
  expect((await c.save(id, GIVEN, { editor: randomUUID() })).status).toBe(409);
  expect((await c.save(id, GIVEN, { ...await c.on(id), carrierId: '98-7654321' })).status).toBe(409);
  expect(await c.shown(id)).toMatchObject({ givenBy: 'Ann', version: 2 });
  const both = await c.filing('55-5555555');
  const answers = await Promise.all([1, 2].map(() => c.save(both.id, GIVEN, { carrierId: '55-5555555', editor: randomUUID() })));
  expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
});

it('is never saved over one that took the place of the one on the screen', async () => {
  const c = await company();
  const { id } = await c.filing('12-3456789');
  const [mine, theirs] = [randomUUID(), randomUUID()];
  await c.save(id, GIVEN, { editor: mine });
  const opened = { ...await c.on(id), editor: mine };
  await c.call('DELETE', `${id}/permission/${opened.permissionId}`);
  await c.save(id, { ...GIVEN, givenBy: 'New Person' }, { editor: theirs });
  expect((await c.save(id, GIVEN, opened)).status).toBe(409);
  expect(await c.shown(id)).toMatchObject({ givenBy: 'New Person', version: 1 });
});

it('leaves the full number out of the history also when somebody types it', async () => {
  const c = await company();
  const { id } = await c.filing('123-45-6789');
  const { id: permission } = (await c.save(id, { ...GIVEN, givenBy: 'Ann 123456789' }, { carrierId: '123-45-6789' })).body.permission;
  await c.call('POST', `${id}/permission/${permission}/files`, form(PDF, '123 45 6789.pdf'));
  const history = JSON.stringify(await prisma.auditLog.findMany({ where: { orgId: c.orgId } }));
  expect(history).toContain('Ann •6789');
  expect(history).not.toMatch(/123.?45.?6789/);
});

it('keeps its document, and leaves a history without the full number', async () => {
  const c = await company();
  const { id } = await c.filing('12-3456789');
  const { id: permission } = (await c.save(id)).body.permission;
  const files = `${id}/permission/${permission}/files`;
  const added = await c.call('POST', files, form());
  expect(added).toMatchObject({ status: 201, body: { permission: { files: [{ fileName: 'letter.pdf' }] } } });
  expect((await c.call('POST', files, form())).status).toBe(200);
  expect((await c.call('POST', files, form(Buffer.from('just text')))).status).toBe(400);
  const file = added.body.permission.files[0].id;
  const got = await c.call('GET', `${files}/${file}`);
  expect(got.status).toBe(200);
  expect(got.text.slice(0, 5)).toBe('%PDF-');
  expect(got.headers.get('content-disposition')).toContain('letter.pdf');
  expect((await c.call('DELETE', `${files}/${file}`)).body.permission.files).toEqual([]);
  expect((await c.call('GET', `${files}/${file}`)).status).toBe(404);
  const history = await prisma.auditLog.findMany({ where: { orgId: c.orgId }, orderBy: { createdAt: 'asc' } });
  expect(history.map((h) => h.action)).toEqual(['inbond.permission_saved', 'inbond.file_added', 'inbond.file_downloaded', 'inbond.file_removed']);
  expect(JSON.stringify(history)).not.toMatch(/12-?3456789/);
});

it('is hidden, not erased, when it was added by mistake', async () => {
  const c = await company();
  const { id } = await c.filing('12-3456789');
  const { id: permission } = (await c.save(id)).body.permission;
  await c.call('POST', `${id}/permission/${permission}/files`, form());
  expect((await c.call('DELETE', `${id}/permission/${permission}`)).status).toBe(200);
  expect(await c.shown(id)).toEqual({ status: 'none', files: [] });
  expect(await prisma.inbondBondPermission.count({ where: { orgId: c.orgId } })).toBe(1);
  // A new one can follow.
  expect((await c.save(id)).body.permission).toMatchObject({ version: 1, files: [] });
});

it('only an admin removes, a viewer only reads, and another company gets nothing', async () => {
  const c = await company('operator');
  const { id } = await c.filing('12-3456789');
  const { id: permission } = (await c.save(id)).body.permission;
  const file = (await c.call('POST', `${id}/permission/${permission}/files`, form())).body.permission.files[0].id;
  expect((await c.call('DELETE', `${id}/permission/${permission}`)).status).toBe(403);
  const viewer = await c.person('viewer');
  expect(await c.shown(id, viewer.id)).toMatchObject({ status: 'valid', files: [{ fileName: 'letter.pdf' }] });
  expect((await c.call('GET', `${id}/permission/${permission}/files/${file}`, undefined, viewer.id)).status).toBe(403);
  const them = await company();
  const theirs = await them.filing('12-3456789');
  expect((await them.call('GET', `${theirs.id}/permission/${permission}/files/${file}`)).status).toBe(404);
  expect((await them.call('DELETE', `${theirs.id}/permission/${permission}`)).status).toBe(404);
  expect((await them.save(id)).status).toBe(404);
});
