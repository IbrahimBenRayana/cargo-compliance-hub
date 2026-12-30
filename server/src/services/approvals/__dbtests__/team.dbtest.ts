/** Who may approve, who may change that, and every way the right ends (docs/specs/filing-approval.md, rules 1, 2 and 8). */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeEntry, makeOrg } from '../../../__dbtests__/fixtures.js';
import { serve } from '../../../__dbtests__/http.js';
import { prisma } from '../../../config/database.js';
import { env } from '../../../config/env.js';
import admin from '../../../routes/admin.js';
import approvals from '../../../routes/approvals.js';
import auth from '../../../routes/auth.js';
import organization from '../../../routes/organization.js';
import { transmitEntryNative } from '../../cbp/nativeEntry.js';
import { CbpTransportUnavailableError } from '../../cbp/guardedTransport.js';
import { cbpTransport } from '../../cbp/transport.js';
import { lockApprovals } from '../gate.js';
import * as team from '../team.js';

let api: Awaited<ReturnType<typeof serve>>;
beforeAll(async () => { api = await serve({ '/approvals': approvals, '/organization': organization, '/admin': admin, '/auth': auth }); });
beforeEach(() => { vi.spyOn(env, 'APPROVALS', 'get').mockReturnValue('all'); vi.spyOn(cbpTransport, 'send'); });
afterEach(() => { vi.restoreAllMocks(); });
afterAll(async () => { await api.stop(); await prisma.$disconnect(); });

const person = (orgId: string, over: Record<string, unknown> = {}) => prisma.user.create({
  data: { orgId, email: `${randomUUID()}@example.test`, passwordHash: 'x', firstName: 'Pat', lastName: 'Member', role: 'operator', emailVerified: true, mfaEnabled: true, ...over } as never,
});
async function company() {
  const { org, user, filerCode } = await makeOrg();
  const [owner, holder, helper] = [await person(org.id, { role: 'owner' }), await person(org.id, { firstName: 'Lee', lastName: 'Holder' }), await person(org.id)];
  return { orgId: org.id, user, filerCode, owner, holder, helper };
}
type Company = Awaited<ReturnType<typeof company>>;
const turnOn = ({ owner, holder }: Pick<Company, 'owner' | 'holder'>, over: Record<string, unknown> = {}) =>
  api.call(owner.id, 'PATCH', '/approvals/settings', { scope: 'ENTRIES', licenceHolder: { userId: holder.id, licenceNumber: '12345' }, ...over });
async function companyOn() {
  const c = await company();
  expect((await turnOn(c)).status).toBe(200);
  return c;
}
const settings = (c: Company, userId: string, body: object) => api.call(userId, 'PATCH', '/approvals/settings', body);
const name = (userId: string, body: object) => api.call(userId, 'POST', '/approvals/approvers', body);
const orgNow = (c: Company) => prisma.organization.findUniqueOrThrow({ where: { id: c.orgId }, select: { approvalScope: true, emergencySend: true } });
const rightOf = (userId: string) => prisma.filingApprover.findFirst({ where: { userId, endedAt: null } });
const audited = (orgId: string) => prisma.auditLog.findMany({ where: { orgId, action: { startsWith: 'approvals.' } }, orderBy: { createdAt: 'asc' } });
const staff = async () => person((await makeOrg()).org.id, { isPlatformAdmin: true });

