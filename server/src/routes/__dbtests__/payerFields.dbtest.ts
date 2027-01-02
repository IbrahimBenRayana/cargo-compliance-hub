/**
 * Who pays CBP statements (docs/specs/cbp-ach.md, task 5): the client's and
 * the org's ACH method, PMS, branch and refund set-up, and the payer unit
 * number. The PUN is shown as ••••12 to everyone, kept encrypted, and only
 * an owner or admin sets, changes or clears it. Made-up numbers only.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { serve } from '../../__dbtests__/http.js';
import { makeOrg } from '../../__dbtests__/fixtures.js';
import { env } from '../../config/env.js';
import { prisma } from '../../config/database.js';
import { orgPayerUnitNumber, clientPayerUnitNumber, sealPayerUnitNumbers } from '../../services/cbp/payer.js';
import clients from '../clients.js';
import organization from '../organization.js';

const PUN = '904417';
let api: Awaited<ReturnType<typeof serve>>;
const setting = env.CBP_STATEMENTS;
beforeAll(async () => { api = await serve({ '/clients': clients, '/organization': organization }); });
afterAll(async () => { env.CBP_STATEMENTS = setting; await api.stop(); await prisma.$disconnect(); });
beforeEach(() => { env.CBP_STATEMENTS = 'all'; });

async function broker() {
  const { org, user } = await makeOrg();
  await prisma.user.update({ where: { id: user.id }, data: { role: 'admin', emailVerified: true } });
  const operator = await prisma.user.create({ data: { orgId: org.id, role: 'operator', email: `op-${org.id}@example.test`, passwordHash: 'x', firstName: 'Op', lastName: 'Erator', emailVerified: true } });
  return { orgId: org.id, admin: user.id, operator: operator.id };
}
type B = Awaited<ReturnType<typeof broker>>;
const addClient = (b: B, as: string, client: object) => api.call(as, 'POST', '/clients', { client: { name: 'Acme Imports', ...client } });
const save = (as: string, id: string, version: number, client: object) => api.call(as, 'PUT', `/clients/${id}`, { version, client: { name: 'Acme Imports', ...client } });
/** Every column of the row, as text: where a PUN in the clear would show. */
const rowText = async (table: 'clients' | 'org_cbp_configs', id: string) =>
  JSON.stringify(await prisma.$queryRawUnsafe(`SELECT * FROM ${table} WHERE ${table === 'clients' ? 'id' : 'org_id'} = $1::uuid`, id));
const historyText = async (orgId: string) => JSON.stringify(await prisma.auditLog.findMany({ where: { orgId } }));

