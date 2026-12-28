/** The client a person chose for a filing: kept beside it, and asked about before the send. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { serve } from '../../__dbtests__/http.js';
import { makeEntry, makeIsf, makeOrg } from '../../__dbtests__/fixtures.js';
import { prisma } from '../../config/database.js';
import { CAPABILITIES } from '../../config/plans.js';
import { clientWarnings } from '../../services/clients/readiness.js';
import { isfEditsToRow } from '../../services/cbp/isfLifecycle.js';
import { today } from '../../services/clients/powerDates.js';
import * as entitlements from '../../services/entitlements.js';
import abiDocuments from '../abiDocuments.js';
import filings from '../filings.js';

vi.mock('../../middleware/rateLimiter.js', async (original) =>
  Object.fromEntries(Object.keys(await original<object>()).map((name) => [name, (_req: unknown, _res: unknown, next: () => void) => next()])));

let api: Awaited<ReturnType<typeof serve>>;
beforeAll(async () => {
  vi.spyOn(entitlements, 'getOrgEntitlements').mockResolvedValue({ hasActiveTier: true, canFile: true, entryPricingSet: true, capabilities: Object.values(CAPABILITIES) } as never);
  api = await serve({ '/isf': filings, '/entry': abiDocuments });
});
afterAll(async () => { await api.stop(); await prisma.$disconnect(); });

type Json = Record<string, any>;
const [ACME, OTHER, OURS] = ['12-3456789', '98-7654321', '55-5555555'];
const day = (n: number) => new Date(today().getTime() + n * 86_400_000);

async function broker() {
  const made = await makeOrg();
  const [orgId, userId] = [made.org.id, made.user.id];
  await prisma.organization.update({ where: { id: orgId }, data: { iorNumber: OURS } });
  await prisma.user.update({ where: { id: userId }, data: { role: 'owner', emailVerified: true, isPlatformAdmin: true } });
  const add = async (name: string, number: string | null, { power = true, ...more }: Json = {}) => {
    const c = await prisma.client.create({ data: { orgId, name, legalForm: 'CORPORATION', ...more, ...(number && { numbers: { create: [{ number, numberType: 'EI', isMain: true }] } }) }, include: { numbers: true } });
    if (power) await prisma.clientPowerOfAttorney.create({ data: { orgId, clientId: c.id, kind: 'GENERAL', signerName: 'A. Signer', signedOn: day(-100) } });
    if (number) await prisma.clientBond.create({ data: { orgId, clientId: c.id, numberId: c.numbers[0].id, type: 'CONTINUOUS', activity: '1', suretyCode: '036', amount: 50000, effectiveOn: day(-100) } });
    return c.id;
  };
  const call = (method: string, path: string, body?: Json) => api.call(userId, method as never, path, body);
  const ask = (filing: Json) => clientWarnings({ orgId, userId }, { importerNumber: ACME, continuousBond: {}, ...filing } as never);
  return { orgId, userId, filerCode: made.filerCode, add, call, ask };
}
const codes = (list: Array<{ code: string }>) => list.map((w) => w.code);

describe('the check before a send', () => {
  it('asks nothing more when the importer number is the chosen client\'s', async () => {
    const b = await broker();
    const clientId = await b.add('Acme Imports', ACME);
    expect(await b.ask({ clientId })).toEqual([]);
  });

  it('says so when the importer number belongs to another client, and looks at that one\'s file', async () => {
    const b = await broker();
    const clientId = await b.add('Acme Imports', ACME);
    const other = await b.add('Other Imports', OTHER, { power: false });
    const said = await b.ask({ clientId, importerNumber: OTHER });
    expect(codes(said)).toEqual(['CLIENT_DIFFERS', 'POWER_NOT_ON_FILE']);
    expect(said[0]).toMatchObject({ clientId: other, message: 'Acme Imports is chosen as the client, but the importer number ••-•••4321 belongs to Other Imports.' });
  });

  it('a number on nobody\'s file: says it is not the chosen client\'s, and still looks at its power of attorney', async () => {
    const b = await broker();
    const clientId = await b.add('Acme Imports', ACME, { power: false });
    const said = await b.ask({ clientId, importerNumber: OTHER });
    expect(codes(said)).toEqual(['CLIENT_NOT_ON_FILE', 'POWER_NOT_ON_FILE']);
    expect(said[0]).toMatchObject({ clientId, message: expect.stringContaining('Acme Imports does not have the importer number ••-•••4321 on file') });
  });

  it('under the broker\'s own number: the chosen client\'s power of attorney, never its bond', async () => {
    const b = await broker();
    const clientId = await b.add('Acme Imports', null, { power: false });
    expect(codes(await b.ask({ clientId, importerNumber: OURS }))).toEqual(['POWER_NOT_ON_FILE']);
    expect(await b.ask({ importerNumber: OURS })).toEqual([]);
    expect(await b.ask({ clientId: await b.add('Good Imports', null), importerNumber: OURS })).toEqual([]);
    // The broker keeps a file on itself.
    expect(await b.ask({ clientId: await b.add('Us', OURS, { power: false }), importerNumber: OURS })).toEqual([]);
  });

  it('an entry that does not name its principal is about the chosen client', async () => {
    const b = await broker();
    const clientId = await b.add('Acme Imports', null, { power: false });
    const ours = { importerNumber: OURS, continuousBond: undefined, forPrincipal: {} };
    expect(codes(await b.ask(ours))).toEqual(['CLIENT_NOT_NAMED']);
    expect(codes(await b.ask({ ...ours, clientId }))).toEqual(['POWER_NOT_ON_FILE']);
    // The broker's file on itself names nobody.
    expect(codes(await b.ask({ ...ours, clientId: await b.add('Us', OURS) }))).toEqual(['CLIENT_NOT_NAMED']);
  });

  it('says so when the chosen client is archived', async () => {
    const b = await broker();
    const clientId = await b.add('Acme Imports', ACME, { archivedAt: new Date() });
    expect(codes(await b.ask({ clientId, importerNumber: OURS }))).toEqual(['CLIENT_ARCHIVED']);
  });

  it('is what a send of an ISF and of an entry asks', async () => {
    const b = await broker();
    const clientId = await b.add('Acme Imports', ACME, { power: false });
    const isf = await makeIsf(b.orgId, b.userId, { importerNumber: OURS, clientId });
    expect(codes((await b.call('POST', `/isf/${isf.id}/submit`, {})).body.warnings)).toEqual(['POWER_NOT_ON_FILE']);
    const entry = await makeEntry(b.orgId, b.userId, b.filerCode);
    const p = entry.payload as Json;
    await prisma.abiDocument.update({ where: { id: entry.id }, data: { clientId, payload: { ...p, ior: { ...p.ior, number: OURS, usIorAttested: true } } } });
    expect(codes((await b.call('POST', `/entry/${entry.id}/preflight`)).body.warnings)).toEqual(['POWER_NOT_ON_FILE']);
  });

  it('an amendment to another importer goes by its number, and no longer names the chosen client', async () => {
    const b = await broker();
    const clientId = await b.add('Acme Imports', ACME, { power: false });
    await b.add('Other Imports', OTHER);
    const isf = await makeIsf(b.orgId, b.userId, { importerNumber: ACME, clientId, status: 'accepted', cbpState: 'ON_FILE', cbpTransactionId: 'S7P-26122700001', isfFilerCode: 'S7P' });
    const same = await b.call('POST', `/isf/${isf.id}/amend`, { vesselName: 'OTHER STAR' });
    expect(codes(same.body.warnings)).toEqual(['POWER_NOT_ON_FILE']);
    expect(await b.call('POST', `/isf/${isf.id}/amend`, { importerNumber: OTHER })).toMatchObject({ status: 202 });
    // What CBP's yes writes onto the filing.
    expect(isfEditsToRow({ importerNumber: OTHER }, isf)).toMatchObject({ clientId: null });
    expect(isfEditsToRow({ vesselName: 'X', importerNumber: '12-345678900' }, isf)).not.toHaveProperty('clientId');
  });
});

describe('the choice', () => {
  it('is kept with an ISF, changed, cleared, and raises its version', async () => {
    const b = await broker();
    const clientId = await b.add('Acme Imports', ACME);
    const made = await b.call('POST', '/isf', { filingType: 'ISF-10', clientId });
    expect(made).toMatchObject({ status: 201, body: { clientId } });
    const cleared = await b.call('PATCH', `/isf/${made.body.id}`, { clientId: null });
    expect(cleared.body).toMatchObject({ clientId: null, version: made.body.version + 1 });
    expect((await b.call('PATCH', `/isf/${made.body.id}`, { clientId })).body).toMatchObject({ clientId });
    // Left out, it stays.
    expect((await b.call('PATCH', `/isf/${made.body.id}`, { importerName: 'Acme' })).body).toMatchObject({ clientId });
    expect((await b.call('POST', `/isf/${made.body.id}/duplicate`)).body).toMatchObject({ clientId });
  });

  it('is kept with an entry beside its data, and comes along from the ISF', async () => {
    const b = await broker();
    const [clientId, other] = [await b.add('Acme Imports', ACME), await b.add('Other Imports', OTHER)];
    const made = await b.call('POST', '/entry', { payload: { entryType: '01' }, clientId });
    expect(made).toMatchObject({ status: 201, body: { data: { clientId } } });
    expect(made.body.data.payload).not.toHaveProperty('clientId');
    const { id, version } = made.body.data;
    expect((await b.call('PATCH', `/entry/${id}`, { payload: {}, clientId: null })).body.data).toMatchObject({ clientId: null, version: version + 1 });
    expect((await b.call('PATCH', `/entry/${id}`, { payload: {}, clientId })).body.data).toMatchObject({ clientId });
    expect((await b.call('PATCH', `/entry/${id}`, { payload: { entryType: '11' } })).body.data).toMatchObject({ clientId });
    const isf = await makeIsf(b.orgId, b.userId, { clientId });
    expect((await b.call('POST', '/entry', { payload: {}, filingId: isf.id })).body.data).toMatchObject({ clientId });
    const isf3 = await makeIsf(b.orgId, b.userId, { clientId });
    expect((await b.call('POST', '/entry', { payload: { ior: { number: OTHER } }, filingId: isf3.id })).body.data).toMatchObject({ clientId: null });
    const isf2 = await makeIsf(b.orgId, b.userId, { clientId });
    expect((await b.call('POST', '/entry', { payload: { ior: { number: OTHER } }, filingId: isf2.id, clientId: other })).body.data).toMatchObject({ clientId: other });
  });

  it('of several house bills: one with its own importer is left to its number', async () => {
    const b = await broker();
    const clientId = await b.add('Acme Imports', ACME);
    const made = await b.call('POST', '/isf/consolidation', {
      filingType: 'ISF-10', masterBol: 'MAEU1', importerNumber: ACME, clientId, consolidationMode: 'lcl',
      houseBills: ['H1', 'H2', 'H3'], perHbl: [{}, { importerNumber: OTHER }, { importerNumber: ACME }],
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const rows = await prisma.filing.findMany({ where: { orgId: b.orgId }, orderBy: { houseBol: 'asc' } });
    expect(rows.map((r) => r.clientId)).toEqual([clientId, null, clientId]);
  });

  it('can only be one of the broker\'s own clients', async () => {
    const [b, stranger] = [await broker(), await broker()];
    const clientId = await stranger.add('Acme Imports', ACME, { power: false });
    await b.add('Mine', OTHER); // without any file, nothing is checked
    const isf = await makeIsf(b.orgId, b.userId, {});
    const entry = await makeEntry(b.orgId, b.userId, b.filerCode);
    for (const [method, path, body] of [
      ['POST', '/isf', { filingType: 'ISF-10' }], ['PATCH', `/isf/${isf.id}`, {}],
      ['POST', '/isf/consolidation', { filingType: 'ISF-10', masterBol: 'M', houseBills: ['H1', 'H2'] }],
      ['POST', '/entry', { payload: {} }], ['PATCH', `/entry/${entry.id}`, { payload: {} }],
    ] as const) {
      expect(await b.call(method, path, { ...body, clientId }), path).toMatchObject({ status: 422, body: { code: 'CLIENT_NOT_FOUND' } });
    }
    await expect(prisma.filing.update({ where: { id: isf.id }, data: { clientId } })).rejects.toThrow();
    expect(await clientWarnings(b, { importerNumber: OURS, clientId })).toEqual([]);
  });

  it('does not keep an organization from being deleted', async () => {
    const b = await broker();
    await makeIsf(b.orgId, b.userId, { clientId: await b.add('Acme Imports', ACME) });
    await prisma.$executeRaw`DELETE FROM organizations WHERE id = ${b.orgId}::uuid`;
    expect(await prisma.filing.count({ where: { orgId: b.orgId } })).toBe(0);
  });
});