describe('turning approvals on', () => {
  it('is for an owner, who names the first licence holder', async () => {
    const c = await company();
    const done = await turnOn(c);
    expect(done).toMatchObject({ status: 200, body: { scope: 'ENTRIES', emergencySend: false, approvers: [{ userId: c.holder.id, name: 'Lee Holder', isLicenceHolder: true }], me: { mayChange: false, mayTurnOn: false } } });
    // The details are for the licence holder.
    expect(done.body.approvers[0]).not.toHaveProperty('licenceNumber');
    expect((await api.call(c.holder.id, 'GET', '/approvals/team')).body).toMatchObject({ approvers: [{ licenceNumber: '12345', twoStep: true }], me: { mayApprove: true, mayChange: true } });
    expect(await orgNow(c)).toEqual({ approvalScope: 'ENTRIES', emergencySend: false });
    expect(await audited(c.orgId)).toMatchObject([
      { action: 'approvals.approver_named', userId: c.owner.id, entityId: c.holder.id, newValue: { isLicenceHolder: true, licenceNumber: '12345' } },
      { action: 'approvals.settings_changed', userId: c.owner.id, oldValue: { scope: 'OFF' }, newValue: { scope: 'ENTRIES' } },
    ]);
  });

  it.each([
    ['somebody who is not an owner', async (c: Company) => turnOn({ ...c, owner: c.helper }), 403, 'OWNER_ONLY'],
    ['nobody named', async (c: Company) => settings(c, c.owner.id, { scope: 'ALL' }), 400, 'LICENCE_HOLDER_NEEDED'],
    ['a licence holder without two-step sign-in', async (c: Company) => { await prisma.user.update({ where: { id: c.holder.id }, data: { mfaEnabled: false } }); return turnOn(c); }, 409, 'TWO_STEP_NEEDED'],
    ['a licence holder who can only view', async (c: Company) => { await prisma.user.update({ where: { id: c.holder.id }, data: { role: 'viewer' } }); return turnOn(c); }, 409, 'VIEWER'],
    ['a licence holder whose email is not confirmed', async (c: Company) => { await prisma.user.update({ where: { id: c.holder.id }, data: { emailVerified: false } }); return turnOn(c); }, 409, 'EMAIL_NOT_VERIFIED'],
    ['a licence holder from elsewhere', async (c: Company) => turnOn({ ...c, holder: await person((await makeOrg()).org.id) }), 404, 'NOT_A_MEMBER'],
    ['an owner who allows emergency sends for another person', async (c: Company) => turnOn(c, { emergencySend: true }), 403, 'LICENCE_HOLDER_ONLY'],
    ['the legacy route', async (c: Company) => { await prisma.orgCbpConfig.update({ where: { orgId: c.orgId }, data: { gateway: 'CC' } }); return turnOn(c); }, 409, 'APPROVAL_LEGACY_ROUTE'],
    ['the feature switched off for them', async (c: Company) => { vi.spyOn(env, 'APPROVALS', 'get').mockReturnValue('staff'); return turnOn(c); }, 404, 'NOT_AVAILABLE'],
  ])('is refused with %s, and leaves nothing', async (_what, attempt, status, code) => {
    const c = await company();
    expect(await attempt(c)).toMatchObject({ status, body: { code } });
    expect(await orgNow(c)).toEqual({ approvalScope: 'OFF', emergencySend: false });
    expect(await prisma.filingApprover.count({ where: { orgId: c.orgId } })).toBe(0);
    expect(await audited(c.orgId)).toEqual([]);
  });

  it('shows nothing while the feature is off, but never hides it from a company that uses it', async () => {
    const [c, off] = [await companyOn(), await company()];
    vi.spyOn(env, 'APPROVALS', 'get').mockReturnValue('off');
    expect((await api.call(off.owner.id, 'GET', '/approvals/team')).body).toMatchObject({ available: false, me: { mayTurnOn: false } });
    expect((await api.call(c.owner.id, 'GET', '/approvals/team')).body).toMatchObject({ available: true, scope: 'ENTRIES' });
    expect((await settings(c, c.holder.id, { scope: 'OFF' })).status).toBe(200);
  });
});

