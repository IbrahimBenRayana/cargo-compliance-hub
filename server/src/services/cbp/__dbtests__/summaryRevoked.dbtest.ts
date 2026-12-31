/** CBP rejects, inactivates or cancels a summary after accepting it (UC 4, 5, 6): what the entry says from then on. */
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import { prisma } from '../../../config/database.js';
import { makeEntry, makeOrg } from '../../../__dbtests__/fixtures.js';
import { transmitEntryNative } from '../nativeEntry.js';
import { applyEntryStatusNotice } from '../entryStatusNotices.js';
import { cbpTransport } from '../transport.js';
import { CbpTransportUnavailableError } from '../guardedTransport.js';
import { businessKeyHandler, taggedTransmissionHandler } from '../transmissionHandlers.js';
import * as responses from '../responses.js';
import * as webhooks from '../../webhooks.js';
import * as billing from '../../shipmentBilling.js';

beforeEach(() => {
  // A stored message holds its summary, so a test says what CBP sent in one line.
  vi.spyOn(responses, 'summarizeResponse').mockImplementation((_app, lines) => JSON.parse(lines.join('\n')));
});
afterEach(() => { vi.restoreAllMocks(); });
afterAll(() => prisma.$disconnect());

const entryNow = (id: string) => prisma.abiDocument.findUniqueOrThrow({ where: { id } });
const told = async (abiDocumentId: string) => (await prisma.notification.findMany({ where: { abiDocumentId } })).map((n) => `${n.type}: ${n.message}`);

const START = Date.parse('2026-12-01T10:00:00Z');
type Message = { app: 'AX' | 'SX'; verdict: 'ACCEPTED' | 'REJECTED'; about: string } | { app: 'UC'; code: string };

/** An entry CBP accepted at minute 0, with its messages arriving at the minute given. */
async function acceptedEntry() {
  const { org, user, filerCode } = await makeOrg();
  const entry = await makeEntry(org.id, user.id, filerCode);
  const args = { docId: entry.id, orgId: org.id, userId: user.id, acknowledgeWarnings: true };
  const send = async (action: 'ADD' | 'REPLACE' | 'DELETE') => {
    const outcome = await transmitEntryNative({ ...args, action });
    return { outcome, id: (await entryNow(entry.id)).lastTransmissionId! };
  };
  const arrives = async (minute: number, m: Message) => {
    const about = m.app === 'UC' ? null : await prisma.cbpTransmission.findUniqueOrThrow({ where: { id: m.about } });
    const summary = {
      application: m.app, keys: { entryNumber: entry.entryNumber!.replaceAll('-', '') },
      ...(m.app === 'UC'
        ? { verdict: 'INFO', conditions: [{ code: m.code, narrative: 'NOTICE', guidance: `NOTICE ${m.code}`, blocking: true }], notices: [{ code: m.code, date: '120126', time: '', narrative: 'NOTICE', title: `Notice ${m.code}` }] }
        : { verdict: m.verdict, narrative: '', conditions: [] }),
    };
    return (await prisma.cbpInboundMessage.create({
      data: { environment: 'MOCK', application: m.app, rawText: JSON.stringify(summary), mqMessageId: randomUUID(), userDataTag: about?.userDataTag ?? null, receivedAt: new Date(START + minute * 60_000) },
    })).id;
  };
  const add = await send('ADD');
  await handle(await arrives(0, { app: 'AX', verdict: 'ACCEPTED', about: add.id }));
  await handle(await arrives(0, { app: 'SX', verdict: 'ACCEPTED', about: add.id }));
  expect(await entryNow(entry.id)).toMatchObject({ status: 'ACCEPTED', cbpState: 'ON_FILE', entrySummaryStatus: 'ACCEPTED' });
  return { id: entry.id, held: add.id, send, arrives, says: async (minute: number, m: Message) => handle(await arrives(minute, m)) };
}

async function handle(id: string) {
  const m = await prisma.cbpInboundMessage.findUniqueOrThrow({ where: { id } });
  const row = { id, environment: m.environment, application: m.application, userDataTag: m.userDataTag, lines: m.rawText.split('\n'), receivedAt: m.receivedAt };
  const match = (await taggedTransmissionHandler(row)) ?? (await businessKeyHandler(row));
  await prisma.cbpInboundMessage.update({ where: { id }, data: { dispatchedAt: new Date(), transmissionId: match?.transmissionId, matchedEntityType: match?.entityType, matchedEntityId: match?.entityId, parsed: match?.parsed as never } });
}

