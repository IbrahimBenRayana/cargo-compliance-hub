/** A client's customs bonds: which importer number each covers, for how much, and until when. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serve } from '../../__dbtests__/http.js';
import { makeOrg } from '../../__dbtests__/fixtures.js';
import { prisma } from '../../config/database.js';
import { asDay, today } from '../../services/clients/powerDates.js';
import clients from '../clients.js';

let api: Awaited<ReturnType<typeof serve>>;
beforeAll(async () => { api = await serve({ '/api/v1/clients': clients }); });
afterAll(async () => { await api.stop(); await prisma.$disconnect(); });

const day = (n: number) => asDay(new Date(today().getTime() + n * 86_400_000));
const BOND = { type: 'CONTINUOUS', activity: '1', suretyCode: '036', bondNumber: null, amount: '50,000', effectiveOn: '2025-03-01', terminatedOn: null, usedFor: null };

async function broker(role = 'operator') {
  const { org } = await makeOrg();
  const user = (as: string) => prisma.user.create({ data: { orgId: org.id, role: as, email: `${as}-${randomUUID()}@example.test`, passwordHash: 'x', firstName: as, lastName: 'Test' } });
  const me = await user(role);
  const makeClient = async (number: string) => prisma.client.create({ data: { orgId: org.id, name: `Importer ${number}`, numbers: { create: [{ number, numberType: 'EI', isMain: true }] } }, include: { numbers: true } });
  const client = await makeClient('12-3456789');
  const numberId = client.numbers[0].id;
  const call = (method: string, p = '', body?: unknown, as = me.id) => api.call(as, method, `/api/v1/clients/${client.id}${p}`, body);
  const post = (over: object = {}, id: string = randomUUID()) => call('POST', '/bonds', { id, bond: { ...BOND, numberId, ...over } });
  const add = async (over: object = {}) => {
    const res = await post(over);
    expect(res.status, res.text).toBe(201);
    return res.body.bond;
  };
  const list = async () => (await call('GET', '/bonds')).body.bonds;
  return { orgId: org.id, me: me.id, user, client, numberId, makeClient, call, post, add, list };
}

describe('adding one', () => {
  it('keeps what was entered, for one importer number, and never writes that number in the history', async () => {
    const b = await broker();
    const bond = await b.add({ suretyCode: ' 036 ', bondNumber: ' 25a 000123 ', amount: ' $1,250,000 ' });
    const kept = { numberId: b.numberId, type: 'CONTINUOUS', activity: '1', suretyCode: '036', bondNumber: '25A000123', amount: 1_250_000, effectiveOn: '2025-03-01', terminatedOn: null, usedFor: null, status: 'active', version: 1, files: [] };
    expect(bond).toMatchObject(kept);
    expect(await b.list()).toMatchObject([kept]);
    const history = await prisma.auditLog.findMany({ where: { orgId: b.orgId } });
    expect(history).toMatchObject([{ action: 'bond.added', entityId: bond.id, userId: b.me, newValue: { importerNumber: '••-•••6789', amount: 1_250_000, suretyCode: '036' } }]);
    expect(JSON.stringify(history)).not.toContain('3456789');
  });

  it.each([
    [{ numberId: '' }, 'numberId'], [{ numberId: undefined }, 'numberId'], [{ type: '' }, 'type'], [{ activity: '99' }, 'activity'], [{ suretyCode: '36' }, 'suretyCode'], [{ suretyCode: '' }, 'suretyCode'], [{ bondNumber: 'A/1' }, 'bondNumber'],
    [{ amount: '' }, 'amount'], [{ amount: null }, 'amount'], [{ amount: '50,00' }, 'amount'], [{ amount: '50.000' }, 'amount'], [{ amount: '50000.50' }, 'amount'], [{ amount: '99' }, 'amount'], [{ amount: '-50000' }, 'amount'], [{ amount: '5e4' }, 'amount'], [{ amount: '1000000000' }, 'amount'],
    [{ amount: '50 00' }, 'amount'], [{ amount: '0,500' }, 'amount'], [{ bondNumber: 'A'.repeat(36) }, 'bondNumber'], [{ usedFor: 'x'.repeat(256), type: 'SINGLE' }, 'usedFor'],
    [{ terminatedOn: '2127-01-01' }, 'terminatedOn'], [{ effectiveOn: '' }, 'effectiveOn'], [{ effectiveOn: '0205-01-01' }, 'effectiveOn'], [{ effectiveOn: day(800) }, 'effectiveOn'], [{ terminatedOn: '2025-02-28' }, 'terminatedOn'], [{ terminatedOn: '2026-02-30' }, 'terminatedOn'],
  ])('says which field is wrong: %j', async (over: object, field: string) => {
    const b = await broker();
    expect(await b.post(over)).toMatchObject({ status: 422, body: { issues: [{ field: `bond.${field}`, message: expect.stringMatching(/^[A-Z][a-z ].*\.$/) }] } });
    expect(await b.list()).toEqual([]);
  });

  it.each(['50000', '50,000', '$50,000', '$ 50,000.00', '50000.00', 50000])('reads %j as fifty thousand dollars', async (amount) => {
    expect(await (await broker()).add({ amount })).toMatchObject({ amount: 50_000 });
  });

  it("refuses another client's importer number, and another company's", async () => {
    const b = await broker();
    const sibling = await b.makeClient('98-7654321');
    const stranger = await broker();
    for (const numberId of [sibling.numbers[0].id, stranger.numberId, randomUUID()]) {
      expect(await b.post({ numberId })).toMatchObject({ status: 422, body: { code: 'INVALID', issues: [{ field: 'bond.numberId' }] } });
    }
    const bond = await b.add();
    expect((await b.call('PUT', `/bonds/${bond.id}`, { version: 1, bond: { ...BOND, numberId: sibling.numbers[0].id } })).status).toBe(422);
  });

  it('one for a single shipment has no end, and says what it was for', async () => {
    const b = await broker();
    expect(await b.add({ type: 'SINGLE', activity: '16', amount: 10000, terminatedOn: day(5), usedFor: ' MAEU123456789 ' })).toMatchObject({ status: 'single', terminatedOn: null, usedFor: 'MAEU123456789' });
    expect(await b.add({ usedFor: 'left over from before' })).toMatchObject({ usedFor: null });
  });

  it('sent again after a lost answer, it is added once', async () => {
    const b = await broker();
    const id = randomUUID();
    expect((await Promise.all([b.post({}, id), b.post({}, id)])).map((a) => a.status).sort()).toEqual([200, 201]);
    expect(await b.list()).toHaveLength(1);
  });
});

it('a continuous one counts through the day it is terminated, and not after', async () => {
  const b = await broker();
  expect(await b.add({ terminatedOn: day(-1) })).toMatchObject({ status: 'ended' });
  expect(await b.add({ terminatedOn: day(0) })).toMatchObject({ status: 'ending' });
  expect(await b.add({ effectiveOn: day(1) })).toMatchObject({ status: 'upcoming' });
  expect(await b.add({ effectiveOn: day(0) })).toMatchObject({ status: 'active' });
  // It renews by itself: age does not end it.
  expect(await b.add({ effectiveOn: '2001-01-01' })).toMatchObject({ status: 'active' });
  expect((await b.list()).at(-1)).toMatchObject({ status: 'ended' });
});

describe('when the importer numbers change', () => {
  const save = (b: Awaited<ReturnType<typeof broker>>, numbers: object[]) => b.call('PUT', '', { version: 1, client: { name: 'Importer', numbers } });

  it('a corrected number keeps its bond', async () => {
    const b = await broker();
    await b.add();
    expect((await save(b, [{ id: b.numberId, number: '12-3456780' }])).status).toBe(200);
    expect(await b.list()).toMatchObject([{ numberId: b.numberId }]);
  });

  it('a removed one leaves the bond on file without a number', async () => {
    const b = await broker();
    const bond = await b.add();
    expect((await save(b, [])).status).toBe(200);
    expect(await b.list()).toMatchObject([{ id: bond.id, numberId: null, amount: 50_000 }]);
  });

  it('one that is gone can still be ended, and its history says which it was', async () => {
    const b = await broker();
    const bond = await b.add();
    await save(b, []);
    const at = { version: 2, bond: { ...BOND, numberId: null, terminatedOn: '2026-01-31' } };
    expect(await b.call('PUT', `/bonds/${bond.id}`, at)).toMatchObject({ status: 200, body: { bond: { numberId: null, status: 'ended' } } });
    expect(await prisma.auditLog.findFirst({ where: { orgId: b.orgId, action: 'bond.number_removed' } })).toMatchObject({ entityId: bond.id, userId: b.me, newValue: { was: { importerNumber: '••-•••6789' } } });
    // Only for such a one.
    expect((await b.post({ numberId: null })).status).toBe(422);
  });

  it('corrected to a number that was there already, its bond follows; other bonds stay with their number', async () => {
    const b = await broker();
    const two = await prisma.clientImporterNumber.create({ data: { orgId: b.orgId, clientId: b.client.id, number: '98-7654321', numberType: 'EI', isMain: false } });
    const [typo, right] = [await b.add(), await b.add({ numberId: two.id, activity: '16' })];
    expect((await save(b, [{ id: b.numberId, number: '98-7654321' }])).status).toBe(200);
    const at = Object.fromEntries((await b.list()).map((x: { id: string; numberId: string }) => [x.id, x.numberId]));
    expect(at).toEqual({ [typo.id]: two.id, [right.id]: two.id });
    expect(await prisma.auditLog.findMany({ where: { orgId: b.orgId, action: 'bond.number_corrected' } })).toMatchObject([{ entityId: typo.id, newValue: { was: { importerNumber: '••-•••6789' }, importerNumber: '••-•••4321' } }]);
  });

  it('both at once: neither fails and no bond points at a number that is gone', async () => {
    for (let i = 0; i < 8; i++) {
      const b = await broker();
      const bond = await b.add();
      const [client, edit, added] = await Promise.all([save(b, []), b.call('PUT', `/bonds/${bond.id}`, { version: 1, bond: { ...BOND, numberId: b.numberId, amount: 60000 } }), b.post()]);
      expect(client.status).toBe(200);
      expect([200, 409, 422]).toContain(edit.status);
      expect([201, 422]).toContain(added.status);
      expect((await b.list()).every((x: { numberId: unknown }) => x.numberId === null)).toBe(true);
    }
  });
});

it('no full importer number in what a viewer reads, nor in the history', async () => {
  const b = await broker();
  const bond = await b.add({ type: 'SINGLE', usedFor: 'For 12-3456789 and 123-45-6789' });
  const file = new FormData();
  file.append('file', new Blob([new TextEncoder().encode('%PDF-1.4\n%%EOF')], { type: 'application/pdf' }), 'Bond 12-3456789 Acme.pdf');
  expect((await b.call('POST', `/bonds/${bond.id}/files`, file)).status).toBe(201);
  const viewer = (await b.user('viewer')).id;
  const seen = async (as: string) => (await b.call('GET', '/bonds', undefined, as)).body.bonds;
  expect(await seen(viewer)).toMatchObject([{ id: bond.id, usedFor: 'For ••-•••6789 and ***-**-6789', files: [{ fileName: 'Bond ••-•••6789 Acme.pdf' }] }]);
  expect(await seen(b.me)).toMatchObject([{ usedFor: 'For 12-3456789 and 123-45-6789', files: [{ fileName: 'Bond 12-3456789 Acme.pdf' }] }]);
  await b.call('PUT', `/bonds/${bond.id}`, { version: 1, bond: { ...BOND, type: 'SINGLE', numberId: b.numberId, usedFor: 'Nothing' } });
  expect(await prisma.auditLog.findFirst({ where: { orgId: b.orgId, action: 'bond.updated' } })).toMatchObject({ newValue: { changed: expect.arrayContaining(['usedFor']), was: { usedFor: 'For ••-•••6789 and ***-**-6789' } } });
  expect(JSON.stringify(await prisma.auditLog.findMany({ where: { orgId: b.orgId } }))).not.toMatch(/3456789|123-45/);
});

it('who may do what is the same as for a power of attorney', async () => {
  const b = await broker();
  const bond = await b.add();
  const [viewer, admin, stranger] = [(await b.user('viewer')).id, (await b.user('admin')).id, (await broker('admin')).me];
  const change = { version: 1, bond: { ...BOND, numberId: b.numberId, terminatedOn: day(30) } };
  expect((await b.call('GET', '/bonds', undefined, viewer)).body.bonds).toHaveLength(1);
  expect((await b.call('PUT', `/bonds/${bond.id}`, change, viewer)).status).toBe(403);
  expect((await b.call('DELETE', `/bonds/${bond.id}`)).status).toBe(403);
  for (const [method, p, body] of [['GET', '/bonds'], ['PUT', `/bonds/${bond.id}`, change], ['DELETE', `/bonds/${bond.id}`]] as const) expect((await b.call(method, p, body, stranger)).status).toBe(404);
  expect(await b.call('PUT', `/bonds/${bond.id}`, change)).toMatchObject({ status: 200, body: { bond: { status: 'ending', version: 2 } } });
  expect((await b.call('PUT', `/bonds/${bond.id}`, change)).status).toBe(409);
  expect((await b.call('DELETE', `/bonds/${bond.id}`, undefined, admin)).status).toBe(200);
  expect(await b.list()).toEqual([]);
  expect(await prisma.clientBond.count({ where: { id: bond.id } })).toBe(1);
});
