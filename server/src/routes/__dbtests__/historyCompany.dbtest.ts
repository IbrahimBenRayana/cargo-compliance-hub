/** Who did what to the company itself: its people, keys, webhooks, templates, details and files. */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { serve } from '../../__dbtests__/http.js';
import { makeEntry, makeInbond, makeIsf, makeOrg } from '../../__dbtests__/fixtures.js';
import { prisma } from '../../config/database.js';
import * as ssrf from '../../services/ssrfGuard.js';
import { rememberImporter } from '../../services/importerProfiles.js';
import * as stripe from '../../services/stripe.js';
import admin from '../admin.js';
import apiKeys from '../apiKeys.js';
import { handleStripeEvent } from '../billing.js';
import documents from '../documents.js';
import history from '../history.js';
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
  api = await serve({ '/admin': admin, '/keys': apiKeys, '/documents': documents, '/history': history, '/organization': organization, '/settings': settings, '/templates': templates, '/webhooks': webhooks });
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
    const list = async (as: string, query = '') => ((await c.call('GET', `/history${query}`, undefined, as)).body as Json).data.map((r: Json) => r.action);
    expect(await list(c.owner.id)).toEqual(['user.profile_updated', 'organization.updated']);
    expect(await list(operator.id)).toEqual(['user.profile_updated']);
    // Asking for somebody else's gives their own.
    expect(await list(operator.id, `?person=${c.owner.id}`)).toEqual(['user.profile_updated']);
    expect(((await c.call('GET', '/history/people', undefined, operator.id)).body as Json).data).toEqual([]);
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

it('a bank account that Stripe confirms days later is in the history, once', async () => {
  const c = await company();
  await prisma.plan.upsert({ where: { id: 'test-history' }, update: {}, create: { id: 'test-history', name: 'Test', perFilingCents: 1, capabilities: [], features: [] } });
  await prisma.subscription.create({ data: { orgId: c.orgId, planId: 'test-history', status: 'incomplete', stripeCustomerId: `cus_${c.orgId}` } });
  vi.spyOn(stripe, 'setDefaultPaymentMethod').mockResolvedValue({ type: 'us_bank_account', paymentMethodId: 'pm_1', bankName: 'First Bank', last4: '6789' } as never);
  for (const id of [randomUUID(), randomUUID()]) await handleStripeEvent({ id, type: 'setup_intent.succeeded', data: { object: { customer: `cus_${c.orgId}`, payment_method: 'pm_1' } } } as never);
  expect(await said(c.orgId)).toMatchObject([{ action: 'billing.bank_account_saved', via: 'SYSTEM', userId: null, newValue: { bankName: 'First Bank', last4: '6789' } }]);
});

it('two people who change one setting at the same moment leave a chain without a gap', async () => {
  const c = await company();
  const member = await person(c.orgId, 'operator');
  await Promise.all(['admin', 'viewer', 'operator', 'admin', 'viewer'].map((role) => c.call('PATCH', `/organization/members/${member.id}/role`, { role })));
  const steps = (await said(c.orgId)).map((r) => r.newValue.changes[0]);
  let now = 'operator';
  for (const s of steps) { expect(s.from).toBe(now); now = s.to; }
  expect((await prisma.user.findUniqueOrThrow({ where: { id: member.id } })).role).toBe(now);
});