describe('a client\'s payer unit number', () => {
  it('an admin sets it; everyone then sees ••••17, and it is stored encrypted', async () => {
    const b = await broker();
    const res = await addClient(b, b.admin, { paymentType: '7', payerUnitNumber: PUN });
    expect(res.status).toBe(201);
    expect(res.body.client.payerUnitNumber).toBe('••••17');
    expect(res.text).not.toContain(PUN);
    const id = res.body.client.id;
    for (const as of [b.admin, b.operator]) {
      const read = await api.call(as, 'GET', `/clients/${id}`);
      expect(read.body.client.payerUnitNumber).toBe('••••17');
      expect(read.text).not.toContain(PUN);
    }
    expect(await rowText('clients', id)).not.toContain(PUN);
    expect(await clientPayerUnitNumber(b.orgId, id)).toBe(PUN);
  });

  it('a change is in the history by name, never by value', async () => {
    const b = await broker();
    const { body } = await addClient(b, b.admin, {});
    const res = await save(b.admin, body.client.id, 1, { payerUnitNumber: PUN });
    expect(res.status).toBe(200);
    const entry = await prisma.auditLog.findFirst({ where: { entityId: body.client.id, action: 'client.updated' } });
    expect(entry?.newValue).toMatchObject({ changed: ['payerUnitNumber'] });
    expect(await historyText(b.orgId)).not.toContain(PUN);
  });

  it('an operator saving the client keeps it, whether the form sends ••••17 back or nothing', async () => {
    const b = await broker();
    const { body } = await addClient(b, b.admin, { payerUnitNumber: PUN });
    const id = body.client.id;
    expect((await save(b.operator, id, 1, { notes: 'Calls on Mondays', payerUnitNumber: '••••17' })).status).toBe(200);
    expect((await save(b.operator, id, 2, { notes: 'Calls on Tuesdays' })).status).toBe(200);
    expect(await clientPayerUnitNumber(b.orgId, id)).toBe(PUN);
  });

  it.each([['sets', null, PUN], ['changes', PUN, '511203'], ['clears', PUN, null]])('an operator never %s it', async (_what, start, next) => {
    const b = await broker();
    const { body } = await addClient(b, b.admin, { payerUnitNumber: start });
    const res = await save(b.operator, body.client.id, 1, { payerUnitNumber: next });
    expect(res).toMatchObject({ status: 403, body: { code: 'PUN_NOT_ALLOWED', issues: [{ field: 'client.payerUnitNumber' }] } });
    expect(await clientPayerUnitNumber(b.orgId, body.client.id)).toBe(start);
  });

  it('an operator adding a client cannot give it one', async () => {
    const b = await broker();
    expect((await addClient(b, b.operator, { payerUnitNumber: PUN })).status).toBe(403);
    expect(await prisma.client.count({ where: { orgId: b.orgId } })).toBe(0);
  });

  it('an admin clears it', async () => {
    const b = await broker();
    const { body } = await addClient(b, b.admin, { payerUnitNumber: PUN });
    const res = await save(b.admin, body.client.id, 1, { payerUnitNumber: null });
    expect(res.body.client.payerUnitNumber).toBeNull();
    expect(await clientPayerUnitNumber(b.orgId, body.client.id)).toBeNull();
  });

  it('one stored in the clear before is sealed once, and stays the same number', async () => {
    const b = await broker();
    const { body } = await addClient(b, b.admin, {});
    await prisma.$executeRaw`UPDATE clients SET payer_unit_number = ${PUN} WHERE id = ${body.client.id}::uuid`;
    expect(await sealPayerUnitNumbers()).toBeGreaterThanOrEqual(1);
    expect(await sealPayerUnitNumbers()).toBe(0);
    expect(await rowText('clients', body.client.id)).not.toContain(PUN);
    expect(await clientPayerUnitNumber(b.orgId, body.client.id)).toBe(PUN);
    expect((await api.call(b.admin, 'GET', `/clients/${body.client.id}`)).body.client.payerUnitNumber).toBe('••••17');
  });

  it('one that no longer opens (the key was replaced) is replaced by a new one, and a moved one does not open', async () => {
    const b = await broker();
    const { body } = await addClient(b, b.admin, { payerUnitNumber: PUN });
    const other = (await addClient(b, b.admin, { name: 'Other Co' })).body.client.id;
    const { payerUnitNumberEnc } = await prisma.client.findUniqueOrThrow({ where: { id: body.client.id } });
    // Sealed for one client, it does not open on another's row.
    await prisma.client.update({ where: { id: other }, data: { payerUnitNumberEnc, payerUnitNumberLast2: '17' } });
    await expect(clientPayerUnitNumber(b.orgId, other)).rejects.toThrow();
    const res = await save(b.admin, other, 1, { name: 'Other Co', payerUnitNumber: '123456' });
    expect(res.status).toBe(200);
    expect(res.body.client.payerUnitNumber).toBe('••••56');
    expect(await clientPayerUnitNumber(b.orgId, other)).toBe('123456');
  });

  it('another org cannot read it', async () => {
    const b = await broker();
    const { body } = await addClient(b, b.admin, { payerUnitNumber: PUN });
    expect(await clientPayerUnitNumber((await broker()).orgId, body.client.id)).toBeNull();
  });
});