const REJECTED = { status: 'REJECTED', entrySummaryStatus: 'REJECTED', cbpState: 'ON_FILE', pendingAction: null };
const CANCELLED = { status: 'CANCELLED', entrySummaryStatus: 'CANCELLED', cbpState: 'ON_FILE', pendingAction: null };
const ACCEPTED = { status: 'ACCEPTED', entrySummaryStatus: 'ACCEPTED', cbpState: 'ON_FILE', pendingAction: null };

describe('a summary CBP rejects after accepting it', () => {
  it('makes the entry rejected, tells its people and the webhook once, and can be replaced', async () => {
    const e = await acceptedEntry();
    const hooks = vi.spyOn(webhooks, 'emitWebhook');
    const notice = await e.arrives(5, { app: 'UC', code: '4' });
    await handle(notice);
    await handle(notice); // again, as after a crash
    expect(await entryNow(e.id)).toMatchObject(REJECTED);
    expect((await told(e.id)).filter((t) => t.startsWith('entry_cbp_notice'))).toHaveLength(1);
    expect(hooks.mock.calls.map(([, event, body]) => [event, body])).toEqual([['entry.rejected', expect.objectContaining({ abiDocumentId: e.id, onFile: true })]]);

    const { outcome, id } = await e.send('REPLACE');
    expect(outcome.httpStatus).toBe(202);
    await e.says(20, { app: 'AX', verdict: 'ACCEPTED', about: id });
    await e.says(20, { app: 'SX', verdict: 'ACCEPTED', about: id });
    expect(await entryNow(e.id)).toMatchObject(ACCEPTED);
  });

  it('stays rejected when CBP repeats its release, or refuses the replacement', async () => {
    const e = await acceptedEntry();
    await e.says(5, { app: 'UC', code: '4' });
    await e.says(6, { app: 'SX', verdict: 'REJECTED', about: e.held });
    await e.says(7, { app: 'SX', verdict: 'ACCEPTED', about: e.held });
    expect(await entryNow(e.id)).toMatchObject(REJECTED);
    const { id } = await e.send('REPLACE');
    await e.says(20, { app: 'AX', verdict: 'REJECTED', about: id });
    expect(await entryNow(e.id)).toMatchObject({ ...REJECTED, onFileUncertain: true });
  });
});

it('a refused replacement is in the history as taken out again, with what is back', async () => {
  const e = await acceptedEntry();
  const { payload } = await entryNow(e.id) as unknown as { payload: { manifest: Array<{ carrier: { vesselName: string } }> } };
  const was = payload.manifest[0].carrier.vesselName;
  payload.manifest[0].carrier.vesselName = 'WRONG SHIP';
  await prisma.abiDocument.update({ where: { id: e.id }, data: { payload: payload as never } });
  const { id } = await e.send('REPLACE');
  await e.says(20, { app: 'AX', verdict: 'REJECTED', about: id });
  const [row, ...more] = await prisma.auditLog.findMany({ where: { entityId: e.id, action: 'entry.change_undone' } });
  expect(more).toEqual([]);
  expect(row).toMatchObject({ via: 'SYSTEM', userId: null, newValue: { changes: [{ field: 'payload.manifest.1.carrier.vesselName', from: 'WRONG SHIP', to: was }] } });
});

describe.each([['5', 'INACTIVATED'], ['6', 'CANCELLED']])('a summary CBP ends (%s)', (code, entrySummaryStatus) => {
  it('makes the entry cancelled for good', async () => {
    const e = await acceptedEntry();
    const hooks = vi.spyOn(webhooks, 'emitWebhook');
    await e.says(5, { app: 'UC', code });
    expect(hooks, 'cancelled is not rejected').not.toHaveBeenCalled();
    expect(await entryNow(e.id)).toMatchObject({ ...CANCELLED, entrySummaryStatus });
    await e.says(6, { app: 'SX', verdict: 'REJECTED', about: e.held });
    expect(await entryNow(e.id)).toMatchObject({ ...CANCELLED, entrySummaryStatus });
    for (const action of ['REPLACE', 'DELETE', 'ADD'] as const) {
      expect((await e.send(action)).outcome, action).toMatchObject({ httpStatus: 409 });
    }
  });
});