describe('the team to choose from', () => {
  it('is for whoever may name somebody, and says what each one lacks', async () => {
    const c = await company();
    const viewer = await person(c.orgId, { role: 'viewer' });
    const fresh = await person(c.orgId, { emailVerified: false });
    const plain = await person(c.orgId, { mfaEnabled: false });
    const read = async (id: string) => (await api.call(id, 'GET', '/approvals/team')).body;
    const lacks = (people: Array<{ userId: string; missing: string | null }>) => Object.fromEntries(people.map((p) => [p.userId, p.missing]));
    const expected = { [viewer.id]: 'VIEWER', [fresh.id]: 'EMAIL_NOT_VERIFIED', [plain.id]: 'TWO_STEP_NEEDED', [c.helper.id]: null, [c.holder.id]: null };
    expect(lacks((await read(c.owner.id)).people)).toMatchObject(expected);
    expect(await read(c.helper.id)).not.toHaveProperty('people');
    await turnOn(c);
    expect(lacks((await read(c.holder.id)).people)).toMatchObject(expected);
    expect(await read(c.owner.id)).not.toHaveProperty('people');
    // A licence holder who turns two-step sign-in off can do nothing until it is on again.
    await prisma.user.update({ where: { id: c.holder.id }, data: { mfaEnabled: false } });
    const out = await read(c.holder.id);
    expect(out).toMatchObject({ me: { mayChange: false, mayApprove: false, twoStepNeeded: true } });
    expect(out).not.toHaveProperty('people');
  });
});

