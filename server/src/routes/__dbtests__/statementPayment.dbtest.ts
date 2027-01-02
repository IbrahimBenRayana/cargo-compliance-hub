/** An entry's statement payment, checked against who pays it, at review and at send (docs/specs/cbp-ach.md). */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { serve } from '../../__dbtests__/http.js';
import { makeEntry, makeOrg } from '../../__dbtests__/fixtures.js';
import { prisma } from '../../config/database.js';
import { env } from '../../config/env.js';
import { CAPABILITIES } from '../../config/plans.js';
import * as entitlements from '../../services/entitlements.js';
import { importerNumberOf } from '../../services/clients/clients.js';
import { clientOwner, sealPun } from '../../services/cbp/payer.js';
import abiDocuments from '../abiDocuments.js';

let api: Awaited<ReturnType<typeof serve>>;
const setting = env.CBP_STATEMENTS;
beforeAll(async () => {
  vi.spyOn(entitlements, 'getOrgEntitlements').mockResolvedValue({ hasActiveTier: true, canFile: true, entryPricingSet: true, capabilities: Object.values(CAPABILITIES) } as never);
  api = await serve({ '/entry': abiDocuments });
});
beforeEach(() => { env.CBP_STATEMENTS = 'all'; });
afterAll(async () => { env.CBP_STATEMENTS = setting; await api.stop(); await prisma.$disconnect(); });

/** A broker, a client, and an entry for it paid by `payment`. */
async function setup(payment: object, client: object = {}) {
  const { org, user, filerCode } = await makeOrg();
  await prisma.user.update({ where: { id: user.id }, data: { role: 'owner', emailVerified: true } });
  const c = await prisma.client.create({ data: { orgId: org.id, createdById: user.id, name: 'Acme Imports', ...client } as never });
  const entry = await makeEntry(org.id, user.id, filerCode, { clientId: c.id });
  const payload = entry.payload as Record<string, any>;
  await prisma.abiDocument.update({ where: { id: entry.id }, data: { payload: { ...payload, ior: { ...payload.ior, usIorAttested: true }, payment: { preliminaryStatementDate: '20270115', ...payment } } } });
  const preflight = async () => (await api.call(user.id, 'POST', `/entry/${entry.id}/preflight`)).body;
  return { org, user, client: c, entry, preflight, send: () => api.call(user.id, 'POST', `/entry/${entry.id}/send`, { acknowledgeWarnings: true }) };
}
const refused = (message: string) => ({ ready: false, code: 'STATEMENT_PAYMENT_REFUSED', issues: [expect.objectContaining({ field: 'payment.typeCode', message: expect.stringContaining(message) })] });

describe('statement payment at review', () => {
  it('ACH Debit without a payer unit number is refused, and sending it too', async () => {
    const s = await setup({ typeCode: 3 }, { achMethod: 'DEBIT' });
    expect(await s.preflight()).toMatchObject(refused('Acme Imports pays by ACH Debit and has no payer unit number'));
    expect((await s.send()).body).toMatchObject({ code: 'STATEMENT_PAYMENT_REFUSED' });
    expect(await prisma.cbpTransmission.count({ where: { orgId: s.org.id } })).toBe(0);
  });

  it('with the number on file it goes', async () => {
    const s = await setup({ typeCode: 3 }, { achMethod: 'DEBIT' });
    await prisma.client.update({ where: { id: s.client.id }, data: sealPun(clientOwner(s.client.id), '904417') });
    expect(await s.preflight()).toMatchObject({ ready: true });
  });

  it('a periodic monthly type for a client not set up for it', async () => {
    const s = await setup({ typeCode: 7, periodicStatementMonth: '02' }, { achMethod: 'NONE' });
    expect(await s.preflight()).toMatchObject(refused('not marked as set up for periodic monthly statements'));
    await prisma.client.update({ where: { id: s.client.id }, data: { pmsEnrolled: true } });
    expect(await s.preflight()).toMatchObject({ ready: true });
  });

  it('ACH Credit on a daily statement that owes duty', async () => {
    const s = await setup({ typeCode: 3 }, { achMethod: 'CREDIT' });
    expect(await s.preflight()).toMatchObject(refused('ACH Credit, which cannot pay a daily statement'));
  });

  it('types 2 and 6 are paid by the broker: its own details count, not the client\'s', async () => {
    const s = await setup({ typeCode: 2 }, { achMethod: 'DEBIT' });
    expect(await s.preflight()).toMatchObject({ ready: true });
    await prisma.orgCbpConfig.update({ where: { orgId: s.org.id }, data: { achMethod: 'DEBIT' } });
    expect(await s.preflight()).toMatchObject(refused('Your company pays by ACH Debit'));
  });

  it('a client the broker pays for is checked against the broker', async () => {
    const s = await setup({ typeCode: 3 }, { achMethod: 'DEBIT', brokerPaysStatements: true });
    await prisma.orgCbpConfig.update({ where: { orgId: s.org.id }, data: { achMethod: 'CREDIT' } });
    expect(await s.preflight()).toMatchObject(refused('Your company pays by ACH Credit'));
  });

  it('with no client chosen, the one with the importer number is checked', async () => {
    const s = await setup({ typeCode: 3 }, { achMethod: 'DEBIT' });
    await prisma.abiDocument.update({ where: { id: s.entry.id }, data: { clientId: null } });
    const number = importerNumberOf((s.entry.payload as any).ior.number)!.number;
    await prisma.clientImporterNumber.create({ data: { orgId: s.org.id, clientId: s.client.id, number, numberType: 'EI', isMain: true } as never });
    expect(await s.preflight()).toMatchObject(refused('Acme Imports pays by ACH Debit'));
  });

  it('while CBP_STATEMENTS is off nothing is refused for it, and type 1 never is', async () => {
    const s = await setup({ typeCode: 3 }, { achMethod: 'DEBIT' });
    env.CBP_STATEMENTS = 'off';
    expect(await s.preflight()).toMatchObject({ ready: true });
    env.CBP_STATEMENTS = 'all';
    await prisma.abiDocument.update({ where: { id: s.entry.id }, data: { payload: { ...(s.entry.payload as object), ior: { ...(s.entry.payload as any).ior, usIorAttested: true }, payment: { typeCode: 1 } } } });
    expect(await s.preflight()).toMatchObject({ ready: true });
  });
});