describe('an end is final', () => {
  it.each([['6', '4'], ['4', '6']])('whatever notice comes with it (%s, then %s)', async (first, second) => {
    const e = await acceptedEntry();
    await e.says(5, { app: 'UC', code: first });
    await e.says(6, { app: 'UC', code: second });
    expect(await entryNow(e.id)).toMatchObject(CANCELLED);
    expect((await e.send('REPLACE')).outcome.httpStatus).toBe(409);
  });
});

it('an end stays one when we do not know when CBP accepted the entry', async () => {
  const e = await acceptedEntry();
  const { acceptedVersion } = await entryNow(e.id);
  await prisma.abiDocument.update({ where: { id: e.id }, data: { acceptedVersion: { ...(acceptedVersion as object), acceptedAt: undefined } } });
  await prisma.cbpInboundMessage.updateMany({ where: { matchedEntityId: e.id, application: 'AX' }, data: { matchedEntityId: null } });
  await e.says(5, { app: 'UC', code: '6' });
  await e.says(6, { app: 'UC', code: '4' });
  expect(await entryNow(e.id)).toMatchObject(CANCELLED);
});

describe('CBP cancels the entry (SO 23) before we handled that it accepted it', () => {
  const cancel = (docId: string) => applyEntryStatusNotice({ number: null, docId, summary: { application: 'SO', verdict: 'INFO', conditions: [], keys: {}, notices: [{ code: '23', narrative: 'ENTRY CANCELLED', date: '122526', time: '0101' }] } });

  it.each([['ax', 'sx'], ['sx', 'ax']])('stays cancelled, and what CBP accepted is billed once (%s first)', async (...order) => {
    const bill = vi.spyOn(billing, 'billShipment');
    const { org, user, filerCode } = await makeOrg();
    const entry = await makeEntry(org.id, user.id, filerCode);
    await transmitEntryNative({ docId: entry.id, orgId: org.id, userId: user.id, acknowledgeWarnings: true, action: 'ADD' });
    const send = await prisma.cbpTransmission.findFirstOrThrow({ where: { entityId: entry.id } });
    await cancel(entry.id);
    for (const app of [...order, 'ax']) {
      const summary = { application: app.toUpperCase(), verdict: 'ACCEPTED', narrative: '', conditions: [], keys: {} };
      const row = await prisma.cbpInboundMessage.create({ data: { environment: 'MOCK', application: summary.application, rawText: JSON.stringify(summary), mqMessageId: randomUUID(), userDataTag: send.userDataTag, receivedAt: new Date(START) } });
      await handle(row.id);
    }
    const after = await entryNow(entry.id);
    expect(after).toMatchObject({ status: 'CANCELLED', cbpState: 'ON_FILE', pendingAction: null, cargoReleaseStatus: 'CANCELLED', acceptedVersion: { transmissionId: send.id } });
    expect(after.lastError).toContain('Cancelled by CBP');
    expect(bill).toHaveBeenCalled();
    expect((await told(entry.id)).filter((t) => t.startsWith('entry_accepted'))).toEqual([]);
  });
});