describe('after that only a licence holder', () => {
  it.each([
    ['turns them off', (c: Company, id: string) => settings(c, id, { scope: 'OFF' })],
    ['changes what they cover', (c: Company, id: string) => settings(c, id, { scope: 'ALL' })],
    ['allows emergency sends', (c: Company, id: string) => settings(c, id, { emergencySend: true })],
    ['names an approver', (c: Company, id: string) => name(id, { userId: c.helper.id })],
    ['names another licence holder', (c: Company, id: string) => name(id, { userId: c.helper.id, isLicenceHolder: true, licenceNumber: '777' })],
    ['removes an approver', async (c: Company, id: string) => {
      const right = await rightOf(c.user.id) ?? await prisma.filingApprover.create({ data: { orgId: c.orgId, userId: c.user.id } });
      return api.call(id, 'DELETE', `/approvals/approvers/${right.id}`);
    }],
  ])('%s: not an owner, nor an approver, nor a holder without two-step sign-in', async (_what, attempt) => {
    const c = await companyOn();
    const approver = await person(c.orgId);
    expect((await name(c.holder.id, { userId: approver.id })).status).toBe(200);
    for (const id of [c.owner.id, approver.id]) expect(await attempt(c, id)).toMatchObject({ status: 403, body: { code: 'LICENCE_HOLDER_ONLY' } });
    await prisma.user.update({ where: { id: c.holder.id }, data: { mfaEnabled: false } });
    expect(await attempt(c, c.holder.id)).toMatchObject({ status: 403, body: { code: 'TWO_STEP_NEEDED' } });
    await prisma.user.update({ where: { id: c.holder.id }, data: { mfaEnabled: true } });
    expect((await attempt(c, c.holder.id)).status).toBe(200);
  });

  it('while they stay the only one, cannot be removed or made a simple approver', async () => {
    const c = await companyOn();
    const right = (await rightOf(c.holder.id))!;
    const remove = () => api.call(c.holder.id, 'DELETE', `/approvals/approvers/${right.id}`);
    expect(await remove()).toMatchObject({ status: 409, body: { code: 'LAST_LICENCE_HOLDER' } });
    expect(await name(c.holder.id, { userId: c.holder.id })).toMatchObject({ status: 409, body: { code: 'LAST_LICENCE_HOLDER' } });
    expect((await name(c.holder.id, { userId: c.helper.id, isLicenceHolder: true, licenceNumber: '777' })).status).toBe(200);
    expect((await remove()).status).toBe(200);
    expect(await rightOf(c.holder.id)).toBeNull();
  });

  it('names nobody twice, and a licence holder only with a number', async () => {
    const c = await companyOn();
    expect((await name(c.holder.id, { userId: c.helper.id })).status).toBe(200);
    expect(await name(c.holder.id, { userId: c.helper.id })).toMatchObject({ status: 409, body: { code: 'ALREADY_NAMED' } });
    expect(await name(c.holder.id, { userId: c.owner.id, isLicenceHolder: true })).toMatchObject({ status: 400, body: { code: 'LICENCE_NUMBER_NEEDED' } });
    const before = await rightOf(c.helper.id);
    expect((await name(c.holder.id, { userId: c.helper.id, isLicenceHolder: true, licenceNumber: '777' })).status).toBe(200);
    expect((await rightOf(c.helper.id))!.id).not.toBe(before!.id); // another role is another right
  });

  it('corrects a mistyped licence number, and keeps the right', async () => {
    const c = await companyOn();
    const right = (await rightOf(c.holder.id))!;
    expect((await name(c.holder.id, { userId: c.holder.id, isLicenceHolder: true, licenceNumber: '54321' })).status).toBe(200);
    expect(await rightOf(c.holder.id)).toMatchObject({ id: right.id, licenceNumber: '54321' });
    expect(await audited(c.orgId)).toContainEqual(expect.objectContaining({ action: 'approvals.licence_number_changed', oldValue: { licenceNumber: '12345' } }));
  });

  it('cannot be made view-only by the team; others can', async () => {
    const c = await companyOn();
    const view = (id: string) => api.call(c.owner.id, 'PATCH', `/organization/members/${id}/role`, { role: 'viewer' });
    expect(await view(c.holder.id)).toMatchObject({ status: 409, body: { code: 'LICENCE_HOLDER' } });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: c.holder.id } })).role).toBe('operator');
    expect((await view(c.helper.id)).status).toBe(200);
  });

  it('ends the right of an approver who is made view-only', async () => {
    const c = await companyOn();
    await name(c.holder.id, { userId: c.helper.id });
    expect((await api.call(c.owner.id, 'PATCH', `/organization/members/${c.helper.id}/role`, { role: 'viewer' })).status).toBe(200);
    expect(await rightOf(c.helper.id)).toBeNull();
    expect((await audited(c.orgId)).at(-1)).toMatchObject({ action: 'approvals.approver_ended', userId: c.owner.id, entityId: c.helper.id });
  });

  it('two at the same moment cannot remove each other', async () => {
    const c = await companyOn();
    await name(c.holder.id, { userId: c.helper.id, isLicenceHolder: true, licenceNumber: '777' });
    const [a, b] = [(await rightOf(c.holder.id))!, (await rightOf(c.helper.id))!];
    const done = await Promise.all([api.call(c.holder.id, 'DELETE', `/approvals/approvers/${b.id}`), api.call(c.helper.id, 'DELETE', `/approvals/approvers/${a.id}`)]);
    expect(done.map((d) => d.status).sort()).toEqual([200, 403]);
    expect(await prisma.filingApprover.count({ where: { orgId: c.orgId, endedAt: null } })).toBe(1);
  });
});

