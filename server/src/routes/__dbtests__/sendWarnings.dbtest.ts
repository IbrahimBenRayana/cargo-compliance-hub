/** What a client's file says against a send: the same from the app, a bulk send and the public API, and kept once somebody sends anyway. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { serve } from '../../__dbtests__/http.js';
import { makeEntry, makeIsf, makeOrg } from '../../__dbtests__/fixtures.js';
import { prisma } from '../../config/database.js';
import { env } from '../../config/env.js';
import { CAPABILITIES } from '../../config/plans.js';
import { hashApiKey } from '../../middleware/apiKeyAuth.js';
import * as cutover from '../../services/cbp/iorDeclaration.js';
import { clientWarnings } from '../../services/clients/readiness.js';
import { today } from '../../services/clients/powerDates.js';
import * as entitlements from '../../services/entitlements.js';
import abiDocuments from '../abiDocuments.js';
import clients from '../clients.js';
import filings from '../filings.js';
import publicApi from '../publicApi.js';

vi.mock('../../middleware/rateLimiter.js', async (original) =>
  Object.fromEntries(Object.keys(await original<object>()).map((name) => [name, (_req: unknown, _res: unknown, next: () => void) => next()])));

let api: Awaited<ReturnType<typeof serve>>;
beforeAll(async () => {
  vi.spyOn(entitlements, 'getOrgEntitlements').mockResolvedValue({ hasActiveTier: true, canFile: true, entryPricingSet: true, capabilities: Object.values(CAPABILITIES) } as never);
  api = await serve({ '/isf': filings, '/entry': abiDocuments, '/clients': clients });
});
afterAll(async () => { await api.stop(); await prisma.$disconnect(); });

type Json = Record<string, any>;
const EIN = '12-3456789';
const day = (n: number) => new Date(today().getTime() + n * 86_400_000);
const words = (d: Date) => new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' }).format(d);

async function broker({ file = true, number = EIN, ...client }: Json = {}) {
  const made = await makeOrg();
  const [orgId, userId] = [made.org.id, made.user.id];
  await prisma.user.update({ where: { id: userId }, data: { role: 'owner', emailVerified: true, isPlatformAdmin: true } });
  const c = file ? await prisma.client.create({
    data: { orgId, name: 'Acme Imports', legalForm: 'CORPORATION', ...client, numbers: { create: [{ number, numberType: 'EI', isMain: true }] } }, include: { numbers: true },
  }) : null;
  const of = { orgId, clientId: c?.id as string };
  const b = {
    orgId, userId, clientId: c?.id, filerCode: made.filerCode,
    power: (over: Json = {}) => prisma.clientPowerOfAttorney.create({ data: { ...of, kind: 'GENERAL', signerName: 'A. Signer', signedOn: day(-100), ...over } as never }),
    bond: (over: Json = {}) => prisma.clientBond.create({ data: { ...of, numberId: c?.numbers[0].id, type: 'CONTINUOUS', activity: '1', suretyCode: '036', amount: 50000, effectiveOn: day(-100), ...over } as never }),
    check: (over: Json = {}) => prisma.clientImporterCheck.create({ data: { ...of, checkedOn: day(-5), checkedBy: 'A. Broker', result: 'NOT_PROVEN', note: 'No records', records: [], ...over } as never }),
    isf: (over: Json = {}) => makeIsf(orgId, userId, { importerNumber: EIN, ...over }),
    entry: async (ior: Json = {}, bond: Json = {}) => {
      const e = await makeEntry(orgId, userId, made.filerCode);
      const p = e.payload as Json;
      return prisma.abiDocument.update({ where: { id: e.id }, data: { payload: { ...p, ior: { ...p.ior, number: EIN, usIorAttested: true, ...ior }, bond: { ...p.bond, type: '8', suretyCode: '036', ...bond } } } });
    },
    sendIsf: (id: string, body: Json = {}) => api.call(userId, 'POST', `/isf/${id}/submit`, body),
    sendEntry: (id: string, body: Json = {}) => api.call(userId, 'POST', `/entry/${id}/send`, body),
    preflight: async (id: string) => (await api.call(userId, 'POST', `/entry/${id}/preflight`)).body,
  };
  return b;
}
type Broker = Awaited<ReturnType<typeof broker>>;
const codes = (r: { body: Json }) => (r.body.warnings ?? []).map((w: Json) => w.code);
const sent = (id: string) => prisma.cbpTransmission.count({ where: { entityId: id } });

/** What an entry of this broker is told, or null when nothing. */
const told = async (b: Broker, ior: Json = {}, bond: Json = {}) => {
  const checked = await b.preflight((await b.entry(ior, bond)).id);
  expect(checked, JSON.stringify(checked)).toMatchObject({ ready: true });
  return checked.warnings as Array<{ code: string; message: string; clientId?: string }>;
};