describe('while a change is waiting', () => {
  it('a late rejection of the release does not move the status, and is told', async () => {
    const e = await acceptedEntry();
    const { id } = await e.send('REPLACE');
    await e.says(5, { app: 'SX', verdict: 'REJECTED', about: e.held });
    expect(await entryNow(e.id)).toMatchObject({ status: 'SENT', pendingAction: 'REPLACE', cargoReleaseStatus: 'REJECTED' });
    expect((await told(e.id)).filter((t) => t.startsWith('entry_rejected'))).toHaveLength(1);
    await e.says(6, { app: 'AX', verdict: 'REJECTED', about: id });
    expect(await entryNow(e.id)).toMatchObject({ status: 'REJECTED', pendingAction: null });
  });

  it.each(['4', '6'])('the status does not move, also after a rejected release (%s)', async (code) => {
    const e = await acceptedEntry();
    await e.says(3, { app: 'SX', verdict: 'REJECTED', about: e.held });
    await e.send('REPLACE');
    await e.says(5, { app: 'UC', code });
    expect(await entryNow(e.id)).toMatchObject({ status: 'SENT', pendingAction: 'REPLACE' });
  });

  it('never says a rejected entry stands when CBP refuses to delete it', async () => {
    const e = await acceptedEntry();
    await e.says(5, { app: 'UC', code: '4' });
    const { id } = await e.send('DELETE');
    await e.says(6, { app: 'AX', verdict: 'REJECTED', about: id });
    expect(await entryNow(e.id)).toMatchObject(REJECTED);
    const refusal = (await told(e.id)).find((t) => t.startsWith('entry_rejected'));
    expect(refusal).toContain('needs a corrected replacement');
    expect(refusal).not.toContain('accepted entry stays on file');
  });

  it('keeps waiting, and says so once CBP refused the change', async () => {
    const e = await acceptedEntry();
    const { id } = await e.send('REPLACE');
    await e.says(5, { app: 'UC', code: '6' });
    expect(await entryNow(e.id)).toMatchObject({ status: 'SENT', pendingAction: 'REPLACE' });
    await e.says(6, { app: 'AX', verdict: 'REJECTED', about: id });
    expect(await entryNow(e.id)).toMatchObject(CANCELLED);
    const refusal = (await told(e.id)).find((t) => t.startsWith('entry_rejected'));
    expect(refusal).toContain('CBP cancelled this entry, so it cannot be changed');
    expect(refusal).not.toMatch(/send it again|stays on file/);
  });

  it('is accepted again once CBP takes the change', async () => {
    const e = await acceptedEntry();
    const { id } = await e.send('REPLACE');
    await e.says(5, { app: 'UC', code: '4' });
    await e.says(6, { app: 'AX', verdict: 'ACCEPTED', about: id });
    await e.says(6, { app: 'SX', verdict: 'ACCEPTED', about: id });
    expect(await entryNow(e.id)).toMatchObject(ACCEPTED);
  });

  it.each([['4', REJECTED], ['6', CANCELLED]])('is not forgotten when the change never left (%s)', async (code, result) => {
    const e = await acceptedEntry();
    vi.spyOn(cbpTransport, 'send').mockImplementationOnce(async () => {
      await e.says(5, { app: 'UC', code });
      throw new CbpTransportUnavailableError('refused');
    });
    expect((await e.send('REPLACE')).outcome.httpStatus).toBe(502);
    expect(await entryNow(e.id)).toMatchObject(result);
  });
});

it('does not send a change that was built before CBP rejected the summary', async () => {
  const e = await acceptedEntry();
  await e.says(3, { app: 'SX', verdict: 'REJECTED', about: e.held });
  const real = prisma.$transaction.bind(prisma) as (fn: never) => Promise<unknown>;
  vi.spyOn(prisma, '$transaction').mockImplementationOnce((async (fn: never) => {
    await e.says(5, { app: 'UC', code: '4' });
    return real(fn);
  }) as never);
  expect((await e.send('REPLACE')).outcome.httpStatus).toBe(409);
  expect(await entryNow(e.id)).toMatchObject(REJECTED);
});