describe('a change of what needs approval', () => {
  it('cancels what was asked for and given before, and forgets emergency sends when turned off', async () => {
    const c = await companyOn();
    await settings(c, c.holder.id, { emergencySend: true });
    const row = (status: string) => prisma.filingApproval.create({ data: { orgId: c.orgId, entityType: 'abi_document', entityId: randomUUID(), action: 'SEND', kind: 'REQUESTED', status, contentHash: 'x', content: {}, requestedByName: 'Pat', approverId: randomUUID(), decidedAt: new Date() } });
    const [asked, given, used] = [await row('REQUESTED'), await row('APPROVED'), await row('USED')];
    const now = async () => (await prisma.filingApproval.findMany({ where: { id: { in: [asked.id, given.id, used.id] } } })).map((a) => a.status).sort();
    await settings(c, c.holder.id, { emergencySend: false });
    expect(await now()).toEqual(['APPROVED', 'REQUESTED', 'USED']);
    await settings(c, c.holder.id, { emergencySend: true });
    await settings(c, c.holder.id, { scope: 'OFF' });
    expect(await now()).toEqual(['CANCELLED', 'CANCELLED', 'USED']);
    expect((await prisma.filingApproval.findUniqueOrThrow({ where: { id: asked.id } })).endedWhy).toBe('The approval settings changed.');
    expect(await orgNow(c)).toEqual({ approvalScope: 'OFF', emergencySend: false });
  });

  it('does not let an approval from before come back when its send turns out to have failed', async () => {
    const c = await companyOn();
    const entry = await makeEntry(c.orgId, c.user.id, c.filerCode);
    const send = (by: 'API' | 'APP') => transmitEntryNative({ docId: entry.id, orgId: c.orgId, userId: c.user.id, action: 'ADD', acknowledgeWarnings: true, sendAs: { by } });
    await send('API');
    const { id } = await prisma.filingApproval.findFirstOrThrow({ where: { entityId: entry.id } });
    await prisma.filingApproval.update({ where: { id }, data: { status: 'APPROVED', approverId: (await rightOf(c.holder.id))!.id, decidedAt: new Date() } });
    vi.mocked(cbpTransport.send).mockImplementationOnce(async () => {
      for (const scope of ['OFF', 'ENTRIES']) expect((await settings(c, c.holder.id, { scope })).status).toBe(200);
      throw new CbpTransportUnavailableError('refused');
    });
    await send('APP');
    expect((await prisma.filingApproval.findUniqueOrThrow({ where: { id } })).status).toBe('APPROVED'); // given back
    expect(await send('APP')).toMatchObject({ httpStatus: 409, body: { code: 'APPROVAL_NEEDED' } });
    expect(await send('API')).toMatchObject({ httpStatus: 409, body: { code: 'APPROVAL_NEEDED' } });
    expect((await prisma.filingApproval.findMany({ where: { entityId: entry.id } })).map((a) => a.status).sort()).toEqual(['CANCELLED', 'REQUESTED']);
  });

  it('with a new licence holder does not keep the approvers of the one before', async () => {
    const c = await companyOn();
    await name(c.holder.id, { userId: c.helper.id });
    await settings(c, c.holder.id, { scope: 'OFF' });
    expect((await api.call(c.owner.id, 'DELETE', `/organization/members/${c.holder.id}`)).status).toBe(200);
    expect((await turnOn({ ...c, holder: await person(c.orgId) })).status).toBe(200);
    expect(await rightOf(c.helper.id)).toBeNull();
  });

  it('waits for a send that already read the setting', async () => {
    const c = await companyOn();
    const order: string[] = [];
    let change!: Promise<unknown>;
    await prisma.$transaction(async (tx) => {
      await lockApprovals(tx, c.orgId);
      change = settings(c, c.holder.id, { scope: 'OFF' }).then(() => order.push('changed'));
      await new Promise((r) => setTimeout(r, 300));
      order.push('sent');
    });
    await change;
    expect(order).toEqual(['sent', 'changed']);
  });

  it('is not written when its audit entry cannot be', async () => {
    const c = await companyOn();
    await expect(team.changeSettings(c.orgId, { userId: c.holder.id, userAgent: 'bad\u0000text' }, { scope: 'OFF' }, true)).rejects.toThrow();
    expect((await orgNow(c)).approvalScope).toBe('ENTRIES');
  });
});