describe('a client with everything on file', () => {
  it('is sent without a question', async () => {
    const b = await broker();
    await b.power(); await b.bond();
    expect(await b.sendIsf((await b.isf()).id)).toMatchObject({ status: 200 });
    expect(await b.sendEntry((await b.entry()).id)).toMatchObject({ status: 200 });
  });
});

describe('the power of attorney', () => {
  it.each([
    ['none', [], 'POWER_NOT_ON_FILE', 'No power of attorney from Acme Imports is on file.'],
    ['expired yesterday', [{ expiresOn: day(-1) }], 'POWER_EXPIRED', `expired on ${words(day(-1))}`],
    ['revoked', [{ revokedOn: day(-3) }], 'POWER_REVOKED', `revoked on ${words(day(-3))}`],
    ['revoked after an older one expired', [{ expiresOn: day(-50) }, { revokedOn: day(-3) }], 'POWER_REVOKED', 'revoked'],
    ['expired after an older one was revoked', [{ expiresOn: day(-3) }, { revokedOn: day(-50) }], 'POWER_EXPIRED', 'expired'],
    ['limited', [{ kind: 'LIMITED', scope: 'ISF only' }], 'POWER_LIMITED', 'limited to: ISF only'],
    ['removed', [{ deletedAt: new Date() }], 'POWER_NOT_ON_FILE', 'No power of attorney'],
  ])('%s', async (_what, powers: Json[], code, message) => {
    const b = await broker();
    await b.bond();
    for (const p of powers) await b.power(p);
    expect(await told(b)).toEqual([{ code, message: expect.stringContaining(message), clientId: b.clientId }]);
  });

  it.each([
    ['its last day is today', {}, { expiresOn: day(0) }],
    ['an expired one was replaced', { and: { expiresOn: day(-1) } }, {}],
    ['a general one stands beside a limited one', { and: { kind: 'LIMITED', scope: 'ISF only' } }, {}],
  ])('says nothing when %s', async (_what, { and }: Json, power: Json) => {
    const b = await broker();
    await b.bond(); await b.power(power);
    if (and) await b.power(and);
    expect(await told(b)).toEqual([]);
  });

  it('over two years old: expired for a partnership, unsure when nobody said what the client is', async () => {
    for (const [legalForm, expected] of [['PARTNERSHIP', ['POWER_EXPIRED']], [null, ['POWER_UNSURE']], ['CORPORATION', []]] as const) {
      const b = await broker({ legalForm });
      await b.bond(); await b.power({ signedOn: day(-800) });
      expect((await told(b)).map((w) => w.code)).toEqual(expected);
    }
  });
});