describe('the webhook for a rejection after acceptance', () => {
  const rejections = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.filter(([, event]) => event === 'entry.rejected').map(([, , body]) => (body as { onFile: boolean | null }).onFile);

  it.each([
    ['the acceptance is handled first', ['ax', 'uc'], false, true],
    ['the notice is handled first', ['uc', 'ax'], false, null],
    ['the notice is handled first, after an earlier rejection', ['uc', 'ax'], true, null],
    ['CBP ends the entry right after', ['end', 'uc', 'ax'], false, null],
  ])('goes out once per rejection: %s', async (_why, order, rejectedBefore, onFile) => {
    const e = await acceptedEntry();
    if (rejectedBefore) await e.says(3, { app: 'UC', code: '4' });
    const { id } = await e.send('REPLACE');
    const messages: Record<string, string> = { ax: await e.arrives(5, { app: 'AX', verdict: 'ACCEPTED', about: id }), uc: await e.arrives(6, { app: 'UC', code: '4' }), end: await e.arrives(7, { app: 'UC', code: '6' }) };
    const hooks = vi.spyOn(webhooks, 'emitWebhook');
    for (const m of order) await handle(messages[m]);
    expect(await entryNow(e.id)).toMatchObject(order.includes('end') ? CANCELLED : REJECTED);
    expect(rejections(hooks)).toEqual([onFile]);
    expect((await told(e.id)).filter((t) => t.startsWith('entry_cbp_notice')), 'people hear of each, also on one day').toHaveLength((rejectedBefore ? 1 : 0) + (order.includes('end') ? 2 : 1));
  });

  it('is not sent for a version CBP has replaced', async () => {
    const e = await acceptedEntry();
    const { id } = await e.send('REPLACE');
    const old = await e.arrives(5, { app: 'UC', code: '4' });
    await e.says(6, { app: 'AX', verdict: 'ACCEPTED', about: id });
    const hooks = vi.spyOn(webhooks, 'emitWebhook');
    await handle(old);
    expect(rejections(hooks)).toEqual([]);
    expect((await prisma.cbpInboundMessage.findUniqueOrThrow({ where: { id: old } })).transmissionId, 'filed under the version it was about').toBe(e.held);
  });

  it('is not sent, nor filed under the deletion, once CBP deleted the entry', async () => {
    const e = await acceptedEntry();
    const { id } = await e.send('DELETE');
    const old = await e.arrives(5, { app: 'UC', code: '4' });
    await e.says(6, { app: 'AX', verdict: 'ACCEPTED', about: id });
    const hooks = vi.spyOn(webhooks, 'emitWebhook');
    await handle(old);
    expect(rejections(hooks)).toEqual([]);
    expect((await prisma.cbpInboundMessage.findUniqueOrThrow({ where: { id: old } })).transmissionId).toBe(e.held);
  });

  it('does not claim the entry is on file after a refused replacement', async () => {
    const e = await acceptedEntry();
    const { id } = await e.send('REPLACE');
    await e.says(4, { app: 'AX', verdict: 'REJECTED', about: id });
    const hooks = vi.spyOn(webhooks, 'emitWebhook');
    await e.says(5, { app: 'UC', code: '4' });
    expect(rejections(hooks)).toEqual([null]);
  });
});

it('bills an entry without a release request that CBP rejected before we handled its acceptance', async () => {
  const e = await acceptedEntry();
  const { id } = await e.send('REPLACE');
  await prisma.shipmentCharge.deleteMany({ where: { abiDocumentId: e.id } });
  await prisma.cbpInboundMessage.updateMany({ where: { matchedEntityId: e.id, application: 'SX' }, data: { matchedEntityId: null } }); // as if no release was ever answered
  await prisma.abiDocument.update({ where: { id: e.id }, data: { releaseRequested: false, cargoReleaseStatus: null } });
  const taken = await e.arrives(5, { app: 'AX', verdict: 'ACCEPTED', about: id });
  await e.says(6, { app: 'UC', code: '4' });
  const bill = vi.spyOn(billing, 'billShipment');
  await handle(taken);
  expect(bill).toHaveBeenCalledOnce();
  expect((await told(e.id)).filter((t) => /^entry_accepted/.test(t)).length, 'no second acceptance').toBeLessThanOrEqual(1);
});