describe('the right ends', () => {
  const ways: Array<[string, (c: Company, userId: string) => Promise<{ status: number }>]> = [
    ['removed from the team', (c, id) => api.call(c.owner.id, 'DELETE', `/organization/members/${id}`)],
    ['deactivated by our staff', async (_c, id) => api.call((await staff()).id, 'PATCH', `/admin/users/${id}`, { isActive: false })],
    ['gone to another organization', async (_c, id) => {
      const [{ org, user }, { email }] = [await makeOrg(), await prisma.user.findUniqueOrThrow({ where: { id } })];
      const { token } = await prisma.orgInvitation.create({ data: { orgId: org.id, email, role: 'operator', token: randomUUID(), invitedById: user.id, expiresAt: new Date(Date.now() + 3_600_000) } });
      return api.call(id, 'POST', '/organization/accept-invite', { token });
    }],
    ['registered again', async (c, id) => {
      const { email } = await prisma.user.update({ where: { id }, data: { isActive: false } });
      const { token } = await prisma.orgInvitation.create({ data: { orgId: c.orgId, email, role: 'operator', token: randomUUID(), invitedById: c.owner.id, expiresAt: new Date(Date.now() + 3_600_000) } });
      return api.call(id, 'POST', '/auth/register', { email, password: 'Local-test-Passw0rd!', firstName: 'New', lastName: 'Person', inviteToken: token });
    }],
  ];

  it.each(ways)('when %s: what they approved does not count, also after they come back and are named again', async (_how, leave) => {
    const c = await companyOn();
    expect((await name(c.holder.id, { userId: c.helper.id })).status).toBe(200);
    const right = (await rightOf(c.helper.id))!;
    const entry = await makeEntry(c.orgId, c.user.id, c.filerCode);
    const send = (by: 'API' | 'APP') => transmitEntryNative({ docId: entry.id, orgId: c.orgId, userId: c.user.id, action: 'ADD', acknowledgeWarnings: true, sendAs: { by } });
    expect(await send('API')).toMatchObject({ body: { code: 'APPROVAL_NEEDED' } });
    await prisma.filingApproval.updateMany({ where: { entityId: entry.id }, data: { status: 'APPROVED', approverId: right.id, decidedAt: new Date() } });

    const left = await leave(c, c.helper.id);
    expect([200, 201]).toContain(left.status);
    expect(await prisma.filingApprover.findUniqueOrThrow({ where: { id: right.id } })).toMatchObject({ endedAt: expect.any(Date), endedReason: expect.any(String) });
    expect(await audited(c.orgId)).toContainEqual(expect.objectContaining({ action: 'approvals.approver_ended', entityId: c.helper.id }));

    await prisma.user.update({ where: { id: c.helper.id }, data: { orgId: c.orgId, isActive: true, mfaEnabled: true, emailVerified: true } });
    expect(await send('APP')).toMatchObject({ httpStatus: 409, body: { code: 'APPROVAL_VOID' } });
    expect((await name(c.holder.id, { userId: c.helper.id })).status).toBe(200);
    expect(await send('APP')).toMatchObject({ httpStatus: 409, body: { code: 'APPROVAL_VOID' } });
    expect(cbpTransport.send).not.toHaveBeenCalled();
  });

  it('but the team cannot take out its only licence holder; our staff can, with a reason, and name the next', async () => {
    const c = await companyOn();
    const operator = await staff();
    const approver = await person(c.orgId);
    await name(c.holder.id, { userId: approver.id });
    await settings(c, c.holder.id, { emergencySend: true });
    expect(await api.call(c.owner.id, 'DELETE', `/organization/members/${c.holder.id}`)).toMatchObject({ status: 409, body: { code: 'LAST_LICENCE_HOLDER' } });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: c.holder.id } })).isActive).toBe(true);
    const deactivate = (body: object) => api.call(operator.id, 'PATCH', `/admin/users/${c.holder.id}`, body);
    const nameNext = (userId = c.helper.id) => api.call(operator.id, 'POST', `/admin/organizations/${c.orgId}/licence-holder`, { userId, licenceNumber: '777', reason: 'The holder left the company' });
    expect(await nameNext()).toMatchObject({ status: 409, body: { code: 'LICENCE_HOLDER_EXISTS' } });
    expect(await deactivate({ isActive: false })).toMatchObject({ status: 409, body: { code: 'LAST_LICENCE_HOLDER' } });
    expect((await deactivate({ isActive: false, reason: 'Left the company, confirmed by phone' })).status).toBe(200);

    // Nothing that needs approval goes until there is one: no approver's own send, and no emergency.
    const entry = await makeEntry(c.orgId, c.user.id, c.filerCode);
    for (const [userId, sendAs] of [[approver.id, { by: 'APP' }], [c.user.id, { by: 'APP', emergencyReason: 'Ship is here' }], [c.user.id, { by: 'API' }]] as const) {
      expect(await transmitEntryNative({ docId: entry.id, orgId: c.orgId, userId, action: 'ADD', acknowledgeWarnings: true, sendAs })).toMatchObject({ httpStatus: 409, body: { code: 'NO_LICENCE_HOLDER' } });
    }
    expect(cbpTransport.send).not.toHaveBeenCalled();
    expect(await orgNow(c)).toEqual({ approvalScope: 'ENTRIES', emergencySend: false });
    // The owner does not get the decision back.
    expect(await settings(c, c.owner.id, { scope: 'OFF' })).toMatchObject({ status: 409, body: { code: 'NO_LICENCE_HOLDER' } });
    expect(await api.call(c.owner.id, 'POST', `/admin/organizations/${c.orgId}/licence-holder`, { userId: c.owner.id, licenceNumber: '1', reason: 'I want to' })).toMatchObject({ status: 403 });
    expect((await nameNext()).status).toBe(200);
    expect((await settings(c, c.helper.id, { emergencySend: true })).status).toBe(200);
    const said = await audited(c.orgId);
    expect(said).toContainEqual(expect.objectContaining({ userId: operator.id, entityId: c.holder.id, newValue: { reason: 'Left the company, confirmed by phone' } }));
    expect(said).toContainEqual(expect.objectContaining({ userId: operator.id, entityId: c.helper.id, newValue: expect.objectContaining({ reason: 'The holder left the company' }) }));
  });

  it('and somebody who ever had it is deactivated, not deleted', async () => {
    const c = await companyOn();
    const operator = await staff();
    expect(await api.call(operator.id, 'DELETE', `/admin/users/${c.holder.id}`)).toMatchObject({ status: 409, body: { code: 'user_has_activity' } });
    await expect(prisma.user.delete({ where: { id: c.holder.id } })).rejects.toThrow();
  });
});