describe('the bond', () => {
  it.each([
    ['none', [], 'BOND_NOT_ON_FILE', 'No continuous import bond for Acme Imports (••-•••6789)'],
    ['ended yesterday', [{ terminatedOn: day(-1) }], 'BOND_ENDED', words(day(-1))],
    ['starts tomorrow', [{ effectiveOn: day(1) }, { terminatedOn: day(-1) }], 'BOND_NOT_STARTED', words(day(1))],
    ['another surety', [{ suretyCode: '211' }], 'BOND_SURETY_DIFFERS', 'names surety 036, but the continuous bond on file for Acme Imports (••-•••6789) is with surety 211'],
    ['for something else', [{ activity: '2' }], 'BOND_NOT_ON_FILE', 'No continuous import bond'],
    ['a single one', [{ type: 'SINGLE' }], 'BOND_NOT_ON_FILE', 'No continuous import bond'],
    ['for a number taken off', [{ numberId: null }], 'BOND_NOT_ON_FILE', 'No continuous import bond'],
    ['removed', [{ deletedAt: new Date() }], 'BOND_NOT_ON_FILE', 'No continuous import bond'],
  ])('%s', async (_what, bonds: Json[], code, message) => {
    const b = await broker();
    await b.power();
    for (const x of bonds) await b.bond(x);
    expect(await told(b)).toEqual([{ code, message: expect.stringContaining(message), clientId: b.clientId }]);
  });

  it('is not asked about on its last day, for a single transaction bond, or without a surety', async () => {
    const b = await broker();
    await b.power(); await b.bond({ terminatedOn: day(0) });
    expect(await told(b)).toEqual([]);
    const none = await broker();
    await none.power();
    expect(await told(none, {}, { type: '9', stbAmount: 1000 })).toEqual([]);
    expect(await told(none, {}, { suretyCode: '998' })).toEqual([]);
    expect(await none.sendIsf((await none.isf({ bondType: 'single', bondSuretyCode: '036', bondReferenceNumber: 'REF1' })).id)).toMatchObject({ status: 200 });
    expect(codes(await none.sendIsf((await none.isf()).id))).toEqual(['BOND_NOT_ON_FILE']);
  });
});

describe('which client it is', () => {
  it('is said to be not on file, without the whole number', async () => {
    const b = await broker();
    const [w, ...rest] = await told(b, { number: '99-1234567' });
    expect(rest).toEqual([]);
    expect(w).toMatchObject({ code: 'CLIENT_NOT_ON_FILE', message: expect.stringContaining('••-•••4567') });
    expect(w.message).not.toContain('99-123');
    // Another broker's client is nobody here.
    const other = await broker({ number: '98-7654321' });
    await other.power();
    expect((await told(b, { number: '98-7654321' })).map((x) => x.code)).toEqual(['CLIENT_NOT_ON_FILE']);
  });

  it('reads the number as CBP gets it', async () => {
    const b = await broker();
    await b.power(); await b.bond();
    for (const importerNumber of ['123456789', '12-345678900', ' 12-3456789 ']) expect(await b.sendIsf((await b.isf({ importerNumber })).id)).toMatchObject({ status: 200 });
    expect(codes(await b.sendIsf((await b.isf({ importerNumber: '12-3456789AB' })).id))).toEqual(['CLIENT_NOT_ON_FILE']);
  });

  it('is the principal when the broker is the importer of record, and the bond is then the broker\'s own', async () => {
    const b = await broker();
    const asBroker = { number: '55-5555555', brokerActingAsIor: true };
    expect((await told(b, { ...asBroker, principalOnPoa: EIN })).filter((w) => w.clientId)).toMatchObject([{ code: 'POWER_NOT_ON_FILE' }]);
    expect((await told(b, asBroker)).map((w) => w.code)).toContain('CLIENT_NOT_NAMED');
  });

  it('is nobody when the broker imports for itself, or keeps no client files', async () => {
    const own = await broker({ number: '98-7654321' });
    await prisma.organization.update({ where: { id: own.orgId }, data: { iorNumber: '123456789' } });
    expect(await told(own)).toEqual([]);
    expect(await told(await broker({ file: false }))).toEqual([]);
  });

  it('says so when the client is archived', async () => {
    const b = await broker({ archivedAt: new Date() });
    await b.power(); await b.bond();
    expect((await told(b)).map((w) => w.code)).toEqual(['CLIENT_ARCHIVED']);
  });
});