describe('only what CBP said last counts', () => {
  it('a notice from before the version CBP holds, handled late, changes nothing', async () => {
    const e = await acceptedEntry();
    const { id } = await e.send('REPLACE');
    const old = await e.arrives(5, { app: 'UC', code: '4' });
    await e.says(6, { app: 'AX', verdict: 'ACCEPTED', about: id });
    await e.says(6, { app: 'SX', verdict: 'ACCEPTED', about: id });
    await handle(old);
    expect(await entryNow(e.id)).toMatchObject(ACCEPTED);
    expect((await told(e.id)).filter((t) => t.startsWith('entry_cbp_notice')), 'still told').toHaveLength(1);
  });

  it('a notice about the new version, handled before its acceptance, is not lost', async () => {
    const e = await acceptedEntry();
    const { id } = await e.send('REPLACE');
    const taken = await e.arrives(5, { app: 'AX', verdict: 'ACCEPTED', about: id });
    await e.says(6, { app: 'UC', code: '4' });
    await handle(taken);
    expect(await entryNow(e.id)).toMatchObject(REJECTED);
  });

  it('leaves an entry deleted at CBP as it is', async () => {
    const e = await acceptedEntry();
    const { id } = await e.send('DELETE');
    await e.says(5, { app: 'AX', verdict: 'ACCEPTED', about: id });
    const before = await entryNow(e.id);
    const late = await e.arrives(6, { app: 'UC', code: '4' });
    await handle(late);
    expect((await prisma.cbpInboundMessage.findUniqueOrThrow({ where: { id: late } })).transmissionId, 'not the deletion').toBe(e.held);
    expect(await entryNow(e.id)).toEqual(before);
    expect(before).toMatchObject({ status: 'CANCELLED', cbpState: 'DELETED' });
  });

  it('an old rejection stays in the past when the new acceptance was applied but not filed (a crash)', async () => {
    const e = await acceptedEntry();
    await e.says(5, { app: 'UC', code: '4' });
    const { id } = await e.send('REPLACE');
    const taken = await e.arrives(6, { app: 'AX', verdict: 'ACCEPTED', about: id });
    await handle(taken);
    await e.says(6, { app: 'SX', verdict: 'ACCEPTED', about: id });
    await prisma.cbpInboundMessage.update({ where: { id: taken }, data: { dispatchedAt: null, transmissionId: null, matchedEntityType: null, matchedEntityId: null, parsed: Prisma.DbNull } });
    const hooks = vi.spyOn(webhooks, 'emitWebhook');
    await e.says(5, { app: 'UC', code: '4' }); // from before the acceptance, handled late
    await e.says(7, { app: 'UC', code: '1' });
    await handle(taken);
    expect(await entryNow(e.id)).toMatchObject(ACCEPTED);
    expect(hooks.mock.calls.filter(([, event]) => event === 'entry.rejected')).toHaveLength(0);
  });

  it('files a notice under the version it is about, not the last one sent', async () => {
    const e = await acceptedEntry();
    const refused = await e.send('REPLACE');
    await e.says(4, { app: 'AX', verdict: 'REJECTED', about: refused.id });
    const old = await e.arrives(5, { app: 'UC', code: '4' });
    await handle(old);
    const filed = (id: string) => prisma.cbpInboundMessage.findUniqueOrThrow({ where: { id } });
    expect((await filed(old)).transmissionId).toBe(e.held);

    const { id } = await e.send('REPLACE');
    const taken = await e.arrives(6, { app: 'AX', verdict: 'ACCEPTED', about: id });
    const early = await e.arrives(7, { app: 'UC', code: '4' });
    await handle(early);
    await handle(taken);
    expect((await filed(early)).transmissionId).toBe(id);
    expect((await filed(old)).transmissionId).toBe(e.held);
  });

  it('other notices do not touch the status', async () => {
    const e = await acceptedEntry();
    for (const [i, code] of ['1', '3', '8', 'D', 'R'].entries()) await e.says(5 + i, { app: 'UC', code });
    expect(await entryNow(e.id)).toMatchObject(ACCEPTED);
  });
});

it('a replacement CBP rejects gives the entry its client back, like the rest', async () => {
  const e = await acceptedEntry();
  const { orgId } = await entryNow(e.id);
  const [a, b] = await Promise.all(['A', 'B'].map((name) => prisma.client.create({ data: { orgId, name } })));
  const replace = async (clientId: string, verdict: 'ACCEPTED' | 'REJECTED', minute: number) => {
    await prisma.abiDocument.update({ where: { id: e.id }, data: { clientId } });
    const { id } = await e.send('REPLACE');
    await e.says(minute, { app: 'AX', verdict, about: id });
  };
  await replace(a.id, 'ACCEPTED', 5);
  await replace(b.id, 'REJECTED', 10);
  expect(await entryNow(e.id)).toMatchObject({ clientId: a.id });
  await prisma.abiDocument.update({ where: { id: e.id }, data: { clientId: null } });
  await prisma.client.delete({ where: { id: a.id } }); // as after a restore
  await replace(b.id, 'REJECTED', 15);
  expect(await entryNow(e.id)).toMatchObject({ clientId: null });
});