describe('the list of the company', () => {
  const add = (orgId: string, action: string, more: Json = {}) => prisma.auditLog.create({ data: { orgId, action, via: 'APP', ...more } as never });
  const list = async (c: Awaited<ReturnType<typeof company>>, query: string) => (await c.call('GET', `/history?${query}`)).body as Json;

  it('every action is under exactly one kind', async () => {
    const c = await company();
    const all = ['filing.updated', 'abi_document.created', 'release.native_add', 'inbond.updated', 'air_hawb.created', 'entry_number.draw', 'approvals.approved', 'document.uploaded', 'extraction.started', 'supplier.file_added', 'supplier.added', 'client.created', 'member.left', 'user.login', 'admin.user_deleted', 'webhook.created', 'organization.updated', 'something.new'];
    for (const action of all) await add(c.orgId, action);
    const under: Record<string, string[]> = {};
    for (const topic of ['FILINGS', 'APPROVALS', 'DOCUMENTS', 'CLIENTS', 'TEAM', 'SETTINGS']) under[topic] = (await list(c, `topic=${topic}`)).data.map((l: Json) => l.action).reverse();
    expect(under).toEqual({
      FILINGS: all.slice(0, 6), APPROVALS: ['approvals.approved'], DOCUMENTS: ['document.uploaded', 'extraction.started', 'supplier.file_added'],
      CLIENTS: ['supplier.added', 'client.created'], TEAM: ['member.left', 'user.login', 'admin.user_deleted'], SETTINGS: ['webhook.created', 'organization.updated', 'something.new'],
    });
  });

  it('by person, also one who is gone, but never what our own people did', async () => {
    const c = await company();
    const gone = await person(c.orgId, 'operator', { firstName: 'Gone' });
    await add(c.orgId, 'filing.updated', { userId: gone.id });
    await add(c.orgId, 'filing.updated', { userId: c.owner.id });
    const staff = await person((await makeOrg()).org.id, 'owner', { firstName: 'Staff' });
    await add(c.orgId, 'admin.org_plan_changed', { userId: staff.id, via: 'STAFF' });
    await prisma.user.delete({ where: { id: gone.id } });
    const people = ((await c.call('GET', '/history/people')).body as Json).data;
    expect(people.map((p: Json) => p.name)).toEqual(expect.arrayContaining(['Gone operator', 'Olga owner']));
    expect(JSON.stringify(people)).not.toContain('Staff');
    expect((await list(c, `person=${gone.id}`)).data.map((l: Json) => l.by)).toEqual(['Gone operator']);
    expect((await list(c, `person=${staff.id}`)).data).toEqual([]);
    expect((await list(c, '')).data[0]).toMatchObject({ via: 'STAFF', by: null });
  });

  it('by day, and pages that do not shift when something happens meanwhile', async () => {
    const c = await company();
    for (let i = 0; i < 3; i += 1) await add(c.orgId, `filing.n${i}`);
    const hour = 3_600_000;
    const at = (ms: number) => new Date(Date.now() + ms).toISOString();
    expect((await list(c, `from=${at(-hour)}&until=${at(hour)}`)).data).toHaveLength(3);
    expect((await list(c, `from=${at(hour)}`)).data).toEqual([]);
    expect((await list(c, `until=${at(-hour)}`)).data).toEqual([]);
    const first = await list(c, 'size=2');
    await add(c.orgId, 'filing.later');
    const second = await list(c, `size=2&before=${first.next}`);
    expect([first.total, second.total, second.next]).toEqual([3, null, null]);
    expect([...first.data, ...second.data].map((l: Json) => l.action)).toEqual(['filing.n2', 'filing.n1', 'filing.n0']);
    for (const bad of ['topic=NOTHING', 'person=x', 'from=yesterday', 'size=5000']) expect((await c.call('GET', `/history?${bad}`)).status).toBe(400);
  });

  it('names none of our own people, also on rows from before that was marked', async () => {
    const c = await company();
    const staff = await person((await makeOrg()).org.id, 'owner', { firstName: 'Stella', isPlatformAdmin: true });
    await add(c.orgId, 'admin.org_plan_changed', { userId: staff.id, via: null });
    await add(c.orgId, 'approvals.approver_named', { userId: staff.id, via: null });
    const all = await list(c, '');
    expect(all.data.map((l: Json) => [l.via, l.by])).toEqual([['STAFF', null], ['STAFF', null]]);
    expect(JSON.stringify([all, (await c.call('GET', '/history/people')).body])).not.toContain('Stella');
    expect((await list(c, `person=${staff.id}`)).data).toEqual([]);
  });

  it('shows what changed however the row says it', async () => {
    const c = await company();
    const approver = await person(c.orgId, 'operator', { firstName: 'Lia' });
    await add(c.orgId, 'approvals.settings_changed', { oldValue: { scope: 'ALL', emergencySend: true }, newValue: { scope: 'OFF', emergencySend: true } });
    await add(c.orgId, 'approvals.approver_named', { entityType: 'user', entityId: approver.id, newValue: { rightId: 'r', isLicenceHolder: true } });
    await add(c.orgId, 'client.updated', { newValue: { name: 'ACME', changed: ['city', 'numbers'], numbersAdded: ['••-•••6789'], numbersRemoved: [] } });
    await add(c.orgId, 'bond.updated', { newValue: { changed: ['amount', 'numberId'], was: { amount: 50000, numberId: 'x' }, amount: 60000 } });
    await add(c.orgId, 'entry_number.draw', { newValue: { entryNumber: 'S7P-0000001-1' } });
    await add(c.orgId, 'user.login', { userId: approver.id, entityType: 'user', entityId: approver.id });
    const { data } = await list(c, '');
    expect(data.map((l: Json) => l.changes).reverse()).toEqual([
      [{ field: 'scope', from: 'ALL', to: 'OFF' }], [], [{ field: 'city' }, { field: 'numbers', to: '••-•••6789' }], [{ field: 'amount', from: 50000, to: 60000 }], [], [],
    ]);
    expect([data[4], data[1], data[0]].map((l) => l.facts.names)).toEqual([['Lia operator'], ['S7P-0000001-1'], undefined]);
  });

  it('says which filing or client it is about; nothing of another company', async () => {
    const [c, other] = [await company(), await company()];
    const isf = await makeIsf(c.orgId, c.owner.id, { houseBol: 'HOUSE1' });
    const entry = await makeEntry(c.orgId, c.owner.id, 'S7P');
    const release = await prisma.cargoRelease.create({ data: { orgId: c.orgId, abiDocumentId: entry.id, entryNumber: 'S7P1' } });
    const inbond = await makeInbond(c.orgId, c.owner.id);
    const event = await prisma.inbondEvent.create({ data: { filingId: inbond.id, action: '1', payload: {}, occurredAt: new Date() } });
    const client = await prisma.client.create({ data: { orgId: c.orgId, name: 'ACME', createdById: c.owner.id } });
    const theirs = await makeIsf(other.orgId, other.owner.id, { houseBol: 'THEIRS' });
    await add(c.orgId, 'filing.updated', { entityType: 'filing', entityId: isf.id });
    await add(c.orgId, 'release.native_add', { entityType: 'cargo_release', entityId: release.id });
    await add(c.orgId, 'inbond.native_event', { entityType: 'inbond_event', entityId: event.id });
    await add(c.orgId, 'supplier.added', { entityType: 'supplier', entityId: randomUUID(), newValue: { clientId: client.id } });
    await add(c.orgId, 'filing.updated', { entityType: 'filing', entityId: theirs.id });
    await add(c.orgId, 'client.updated', { entityType: 'client', entityId: randomUUID(), newValue: { clientId: 'nonsense' } });
    expect((await list(c, '')).data.map((l: Json) => l.about ?? null).reverse()).toEqual([
      { kind: 'filing', id: isf.id, label: 'HOUSE1' }, { kind: 'abi_document', id: entry.id, label: entry.entryNumber }, { kind: 'inbond_filing', id: inbond.id, label: inbond.inbondNumber ?? null },
      { kind: 'client', id: client.id, label: 'ACME' }, null, null,
    ]);
  });
});