it('a second click on an invitation finds the person already there', async () => {
  const [{ org, user }, c] = [await makeOrg(), await company()];
  const { token } = await prisma.orgInvitation.create({ data: { orgId: org.id, email: c.helper.email, role: 'operator', token: randomUUID(), invitedById: user.id, expiresAt: new Date(Date.now() + 3_600_000) } });
  const accept = () => api.call(c.helper.id, 'POST', '/organization/accept-invite', { token });
  const done = await Promise.all([accept(), accept()]);
  expect(done.every((d) => d.status < 500)).toBe(true);
  expect((await prisma.user.findUniqueOrThrow({ where: { id: c.helper.id } })).orgId).toBe(org.id);
});

it('an organization with approvals on cannot be moved to the legacy route', async () => {
  const c = await companyOn();
  const operator = await staff();
  const move = () => api.call(operator.id, 'PUT', `/admin/organizations/${c.orgId}/cbp`, { gateway: 'CC' });
  expect(await move()).toMatchObject({ status: 409, body: { code: 'APPROVALS_ON' } });
  expect((await prisma.orgCbpConfig.findUniqueOrThrow({ where: { orgId: c.orgId } })).gateway).toBe('NATIVE');
  await settings(c, c.holder.id, { scope: 'OFF' });
  expect((await move()).status).toBe(200);
});
