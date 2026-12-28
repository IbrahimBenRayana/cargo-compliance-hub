/** Client records: one importer number is one client, and numbers stay with those who may see them. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { serve } from '../../__dbtests__/http.js';
import { makeOrg } from '../../__dbtests__/fixtures.js';
import { env } from '../../config/env.js';
import { prisma } from '../../config/database.js';
import clients from '../clients.js';

let api: Awaited<ReturnType<typeof serve>>;
beforeAll(async () => { api = await serve({ '/api/v1/clients': clients }); });
afterAll(async () => { await api.stop(); await prisma.$disconnect(); });

async function member(orgId: string, role: string) {
  return prisma.user.create({ data: { orgId, role, email: `${role}-${orgId}@example.test`, passwordHash: 'x', firstName: role, lastName: 'Test' } });
}
async function broker(role = 'operator') {
  const { org } = await makeOrg();
  const user = await member(org.id, role);
  const call = (method: string, path: string, body?: unknown, as = user.id) => api.call(as, method, `/api/v1/clients${path}`, body);
  return { orgId: org.id, userId: user.id, call };
}
const EIN = '12-3456789'; const SSN = '123-45-6789'; const ANI = '260101-12345';
const one = (number: string, over: object = {}) => ({ number, ...over });
type B = Awaited<ReturnType<typeof broker>>;
const create = (b: B, client: object, more: object = {}) => b.call('POST', '', { ...more, client });
const add = async (b: B, name: string, ...numbers: string[]) => {
  const res = await create(b, { name, numbers: numbers.map((n) => one(n)) });
  expect(res.status).toBe(201);
  return res.body.client;
};
const names = async (b: B, body: object, as?: string) => (await b.call('POST', '/search', body, as)).body.data.map((c: { name: string }) => c.name);

describe('adding a client', () => {
  it('keeps everything that was entered', async () => {
    const b = await broker();
    const entered = {
      name: ' Acme Imports ', legalForm: 'LLC', notes: 'Calls on Mondays', address1: '1 Main St', address2: '', city: 'Austin', state: 'TX', postalCode: '78701', country: 'us',
      nonResident: true, residentAgent: 'Agent Co, 2 Main St', paymentType: '7', payerUnitNumber: '123456', form5106OnFile: true, form5106Date: '2026-03-01',
      numbers: [one('123456789', { nameOnFile: 'ACME IMPORTS LLC' }), one(ANI, { isMain: true })], contacts: [{ name: 'Ann', email: 'ann@example.test' }, { name: 'Bob', role: 'Import manager', phone: '555 0100' }],
    };
    const { status, body } = await create(b, entered);
    expect(status).toBe(201);
    const kept = {
      ...entered, name: 'Acme Imports', address2: null, country: 'US', version: 1, archivedAt: null,
      numbers: [{ number: ANI, numberType: 'ANI', nameOnFile: null, isMain: true }, { number: EIN, numberType: 'EI', nameOnFile: 'ACME IMPORTS LLC', isMain: false }],
      contacts: [{ name: 'Ann', email: 'ann@example.test', role: null, phone: null }, { name: 'Bob', email: null, role: 'Import manager', phone: '555 0100' }],
    };
    expect(body.client).toMatchObject(kept);
    expect((await b.call('GET', `/${body.client.id}`)).body.client).toMatchObject(kept);
  });

  it.each([
    [{ name: 'A', legalForm: 'INDIVIDUAL', numbers: [one(EIN), one('123456780')] }, 'numbers.1.number'], [{ name: 'A', numbers: [one('123456780')] }, 'numbers.0.number'], [{ name: ' ' }, 'name'], [{ name: 'A', numbers: [one('12-34')] }, 'numbers.0.number'], [{ name: 'A', legalForm: 'LLC', numbers: [one(EIN), one('123456789')] }, 'numbers.1.number'],
    [{ name: 'A', contacts: [{ name: 'Ann', email: 'nope' }] }, 'contacts.0.email'], [{ name: 'A', payerUnitNumber: '12' }, 'payerUnitNumber'], [{ name: 'A', country: 'USA' }, 'country'], [{ name: 'A', form5106Date: '2026-02-30' }, 'form5106Date'],
  ])('says which field is wrong: %j', async (body, field) => {
    const res = await create(await broker(), body);
    expect(res).toMatchObject({ status: 422, body: { issues: [{ field: `client.${field}` }] } });
  });

  it('a second client with the same number is refused, however it is typed, and the first one is named', async () => {
    const b = await broker();
    const first = await add(b, 'First', EIN);
    const again = { name: 'Second', numbers: [one(ANI), one('12 3456789')] };
    const res = await create(b, again);
    expect(res).toMatchObject({ status: 409, body: { code: 'NUMBER_TAKEN', index: 1, client: { id: first.id, name: 'First', archived: false } } });
    expect(res.text).not.toContain(EIN);
    await b.call('POST', `/${first.id}/archive`);
    expect((await create(b, again)).body).toMatchObject({ client: { archived: true }, error: expect.stringContaining('archived') });
    expect(await prisma.client.count({ where: { orgId: b.orgId } })).toBe(1);
    // Another broker may have the same importer as its client.
    await add(await broker(), 'Theirs', EIN);
  });

  it('two people adding the same number at once make one client', async () => {
    const b = await broker();
    const all = await Promise.all(['A', 'B', 'C', 'D'].map((name) => create(b, { name, numbers: [one(EIN)] })));
    expect(all.map((r) => r.status).sort()).toEqual([201, 409, 409, 409]);
  });
});

it('people saving the same numbers in any order at once are all answered, and the database never refuses a number itself', async () => {
  const b = await broker();
  const list = Array.from({ length: 12 }, (_, i) => one(`20-${1000000 + i}`));
  const refusedByDatabase = vi.spyOn(prisma, '$transaction');
  const all = await Promise.all(Array.from({ length: 8 }, (_, i) => create(b, { name: `C${i}`, numbers: i % 2 ? list : [...list].reverse() })));
  expect(all.map((r) => r.status).sort()).toEqual([201, ...Array(7).fill(409)]);
  expect(all.filter((r) => r.status === 409).every((r) => r.body.code === 'NUMBER_TAKEN')).toBe(true);
  const ends = await Promise.allSettled(refusedByDatabase.mock.results.map((r) => r.value));
  expect(ends.length).toBeGreaterThanOrEqual(8);
  expect(ends.filter((e) => e.status === 'rejected')).toEqual([]);
  refusedByDatabase.mockRestore();
});

it('a number cannot be stored under another organization than its client', async () => {
  const [mine, other] = [await broker(), await broker()];
  const c = await add(mine, 'Acme');
  await expect(prisma.clientImporterNumber.create({ data: { orgId: other.orgId, clientId: c.id, number: EIN, numberType: 'EI' } })).rejects.toThrow();
});

describe('finding a client', () => {
  it('by part of the name, by a whole number, or by how it starts', async () => {
    const b = await broker();
    await add(b, 'Zenith 100% Cotton', EIN); await add(b, 'Acme', ANI, '98-7654321'); await add(b, 'Person', SSN);
    expect(await names(b, {})).toEqual(['Acme', 'Person', 'Zenith 100% Cotton']);
    for (const [search, found] of [
      ['zenith', ['Zenith 100% Cotton']], ['0% c', ['Zenith 100% Cotton']], ['z%n', []], ['c_e', []], ['nobody', []],
      [EIN, ['Zenith 100% Cotton']], ['12-345', ['Zenith 100% Cotton']], ['12345', ['Zenith 100% Cotton']], [ANI, ['Acme']], ['26010112345', ['Acme']], ['2601', ['Acme']], ['98 7654321', ['Acme']],
      [SSN, ['Person']], ['123456789', ['Person', 'Zenith 100% Cotton']], ['123-45', ['Zenith 100% Cotton']],
    ] as Array<[string, string[]]>) expect([search, await names(b, { search })]).toEqual([search, found]);
  });

  it('counts, pages, and keeps archived clients apart', async () => {
    const b = await broker();
    for (const name of ['A', 'B', 'C', 'D']) await add(b, name);
    const d = (await b.call('POST', '/search', { search: 'D' })).body.data[0];
    expect((await b.call('POST', `/${d.id}/archive`)).body.client.archivedAt).toBeTruthy();
    expect((await b.call('POST', '/search', { page: 2, pageSize: 2 })).body).toMatchObject({
      data: [{ name: 'C' }], counts: { active: 3, archived: 1 }, pagination: { page: 2, total: 3, totalPages: 2 },
    });
    expect(await names(b, { status: 'archived' })).toEqual(['D']);
    await b.call('POST', `/${d.id}/restore`);
    expect(await names(b, {})).toEqual(['A', 'B', 'C', 'D']);
  });
});

describe('changing a client', () => {
  const edit = (b: B, c: any, change: object, version = c.version) => b.call('PUT', `/${c.id}`, { version, client: { ...c, ...change } });

  it('saves the change, keeps the rows of numbers that stay, and notes what changed', async () => {
    const b = await broker();
    const c = await add(b, 'Acme', EIN, ANI);
    const res = await edit(b, c, { name: 'Acme Two', numbers: [one(EIN), one('98-7654321', { isMain: true })], contacts: [{ name: 'Ann' }] });
    expect(res).toMatchObject({ status: 200, body: { client: { name: 'Acme Two', version: 2, numbers: [{ number: '98-7654321', isMain: true }, { number: EIN, isMain: false }], contacts: [{ name: 'Ann' }] } } });
    expect(res.body.client.numbers[1].id).toBe(c.numbers.find((n: any) => n.number === EIN).id);
    expect(await prisma.auditLog.findMany({ where: { entityId: c.id }, orderBy: { createdAt: 'asc' }, select: { action: true, newValue: true, userId: true } })).toEqual([
      { action: 'client.created', newValue: { name: 'Acme', numbersAdded: ['••-•••6789', '••••••-•2345'] }, userId: b.userId },
      { action: 'client.updated', newValue: { name: 'Acme Two', changed: ['name', 'numbers', 'contacts'], numbersAdded: ['••-•••4321'], numbersRemoved: ['••••••-•2345'] }, userId: b.userId },
    ]);
    // Saving again without a change is not a change.
    expect((await edit(b, res.body.client, {})).body.client.version).toBe(2);
    expect(await prisma.auditLog.count({ where: { entityId: c.id } })).toBe(2);
  });

  it('a corrected number keeps its row, also when two trade places', async () => {
    const b = await broker();
    const c = await add(b, 'Acme', EIN, ANI);
    const [ein, ani] = [EIN, ANI].map((n) => c.numbers.find((x: any) => x.number === n));
    const fixed = await edit(b, c, { numbers: [{ ...ein, number: '12-3456780' }, ani] });
    expect(fixed.body.client.numbers.find((n: any) => n.number === '12-3456780').id).toBe(ein.id);
    const swapped = await edit(b, fixed.body.client, { numbers: [{ ...ein, number: ANI }, { ...ani, number: '12-3456780' }] });
    expect(swapped.status).toBe(200);
    expect(Object.fromEntries(swapped.body.client.numbers.map((n: any) => [n.number, n.id]))).toEqual({ '12-3456780': ein.id, [ANI]: ani.id });
  });

  it('when the answer got lost, saving again from the same screen works and adds no second client', async () => {
    const b = await broker(); const id = randomUUID(); const editor = randomUUID();
    expect((await create(b, { name: 'Acme', numbers: [one(EIN)] }, { id, editor })).status).toBe(201);
    const again = await create(b, { name: 'Acme Inc', numbers: [one(EIN)] }, { id, editor });
    expect(again).toMatchObject({ status: 200, body: { client: { id, name: 'Acme Inc', version: 2 } } });
    expect(again.text).not.toContain(editor);
    const save = (city: string, by: string) => b.call('PUT', `/${id}`, { version: 2, editor: by, client: { name: 'Acme', city } });
    expect((await save('Austin', editor)).status).toBe(200);
    expect((await save('Boston', editor)).status).toBe(200);
    expect((await save('Chicago', randomUUID())).body.code).toBe('STALE_VERSION');
    // Nobody else's client can be reached this way.
    expect((await create(await broker(), { name: 'Stolen' }, { id, editor })).status).toBe(404);
    expect(await prisma.client.count({ where: { orgId: b.orgId } })).toBe(1);
  });

  it('two people cannot overwrite each other', async () => {
    const b = await broker();
    const c = await add(b, 'Acme');
    const both = await Promise.all([edit(b, c, { city: 'Austin' }), edit(b, c, { city: 'Boston' })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(both.find((r) => r.status === 409)!.body.code).toBe('STALE_VERSION');
  });

  it('cannot take another client\'s number, and then changes nothing', async () => {
    const b = await broker();
    const first = await add(b, 'First', EIN); const second = await add(b, 'Second', ANI);
    expect(await edit(b, second, { name: 'Changed', numbers: [one(EIN)] })).toMatchObject({ status: 409, body: { client: { id: first.id } } });
    expect((await b.call('GET', `/${second.id}`)).body.client).toEqual(second);
  });
});

describe('who sees and does what', () => {
  it('a viewer finds clients but sees only the last four digits, and changes nothing', async () => {
    const b = await broker();
    const c = await add(b, 'Acme', EIN);
    const viewer = (await member(b.orgId, 'viewer')).id;
    const list = await b.call('POST', '/search', { search: EIN }, viewer);
    expect(list.body.data[0].number).toBe('••-•••6789');
    const detail = await b.call('GET', `/${c.id}`, undefined, viewer);
    expect(detail.body.client.numbers[0].number).toBe('••-•••6789');
    expect(list.text + detail.text).not.toContain(EIN);
    // No search tells more than the last four: those find it, the start does not.
    for (const [search, found] of [['6789', ['Acme']], ['99-9996789', ['Acme']], ['12-345', []], ['123', []], ['12-3456780', []]] as Array<[string, string[]]>) {
      expect([search, await names(b, { search }, viewer)]).toEqual([search, found]);
    }
    for (const [method, path] of [['POST', ''], ['PUT', `/${c.id}`], ['POST', `/${c.id}/archive`], ['POST', `/${c.id}/restore`]]) {
      expect((await b.call(method, path, { version: 1, name: 'X', client: { name: 'X' } }, viewer)).status).toBe(403);
    }
  });

  it('no list, refusal or audit text has a Social Security number', async () => {
    const b = await broker();
    const c = await add(b, 'Person', SSN);
    expect(c.numbers[0]).toMatchObject({ number: SSN, numberType: '34' });
    const list = await b.call('POST', '/search', {});
    expect(list.body.data[0].number).toBe('•••-••-6789');
    const refused = await create(b, { name: 'Again', numbers: [one(SSN)] });
    await b.call('PUT', `/${c.id}`, { version: 1, client: { ...c, numbers: [] } });
    const audit = JSON.stringify(await prisma.auditLog.findMany({ where: { orgId: b.orgId } }));
    expect(list.text + refused.text + audit).not.toMatch(/123-?45-?6789/);
  });

  it('another organization finds nothing and changes nothing', async () => {
    const mine = await broker(); const other = await broker('owner');
    const c = await add(mine, 'Acme', EIN);
    expect(await names(other, { search: 'Acme' })).toEqual([]);
    for (const [method, path] of [['GET', ''], ['PUT', ''], ['POST', '/archive'], ['POST', '/restore']]) {
      expect((await other.call(method, `/${c.id}${path}`, method === 'GET' ? undefined : { version: 1, client: { name: 'Stolen' } })).status).toBe(404);
    }
    expect((await mine.call('GET', `/${c.id}`)).body.client).toEqual(c);
    expect((await mine.call('GET', '/not-an-id')).status).toBe(404);
  });

  it('is not there while it is switched off', async () => {
    const b = await broker();
    const was = env.CLIENT_FILES;
    try {
      for (const setting of ['off', 'staff'] as const) {
        env.CLIENT_FILES = setting;
        expect((await b.call('POST', '/search', {})).status).toBe(404);
      }
      await prisma.user.update({ where: { id: b.userId }, data: { isPlatformAdmin: true } });
      expect((await b.call('POST', '/search', {})).status).toBe(200);
    } finally { env.CLIENT_FILES = was; }
  });
});