it('a U.S. declaration is held against the last check of the client', async () => {
  const b = await broker();
  await b.power(); await b.bond();
  await b.check({ checkedOn: day(-9), result: 'QUALIFIES', basis: 'PROPERTY', records: ['PROPERTY'] });
  await b.check();
  expect(await told(b)).toMatchObject([{ code: 'IMPORTER_CHECK_DIFFERS', message: expect.stringContaining(words(day(-5))) }]);
  expect((await told(b, { usImporterOfRecord: false })).map((w) => w.code)).not.toContain('IMPORTER_CHECK_DIFFERS');
  await b.check({ checkedOn: day(-1), result: 'QUALIFIES', basis: 'PROPERTY', records: ['PROPERTY'] });
  expect(await told(b)).toEqual([]);
});

describe('a send', () => {
  const EXPIRED = ['POWER_EXPIRED'];
  const lapsed = async () => { const b = await broker(); await b.bond(); await b.power({ expiresOn: day(-1) }); return b; };

  it('from the app waits for somebody to say so, and keeps who and what', async () => {
    const b = await lapsed();
    for (const [id, send] of [[(await b.isf()).id, b.sendIsf], [(await b.entry()).id, b.sendEntry]] as const) {
      const stopped = await send(id);
      expect(stopped).toMatchObject({ status: 409, body: { code: 'CBP_WARNINGS_UNACKNOWLEDGED', error: expect.stringMatching(/^Not sent/) } });
      expect(codes(stopped)).toEqual(EXPIRED);
      expect(codes(await send(id, { acknowledgeWarnings: 'yes' }))).toEqual(EXPIRED);
      expect(await sent(id)).toBe(0);
      expect(await send(id, { acknowledgeWarnings: true })).toMatchObject({ status: 200 });
      expect(await sent(id)).toBe(1);
      expect(await prisma.auditLog.findFirst({ where: { entityId: id, action: { contains: '.native_add' } } })).toMatchObject({ userId: b.userId, createdAt: expect.any(Date), newValue: { sentDespite: EXPIRED } });
    }
  });

  it('of a change asks too, and a deletion never does', async () => {
    const b = await lapsed();
    const isf = await b.isf({ status: 'accepted', cbpState: 'ON_FILE', cbpTransactionId: 'S7P-26122700001', isfFilerCode: 'S7P' });
    const amend = (body: Json) => api.call(b.userId, 'POST', `/isf/${isf.id}/amend`, body);
    expect(codes(await amend({ vesselName: 'NEW' }))).toEqual(EXPIRED);
    expect(await sent(isf.id)).toBe(0);
    expect((await amend({ vesselName: 'NEW', acknowledgeWarnings: true })).status).toBe(202);
    const entry = await b.entry();
    await prisma.abiDocument.update({ where: { id: entry.id }, data: { status: 'ACCEPTED', cbpState: 'ON_FILE', acceptedVersion: { payload: entry.payload } as never } });
    const action = (body: Json) => api.call(b.userId, 'POST', `/entry/${entry.id}/cbp-action`, body);
    expect(codes(await action({ action: 'REPLACE' }))).toEqual(EXPIRED);
    expect((await action({ action: 'DELETE' })).status).toBe(202);
  });

  it('of several asks about each one that needs it, and sends the others', async () => {
    const b = await lapsed();
    await b.power();
    const good = await b.isf();
    const bad = await b.isf({ importerNumber: '99-1234567' });
    const r = await api.call(b.userId, 'POST', '/isf/bulk-submit', { filingIds: [good.id, bad.id] });
    expect(r.body).toMatchObject({ submitted: 1, failed: 1 });
    expect(r.body.results.find((x: Json) => x.filingId === bad.id)).toMatchObject({ success: false, warnings: [{ code: 'CLIENT_NOT_ON_FILE' }] });
    expect(r.body.results.find((x: Json) => x.filingId === good.id).warnings).toBeUndefined();
  });

  it('through the public API gets the same answer, in JSON and in XML', async () => {
    const b = await lapsed();
    const key = `mcl_live_${randomUUID()}`;
    const { id: apiKeyId } = await prisma.apiKey.create({ data: { orgId: b.orgId, name: 'Test', prefix: 'mcl_live_test', keyHash: hashApiKey(key), scopes: ['filings:write', 'entries:write'], createdById: b.userId } });
    const express = (await import('express')).default;
    const app = express().use('/', express.json(), publicApi);
    const server = app.listen(0, '127.0.0.1');
    await new Promise((done) => server.once('listening', done));
    const call = async (path: string, body?: string, type = 'application/json') => {
      const res = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}${path}`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': type }, body });
      return { status: res.status, body: await res.json() as Json };
    };
    try {
      for (const [id, path] of [[(await b.isf()).id, 'shipments/ID/submit'], [(await b.entry()).id, 'entries/ID/send']] as const) {
        const url = `/${path.replace('ID', id)}`;
        const stopped = await call(url);
        expect(stopped).toMatchObject({ status: 409, body: { code: 'CBP_WARNINGS_UNACKNOWLEDGED', warnings: [{ code: 'POWER_EXPIRED', message: expect.any(String), clientId: b.clientId }] } });
        expect(await sent(id)).toBe(0);
        expect(await call(url, '<send><acknowledgeWarnings>true</acknowledgeWarnings><note>x</note></send>', 'application/xml')).toMatchObject({ status: 200 });
        expect(await prisma.auditLog.findFirst({ where: { entityId: id, action: { contains: '.native_add' } } })).toMatchObject({ newValue: { sentDespite: EXPIRED, apiKeyId } });
      }
      const again = await b.isf();
      expect(await call(`/shipments/${again.id}/submit`, '{"acknowledgeWarnings":true}')).toMatchObject({ status: 200 });
    } finally { server.closeAllConnections(); server.close(); }
  });

  it('is not asked while client files are off for whoever sends it', async () => {
    const b = await lapsed();
    const was = env.CLIENT_FILES;
    try {
      env.CLIENT_FILES = 'off';
      expect(await told(b)).toEqual([]);
      env.CLIENT_FILES = 'staff';
      expect((await told(b)).map((w) => w.code)).toEqual(EXPIRED);
      await prisma.user.update({ where: { id: b.userId }, data: { isPlatformAdmin: false } });
      expect(await told(b)).toEqual([]);
    } finally { env.CLIENT_FILES = was; }
  });
});

describe('a rule that stops instead of asking', () => {
  const rules = (b: Broker, stops: unknown) => api.call(b.userId, 'PUT', '/clients/send-rules', { stops });

  it('cannot be clicked away, and covers only what was chosen', async () => {
    const b = await broker();
    await b.power({ expiresOn: day(-1) });
    expect(await rules(b, ['POWER'])).toMatchObject({ status: 200, body: { stops: ['POWER'] } });
    const [isf, entry] = [await b.isf(), await b.entry()];
    for (const [id, send] of [[isf.id, b.sendIsf], [entry.id, b.sendEntry]] as const) {
      const r = await send(id, { acknowledgeWarnings: true });
      expect(r).toMatchObject({ status: 422, body: { code: 'STOPPED_BY_CLIENT_FILE', error: expect.stringMatching(/^Not sent\. The power of attorney from Acme Imports expired on .* until this is fixed\.$/) } });
      expect(codes(r)).toEqual(['POWER_EXPIRED']);
      expect(await sent(id)).toBe(0);
    }
    expect(await b.preflight(entry.id)).toMatchObject({ ready: false, code: 'STOPPED_BY_CLIENT_FILE' });
    // The bond, missing too, still only asks.
    await b.power();
    expect(codes(await b.sendIsf(isf.id))).toEqual(['BOND_NOT_ON_FILE']);
    expect(await b.sendIsf(isf.id, { acknowledgeWarnings: true })).toMatchObject({ status: 200 });
  });

  it('leaves what a person has to judge a question', async () => {
    const b = await broker();
    await b.power({ kind: 'LIMITED', scope: 'ISF only' }); await b.bond({ suretyCode: '211' }); await b.check();
    await rules(b, ['CLIENT', 'POWER', 'BOND']);
    expect((await told(b)).map((w) => w.code)).toEqual(['POWER_LIMITED', 'BOND_SURETY_DIFFERS', 'IMPORTER_CHECK_DIFFERS']);
    expect(await b.sendIsf((await b.isf({ importerNumber: '99-1234567' })).id, { acknowledgeWarnings: true })).toMatchObject({ status: 422 });
  });

  it('never stops a deletion', async () => {
    const b = await broker();
    await rules(b, ['POWER']);
    const isf = await b.isf({ status: 'accepted', cbpState: 'ON_FILE', cbpTransactionId: 'S7P-26122700002', isfFilerCode: 'S7P' });
    expect((await api.call(b.userId, 'POST', `/isf/${isf.id}/cancel`, {})).status).toBeLessThan(300);
  });

  it('is for an admin to set, for this broker only, and the change is kept', async () => {
    const [b, other] = [await broker(), await broker()];
    await rules(b, ['POWER', 'BOND', 'POWER']); await rules(b, ['BOND', 'POWER']);
    expect(await prisma.auditLog.findMany({ where: { orgId: b.orgId, action: 'organization.send_stops_changed' } })).toMatchObject([{ userId: b.userId, oldValue: { stops: [] }, newValue: { stops: ['BOND', 'POWER'] } }]);
    expect((await api.call(other.userId, 'GET', '/clients/send-rules')).body).toEqual({ stops: [] });
    expect((await rules(b, ['ANYTHING'])).status).toBe(422);
    await prisma.user.update({ where: { id: b.userId }, data: { role: 'operator' } });
    expect((await rules(b, [])).status).toBe(403);
    expect((await api.call(b.userId, 'GET', '/clients/send-rules')).body).toEqual({ stops: ['BOND', 'POWER'] });
  });
});

describe('the number that is looked up is the one CBP gets', () => {
  it('finds a client saved with the empty suffix written out, which nobody can save twice', async () => {
    const b = await broker({ number: '98-7654321' });
    const add = (number: string) => api.call(b.userId, 'POST', '/clients', { id: randomUUID(), editor: randomUUID(), client: { name: 'Beta', legalForm: 'LLC', numbers: [{ number, isMain: true }] } });
    const { status, body } = await add('12-345678900');
    expect([status, body.client?.numbers[0].number], JSON.stringify(body)).toEqual([201, EIN]);
    expect((await add(EIN)).status).toBe(409);
    await b.power({ clientId: body.client.id }); await b.bond({ clientId: body.client.id, numberId: body.client.numbers[0].id });
    for (const importerNumber of ['12-345678900', EIN]) expect(await b.sendIsf((await b.isf({ importerNumber })).id)).toMatchObject({ status: 200 });
    expect(await told(b)).toEqual([]);
  });

  it.each(['12.3456789', '1234-56789', '12-3456789-00', '123 45 6789'])('reads %s in an ISF as it goes out', async (importerNumber) => {
    const b = await broker({ number: importerNumber.startsWith('123 ') ? '123-45-6789' : EIN });
    await b.power(); await b.bond();
    const r = await b.sendIsf((await b.isf({ importerNumber })).id);
    // The last one goes as the EIN 12-3456789, which is not this client's Social Security number.
    if (importerNumber === '123 45 6789') expect(codes(r)).toEqual(['CLIENT_NOT_ON_FILE']);
    else expect(r).toMatchObject({ status: 200 });
  });

  it('judges an ISF-5 by its filer number', async () => {
    const b = await broker();
    await b.power({ revokedOn: day(-3) }); await b.bond();
    const isf = await b.isf({ filingType: 'ISF-5', importerNumber: '55-5555555', isf5Data: { ISFFilerNumber: EIN, bookingPartyName: 'Booker', bookingPartyAddress1: '1 A St', bookingPartyCity: 'Miami', bookingPartyStateOrProvince: 'FL', bookingPartyPostalCode: '33101', bookingPartyCountry: 'US' } });
    const r = await b.sendIsf(isf.id);
    expect(codes(r), JSON.stringify(r.body)).toEqual(['POWER_REVOKED']);
  });
});

describe('what was seen', () => {
  it('a warning that came up after the question is asked about too', async () => {
    const b = await broker();
    const power = await b.power();
    const [isf, entry] = [await b.isf(), await b.entry()];
    await prisma.clientPowerOfAttorney.update({ where: { id: power.id }, data: { revokedOn: day(-1) } });
    for (const [id, send] of [[isf.id, b.sendIsf], [entry.id, b.sendEntry]] as const) {
      const r = await send(id, { acknowledgeWarnings: ['BOND_NOT_ON_FILE'] });
      expect(r.status).toBe(409);
      expect(codes(r)).toEqual(['POWER_REVOKED', 'BOND_NOT_ON_FILE']);
      expect(await sent(id)).toBe(0);
      expect(await send(id, { acknowledgeWarnings: codes(r) })).toMatchObject({ status: 200 });
    }
  });

  it('nothing else counts as a yes', async () => {
    const b = await broker();
    const isf = await b.isf();
    for (const acknowledgeWarnings of [[], 'true', 1, {}, [true]]) expect((await b.sendIsf(isf.id, { acknowledgeWarnings })).status).toBe(409);
  });
});

describe('only what is so', () => {
  it('says nothing about a declaration that is not sent yet', async () => {
    const b = await broker();
    await b.power(); await b.bond(); await b.check();
    const notYet = vi.spyOn(cutover, 'iorDeclarationRequired').mockReturnValue(false);
    const warnings = await told(b, { usImporterOfRecord: true }).finally(() => notYet.mockRestore());
    expect(warnings).toEqual([]);
  });

  it('does not stop an entry that names no client: that could not be checked, not that it is missing', async () => {
    const b = await broker();
    await api.call(b.userId, 'PUT', '/clients/send-rules', { stops: ['CLIENT'] });
    expect(await clientWarnings(b, { importerNumber: EIN, forPrincipal: {} })).toEqual([expect.not.objectContaining({ stops: true })]);
  });

  it('asks what kind of company it is, even beside a limited power', async () => {
    const b = await broker({ legalForm: null });
    await b.bond(); await b.power({ signedOn: day(-800) }); await b.power({ kind: 'LIMITED', scope: 'ISF only' });
    expect((await told(b)).map((w) => w.code)).toEqual(['POWER_UNSURE']);
  });

  it('is not shown to a broker who sends through CustomsCity, which does not ask', async () => {
    const b = await broker();
    await api.call(b.userId, 'PUT', '/clients/send-rules', { stops: ['POWER'] });
    const entry = await b.entry();
    expect(await b.preflight(entry.id)).toMatchObject({ ready: false, error: expect.stringMatching(/^No power of attorney/) });
    await prisma.orgCbpConfig.update({ where: { orgId: b.orgId }, data: { gateway: 'CC' } });
    expect(await b.preflight(entry.id)).toMatchObject({ ready: true, warnings: [] });
  });
});
