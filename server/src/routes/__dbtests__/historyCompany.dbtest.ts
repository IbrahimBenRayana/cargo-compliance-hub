/** Who did what to the company itself: its people, keys, webhooks, templates, details and files. */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { serve } from '../../__dbtests__/http.js';
import { makeIsf, makeOrg } from '../../__dbtests__/fixtures.js';
import { prisma } from '../../config/database.js';
import * as ssrf from '../../services/ssrfGuard.js';
import { rememberImporter } from '../../services/importerProfiles.js';
import admin from '../admin.js';
import apiKeys from '../apiKeys.js';
import documents from '../documents.js';
import organization from '../organization.js';
import settings from '../settings.js';
import templates from '../templates.js';
import webhooks from '../webhooks.js';

vi.mock('../../middleware/rateLimiter.js', async (original) =>
  Object.fromEntries(Object.keys(await original<object>()).map((name) => [name, (_req: unknown, _res: unknown, next: () => void) => next()])));
vi.mock('../../services/email.js', async (original) => ({ ...(await original<object>()), sendInvitationEmail: vi.fn(async () => true), sendAccountSetupEmail: vi.fn(async () => true) }));

let api: Awaited<ReturnType<typeof serve>>;
beforeAll(async () => {
  vi.spyOn(ssrf, 'assertPublicWebhookUrl').mockResolvedValue(undefined as never);
  api = await serve({ '/admin': admin, '/keys': apiKeys, '/documents': documents, '/organization': organization, '/settings': settings, '/templates': templates, '/webhooks': webhooks });
});
afterAll(async () => { await api.stop(); await prisma.$disconnect(); });

type Json = Record<string, any>;
const person = (orgId: string, role: string, more: Json = {}) => prisma.user.create({
  data: { orgId, role, email: `${randomUUID()}@example.com`, passwordHash: 'x', firstName: 'Olga', lastName: role, emailVerified: true, mfaEnabled: true, ...more },
});
async function company() {
  const { org } = await makeOrg();
  const owner = await person(org.id, 'owner');
  return { orgId: org.id, owner, call: (method: string, to: string, body?: unknown, as = owner.id) => api.call(as, method, to, body) };
}
const said = async (orgId: string) => (await prisma.auditLog.findMany({ where: { orgId }, orderBy: { seq: 'asc' } })) as Json[];
const actions = async (orgId: string) => (await said(orgId)).map((r) => r.action);

describe('webhooks', () => {
  it('says what was made, changed, given a new secret and removed, never the whole address or the secret', async () => {
    const c = await company();
    const made = (await c.call('POST', '/webhooks', { url: 'https://hooks.example.com/T0/SECRETPATH', events: [] })).body as Json;
    expect((await c.call('PATCH', `/webhooks/${made.id}`, { active: false, url: 'https://hooks.example.com/T0/OTHERPATH' })).status).toBe(200);
    expect((await c.call('PATCH', `/webhooks/${made.id}`, { active: false })).status).toBe(200);
    const rotated = (await c.call('POST', `/webhooks/${made.id}/rotate`)).body as Json;
    expect((await c.call('DELETE', `/webhooks/${made.id}`)).status).toBe(200);
    const rows = await said(c.orgId);
    expect(rows.map((r) => r.action)).toEqual(['webhook.created', 'webhook.updated', 'webhook.secret_rotated', 'webhook.deleted']);
    expect(rows[1].newValue.changes).toEqual([{ field: 'url', from: 'hooks.example.com', to: 'hooks.example.com' }, { field: 'active', from: true, to: false }]);
    expect(rows.every((r) => r.userId === c.owner.id && r.via === 'APP' && r.actorName === 'Olga owner')).toBe(true);
    for (const secret of ['SECRETPATH', 'OTHERPATH', made.secret, rotated.secret]) expect(JSON.stringify(rows)).not.toContain(secret);
  });

  it("another company's webhook, or no id at all, is not found and leaves nothing", async () => {
    const [mine, theirs] = [await company(), await company()];
    const hook = (await theirs.call('POST', '/webhooks', { url: 'https://hooks.example.com/x', events: [] })).body as Json;
    for (const id of [hook.id, 'nonsense']) {
      expect((await mine.call('PATCH', `/webhooks/${id}`, { active: false })).status).toBe(404);
      expect((await mine.call('POST', `/webhooks/${id}/rotate`)).status).toBe(404);
      expect((await mine.call('DELETE', `/webhooks/${id}`)).status).toBe(404);
    }
    expect(await said(mine.orgId)).toEqual([]);
    expect(await actions(theirs.orgId)).toEqual(['webhook.created']);
  });
});