describe('a client\'s statement payment details', () => {
  const details = { achMethod: 'DEBIT', pmsEnrolled: true, statementBranch: 'a1', achRefundSetUp: false, brokerPaysStatements: true };

  it('are kept, and a form that does not show them leaves them as they are', async () => {
    const b = await broker();
    const res = await addClient(b, b.operator, details);
    expect(res.body.client).toMatchObject({ ...details, statementBranch: 'A1' });
    const id = res.body.client.id;
    await save(b.operator, id, 1, { notes: 'No statement fields on this screen' });
    expect((await api.call(b.operator, 'GET', `/clients/${id}`)).body.client).toMatchObject({ ...details, statementBranch: 'A1' });
    const next = await save(b.operator, id, 2, { achMethod: 'CREDIT', pmsEnrolled: null, statementBranch: '' });
    expect(next.body.client).toMatchObject({ achMethod: 'CREDIT', pmsEnrolled: null, statementBranch: null, achRefundSetUp: false });
  });

  it.each([[{ achMethod: 'WIRE' }, 'achMethod'], [{ statementBranch: 'ABC' }, 'statementBranch'], [{ statementBranch: 'a-' }, 'statementBranch']])('says which field is wrong: %j', async (client, field) => {
    const b = await broker();
    expect(await addClient(b, b.operator, client)).toMatchObject({ status: 422, body: { issues: [{ field: `client.${field}` }] } });
  });
});

describe('the org\'s own statement payment details (Settings, CBP)', () => {
  const patch = (as: string, body: object) => api.call(as, 'PATCH', '/organization/cbp/statements', body);

  it('an admin sets them; the PUN reads ••••17 and is stored encrypted', async () => {
    const b = await broker();
    const res = await patch(b.admin, { achMethod: 'DEBIT', pmsEnrolled: false, statementBranch: '01', achRefundSetUp: true, payerUnitNumber: PUN });
    expect(res.status).toBe(200);
    expect(res.text).not.toContain(PUN);
    const read = await api.call(b.operator, 'GET', '/organization/cbp');
    expect(read.body.cbp.statements).toEqual({ achMethod: 'DEBIT', pmsEnrolled: false, statementBranch: '01', achRefundSetUp: true, payerUnitNumber: '••••17' });
    expect(read.text).not.toContain(PUN);
    expect(await rowText('org_cbp_configs', b.orgId)).not.toContain(PUN);
    expect(await orgPayerUnitNumber(b.orgId)).toBe(PUN);
    expect(await historyText(b.orgId)).not.toContain(PUN);
    expect(await historyText(b.orgId)).toContain('payerUnitNumber');
  });

  it('a field left out stays as it is', async () => {
    const b = await broker();
    await patch(b.admin, { achMethod: 'CREDIT', payerUnitNumber: PUN });
    await patch(b.admin, { pmsEnrolled: true });
    expect((await api.call(b.admin, 'GET', '/organization/cbp')).body.cbp.statements).toMatchObject({ achMethod: 'CREDIT', pmsEnrolled: true, payerUnitNumber: '••••17' });
  });

  it('only an owner or admin', async () => {
    const b = await broker();
    expect((await patch(b.operator, { achMethod: 'DEBIT' })).status).toBe(403);
  });

  it('while CBP_STATEMENTS is off: not there to change, and not shown', async () => {
    const b = await broker();
    env.CBP_STATEMENTS = 'off';
    expect((await patch(b.admin, { achMethod: 'DEBIT' })).status).toBe(404);
    expect((await api.call(b.admin, 'GET', '/organization/cbp')).body.cbp.statements).toBeUndefined();
  });

  it.each([[{ payerUnitNumber: '12' }], [{ achMethod: 'WIRE' }], [{ unknown: 1 }]])('refuses %j and names the field', async (body) => {
    const b = await broker();
    const res = await patch(b.admin, body);
    expect(res.status).toBe(422);
    expect(res.body.issues[0].field).toBeTruthy();
  });
});