it('an API key: made and revoked, once each, never the key itself', async () => {
  const c = await company();
  const key = (await c.call('POST', '/keys', { name: 'Warehouse', scopes: ['filings:read'] })).body as Json;
  expect(key.key).toMatch(/^mcl_live_/);
  await c.call('DELETE', `/keys/${key.id}`);
  await c.call('DELETE', `/keys/${key.id}`);
  const rows = await said(c.orgId);
  expect(rows.map((r) => r.action)).toEqual(['api_key.create', 'api_key.revoke']);
  expect(JSON.stringify(rows)).not.toContain(key.key);
});

it('a template: made, changed and deleted, with what changed in it', async () => {
  const c = await company();
  const made = (await c.call('POST', '/templates', { name: 'Toys', templateData: { importerNumber: '12-3456789', scacCode: 'MAEU' } })).body as Json;
  expect((await c.call('PATCH', `/templates/${made.id}`, { templateData: { importerNumber: '98-7654321', scacCode: 'MAEU' } })).status).toBe(200);
  expect((await c.call('PATCH', `/templates/${made.id}`, { name: 'Toys' })).status).toBe(200);
  expect((await c.call('DELETE', `/templates/${made.id}`)).status).toBe(200);
  const rows = await said(c.orgId);
  expect(rows.map((r) => r.action)).toEqual(['template.created', 'template.updated', 'template.deleted']);
  expect(rows[1].newValue.changes).toHaveLength(1);
  expect(JSON.stringify(rows)).not.toMatch(/3456789|7654321/);
});

describe('company details', () => {
  it('says who changed the importer number, by its last four digits only', async () => {
    const c = await company();
    await c.call('PATCH', '/settings/organization', { iorNumber: '12-3456789', einNumber: '12-3456789' });
    expect((await c.call('PATCH', '/settings/organization', { iorNumber: '98-7654321', name: 'New Name' })).status).toBe(200);
    expect((await c.call('PATCH', '/settings/organization', { name: 'New Name' })).status).toBe(200);
    const rows = await said(c.orgId);
    expect(rows.map((r) => r.action)).toEqual(['organization.updated', 'organization.updated']);
    expect(rows[1].newValue.changes.map((x: Json) => x.field).sort()).toEqual(['iorNumber', 'name']);
    expect(JSON.stringify(rows)).not.toMatch(/3456789|7654321/);
    expect(JSON.stringify(rows[1])).toContain('4321');
  });

  it('is not saved when the history cannot be written', async () => {
    const c = await company();
    const before = await prisma.organization.findUniqueOrThrow({ where: { id: c.orgId } });
    // A name the history has no room for makes its row impossible.
    const real = prisma.$transaction.bind(prisma) as (work: (tx: any) => unknown) => Promise<unknown>;
    vi.spyOn(prisma, '$transaction').mockImplementationOnce(((work: (tx: any) => unknown) => real((tx) => work(new Proxy(tx, {
      get: (t, k) => (k === 'auditLog' ? { create: async () => { throw new Error('no history'); } } : t[k]),
    })))) as never);
    expect((await c.call('PATCH', '/settings/organization', { name: 'Never' })).status).toBe(500);
    expect((await prisma.organization.findUniqueOrThrow({ where: { id: c.orgId } })).name).toBe(before.name);
  });

  it('its owners and admins see all of the history, the others only their own', async () => {
    const c = await company();
    const operator = await person(c.orgId, 'operator');
    await c.call('PATCH', '/settings/organization', { name: 'Seen By Owner' });
    await c.call('PATCH', '/settings/profile', { firstName: 'Oscar' }, operator.id);
    const list = async (as: string) => ((await c.call('GET', '/settings/audit-log', undefined, as)).body as Json).data.map((r: Json) => r.action);
    expect(await list(c.owner.id)).toEqual(['user.profile_updated', 'organization.updated']);
    expect(await list(operator.id)).toEqual(['user.profile_updated']);
  });
});

describe('the team', () => {
  it('invited, link copied, withdrawn', async () => {
    const c = await company();
    const invited = (await c.call('POST', '/organization/invitations', { email: `${randomUUID()}@example.com`, role: 'viewer' })).body as Json;
    const link = (await c.call('POST', `/organization/invitations/${invited.id}/link`)).body as Json;
    expect((await c.call('DELETE', `/organization/invitations/${invited.id}`)).status).toBe(200);
    const rows = await said(c.orgId);
    expect(rows.map((r) => r.action)).toEqual(['invitation.created', 'invitation.link_copied', 'invitation.revoked']);
    expect(JSON.stringify(rows)).not.toContain(link.inviteLink.split('=')[1]);
  });

  it('a new role and a removal, with the keys that ended with it', async () => {
    const c = await company();
    const member = await person(c.orgId, 'operator');
    await prisma.apiKey.create({ data: { orgId: c.orgId, name: 'k', prefix: 'mcl_live_x', keyHash: randomUUID(), scopes: [], createdById: member.id } });
    for (const role of ['admin', 'admin']) expect((await c.call('PATCH', `/organization/members/${member.id}/role`, { role })).status).toBe(200);
    expect((await c.call('DELETE', `/organization/members/${member.id}`)).status).toBe(200);
    const rows = (await said(c.orgId)).filter((r) => r.entityId === member.id);
    expect(rows.map((r) => [r.action, r.newValue])).toEqual([
      ['member.role_changed', { email: member.email, changes: [{ field: 'role', from: 'operator', to: 'admin' }] }],
      ['member.removed', { email: member.email, role: 'admin', apiKeysRevoked: 1 }],
    ]);
  });

  it('somebody who joins another company is in the history of both', async () => {
    const [from, to] = [await company(), await company()];
    const mover = await person(from.orgId, 'operator');
    const invitation = await prisma.orgInvitation.create({ data: { orgId: to.orgId, invitedById: to.owner.id, email: mover.email, role: 'viewer', token: randomUUID(), expiresAt: new Date(Date.now() + 60_000) } });
    expect((await from.call('POST', '/organization/accept-invite', { token: invitation.token }, mover.id)).status).toBe(200);
    expect(await actions(from.orgId)).toEqual(['member.left']);
    expect(await actions(to.orgId)).toEqual(['invitation.accepted']);
  });
});

it('a file on a filing: added, taken and removed; nobody gets it when that cannot be written', async () => {
  const c = await company();
  const filing = await makeIsf(c.orgId, c.owner.id);
  const form = new FormData();
  form.append('files', new Blob(['a,b\n1,2\n'], { type: 'text/csv' }), 'list.csv');
  const added = (await c.call('POST', `/documents/${filing.id}`, form)).body as Json;
  const id = added.data[0].id;
  const got = await c.call('GET', `/documents/${filing.id}/${id}/download`);
  expect([got.status, got.text]).toEqual([200, 'a,b\n1,2\n']);
  const spy = vi.spyOn(prisma.auditLog, 'create').mockRejectedValueOnce(new Error('no history'));
  const refused = await c.call('GET', `/documents/${filing.id}/${id}/download`);
  spy.mockRestore();
  expect([refused.status, refused.text.includes('1,2')]).toEqual([500, false]);
  expect((await c.call('DELETE', `/documents/${filing.id}/${id}`)).status).toBe(200);
  const rows = (await said(c.orgId)).filter((r) => r.entityId === filing.id);
  expect(rows.map((r) => r.action)).toEqual(['document.uploaded', 'document.downloaded', 'document.deleted']);
  expect(rows[1]).toMatchObject({ userId: c.owner.id, newValue: { id, name: 'list.csv' } });
  const stored = await prisma.filingDocument.findUniqueOrThrow({ where: { id } });
  fs.rmSync(path.join(process.env.UPLOAD_DIR || './uploads', stored.storagePath), { force: true });
});

it('a saved importer: the first answer and a changed one, not the same again', async () => {
  const c = await company();
  const by = { orgId: c.orgId, userId: c.owner.id, via: 'APP' as const };
  const ior = { number: '12-3456789', name: 'ACME', usImporterOfRecord: false, ctpatStatus: 'NONE' };
  await rememberImporter(by, ior, c.owner.email);
  await rememberImporter(by, ior, c.owner.email);
  await rememberImporter(by, { ...ior, ctpatStatus: 'VALIDATED' }, c.owner.email);
  const rows = await said(c.orgId);
  expect(rows.map((r) => r.action)).toEqual(['importer_profile.saved', 'importer_profile.saved']);
  expect(rows[1].newValue.changes).toEqual([{ field: 'ctpatStatus', from: 'NONE', to: 'VALIDATED' }]);
  expect(JSON.stringify(rows)).not.toContain('3456789');
});

it('what our own people change is marked as ours, and our notes stay ours', async () => {
  const c = await company();
  const staff = await person((await makeOrg()).org.id, 'owner', { isPlatformAdmin: true });
  const member = await person(c.orgId, 'viewer');
  expect((await c.call('PUT', `/admin/organizations/${c.orgId}/cbp`, { serviceCenterApprovedBy: 'Rep', notes: 'slow payer' }, staff.id)).status).toBe(200);
  expect((await c.call('PATCH', `/admin/users/${member.id}`, { isActive: false }, staff.id)).status).toBe(200);
  expect((await c.call('DELETE', `/admin/users/${member.id}`, undefined, staff.id)).status).toBe(200);
  const rows = await said(c.orgId);
  expect(rows.map((r) => r.action)).toEqual(['admin.org_cbp_config_set', 'admin.user_deactivated', 'admin.user_deleted']);
  expect(rows.every((r) => r.via === 'STAFF' && r.userId === staff.id)).toBe(true);
  expect(rows[0].newValue).toMatchObject({ notesChanged: true });
  expect(JSON.stringify(rows)).not.toContain('slow payer');
});
