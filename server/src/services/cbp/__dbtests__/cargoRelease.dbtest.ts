/**
 * What an entry says after CBP answers its cargo release, around changes that
 * are waiting, refused or never left. Answers are stored and then handled by
 * the real handlers.
 */
import { randomUUID } from 'node:crypto';
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import { prisma } from '../../../config/database.js';
import { makeEntry, makeOrg } from '../../../__dbtests__/fixtures.js';
import { transmitEntryNative } from '../nativeEntry.js';
import { cbpTransport } from '../transport.js';
import { CbpTransportUnavailableError } from '../guardedTransport.js';
import { STUCK_AFTER_MS, sweepStuckSends } from '../stuckSends.js';
import { announceOwed } from '../entryVerdicts.js';
import { businessKeyHandler, taggedTransmissionHandler } from '../transmissionHandlers.js';
import { applyEntryStatusNotice } from '../entryStatusNotices.js';
import * as responses from '../responses.js';
import * as webhooks from '../../webhooks.js';

beforeEach(() => {
  // A stored message holds its summary, so a test says what CBP answered in one line.
  vi.spyOn(responses, 'summarizeResponse').mockImplementation((_app, lines) => JSON.parse(lines.join('\n')));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await prisma.cbpTransmission.updateMany({ data: { acceptanceOwed: false } });
});
afterAll(() => prisma.$disconnect());

type Verdict = 'ACCEPTED' | 'REJECTED' | 'INFO';
const billed = (abiDocumentId: string) => prisma.shipmentCharge.count({ where: { abiDocumentId } });
const later = () => new Date(Date.now() + STUCK_AFTER_MS + 60_000);
const entryNow = (id: string) => prisma.abiDocument.findUniqueOrThrow({ where: { id } });
const notices = (abiDocumentId: string, type: 'accepted' | 'rejected') => prisma.notification.count({ where: { abiDocumentId, type: { contains: type } } });
const WAITING = { status: 'SENT', cargoReleaseStatus: null };
const RELEASED = { status: 'ACCEPTED', cargoReleaseStatus: 'ACCEPTED', pendingAction: null };
const NOT_RELEASED = { status: 'REJECTED', cargoReleaseStatus: 'REJECTED', pendingAction: null };

/** An entry whose summary CBP holds, sent earlier as transmission `held`. */
async function heldEntry(over: Record<string, unknown> = WAITING) {
  const { org, user, filerCode } = await makeOrg();
  // Invoiced: an accepted entry becomes a charge row and nothing calls Stripe.
  await prisma.plan.upsert({ where: { id: 'test' }, update: {}, create: { id: 'test', name: 'Test', perFilingCents: 100, capabilities: [], features: [] } });
  await prisma.subscription.create({ data: { orgId: org.id, planId: 'test', status: 'active', billingMode: 'invoiced', isfCents: 100, entryLinkedCents: 100, entryOnlyCents: 100 } });
  const entry = await makeEntry(org.id, user.id, filerCode);
  const args = { docId: entry.id, orgId: org.id, userId: user.id, acknowledgeWarnings: true };
  await transmitEntryNative({ ...args, action: 'ADD' });
  const held = (await entryNow(entry.id)).lastTransmissionId!;
  await prisma.cbpTransmission.update({ where: { id: held }, data: { status: 'ACCEPTED' } });
  await prisma.abiDocument.update({
    where: { id: entry.id },
    data: {
      cbpState: 'ON_FILE', pendingAction: null, entrySummaryStatus: 'ACCEPTED',
      acceptedVersion: { payload: entry.payload, releaseRequested: true, transmissionId: held } as never, ...over,
    },
  });
  const change = async () => {
    await transmitEntryNative({ ...args, action: 'REPLACE' });
    return (await entryNow(entry.id)).lastTransmissionId!;
  };
  /** A change the bridge refuses to send, with `during` happening while it tries. */
  const unsentChange = async (during: () => Promise<unknown> = async () => {}) => {
    const send = vi.spyOn(cbpTransport, 'send').mockImplementation(async () => {
      await during();
      throw new CbpTransportUnavailableError('refused');
    });
    await transmitEntryNative({ ...args, action: 'REPLACE' });
    send.mockRestore();
  };
  return { id: entry.id, held, args, change, unsentChange };
}

interface Answer { app: 'AX' | 'SX'; verdict: Verdict; about?: string; reason?: string; receivedAt?: Date }

/** CBP's message is in our database, not handled yet. */
async function arrives(docId: string, a: Answer) {
  const tx = await prisma.cbpTransmission.findFirstOrThrow({ where: a.about ? { id: a.about } : { entityId: docId } });
  const summary = { application: a.app, verdict: a.verdict, conditions: [], keys: { entryNumber: tx.entryNumber }, narrative: a.reason ?? '' };
  return prisma.cbpInboundMessage.create({
    data: {
      environment: 'MOCK', application: a.app, rawText: JSON.stringify(summary), mqMessageId: randomUUID(),
      userDataTag: a.about ? tx.userDataTag : null, ...(a.receivedAt && { receivedAt: a.receivedAt }),
    },
  });
}

async function handle(id: string) {
  const m = await prisma.cbpInboundMessage.findUniqueOrThrow({ where: { id } });
  const row = { id, environment: m.environment, application: m.application, userDataTag: m.userDataTag, lines: m.rawText.split('\n'), receivedAt: m.receivedAt };
  const match = (await taggedTransmissionHandler(row)) ?? (await businessKeyHandler(row));
  await prisma.cbpInboundMessage.update({ where: { id }, data: { dispatchedAt: new Date(), transmissionId: match?.transmissionId, matchedEntityType: match?.entityType, matchedEntityId: match?.entityId, parsed: match?.parsed as never } });
  return match;
}
const answers = async (docId: string, a: Answer) => handle((await arrives(docId, a)).id);

describe('the order we handle answers in never changes the result', () => {
  const orders = <T>(items: T[]): T[][] =>
    items.length < 2 ? [items] : items.flatMap((x, i) => orders([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [x, ...rest]));

  type Event = [app: 'AX' | 'SX', verdict: Verdict, about: 'held' | 'change' | 'untagged' | 'untagged, before the change'];
  // Listed as CBP sent them, while a change to the held entry waits for its answer.
  const cases: Array<[name: string, events: Event[], result: object]> = [
    ['a release, then the change refused', [['SX', 'ACCEPTED', 'untagged'], ['AX', 'REJECTED', 'change']], RELEASED],
    ['a release rejection, then the change refused', [['SX', 'REJECTED', 'untagged'], ['AX', 'REJECTED', 'change']], NOT_RELEASED],
    ['the change refused, then the release rejected', [['AX', 'REJECTED', 'change'], ['SX', 'REJECTED', 'held']], NOT_RELEASED],
    ['the change refused, the release rejected, then accepted', [['AX', 'REJECTED', 'change'], ['SX', 'REJECTED', 'held'], ['SX', 'ACCEPTED', 'held']], RELEASED],
    ['a release, a rejection that may be about the refused change', [['SX', 'ACCEPTED', 'untagged, before the change'], ['SX', 'REJECTED', 'untagged'], ['AX', 'REJECTED', 'change']], RELEASED],
    ['the held entry rejected, then released', [['SX', 'REJECTED', 'held'], ['SX', 'ACCEPTED', 'held'], ['AX', 'REJECTED', 'change']], RELEASED],
    ['the held entry released, then rejected', [['SX', 'ACCEPTED', 'held'], ['SX', 'REJECTED', 'held'], ['AX', 'REJECTED', 'change']], NOT_RELEASED],
    ['an answer about the refused change itself', [['SX', 'ACCEPTED', 'change'], ['AX', 'REJECTED', 'change']], { ...WAITING, pendingAction: null }],
    ['a rejection about the refused change itself', [['SX', 'REJECTED', 'change'], ['AX', 'REJECTED', 'change']], { ...WAITING, pendingAction: null }],
    ['the accepted change released', [['SX', 'ACCEPTED', 'change'], ['AX', 'ACCEPTED', 'change']], RELEASED],
    ['the accepted change not released', [['SX', 'REJECTED', 'untagged'], ['AX', 'ACCEPTED', 'change']], NOT_RELEASED],
    ['the held entry released, the accepted change not', [['SX', 'ACCEPTED', 'held'], ['SX', 'REJECTED', 'change'], ['AX', 'ACCEPTED', 'change']], NOT_RELEASED],
    ['the held entry released, then the change accepted', [['SX', 'ACCEPTED', 'held'], ['AX', 'ACCEPTED', 'change']], RELEASED],
    ['the held entry not released, then the change accepted', [['SX', 'REJECTED', 'held'], ['AX', 'ACCEPTED', 'change']], { ...WAITING, pendingAction: null }],
    ['the held entry not released, the accepted change not either', [['SX', 'REJECTED', 'held'], ['AX', 'ACCEPTED', 'change'], ['SX', 'REJECTED', 'change']], NOT_RELEASED],
  ];

  /** Handles the events in that order; returns everything that must come out the same. */
  async function outcome(e: Awaited<ReturnType<typeof heldEntry>>, events: Event[], order: number[]) {
    const change = await e.change();
    const { createdAt } = await prisma.cbpTransmission.findUniqueOrThrow({ where: { id: change } });
    const messages: string[] = [];
    for (const [i, [app, verdict, about]] of events.entries()) {
      const receivedAt = new Date(createdAt.getTime() + (about === 'untagged, before the change' ? -1 : i + 1));
      messages.push((await arrives(e.id, { app, verdict, reason: `REASON ${i}`, about: about === 'held' ? e.held : about === 'change' ? change : undefined, receivedAt })).id);
    }
    const hooks = vi.spyOn(webhooks, 'emitWebhook').mockClear();
    for (const i of order) await handle(messages[i]);
    const events1 = hooks.mock.calls.length;
    // Handling any of them again, as after a crash, changes nothing and tells nobody again.
    for (const i of order) await handle(messages[i]);
    expect(hooks.mock.calls.length, `told once, order ${order}`).toBe(events1);
    expect(await prisma.cbpTransmission.count({ where: { entityId: e.id, acceptanceOwed: true } })).toBe(0);
    const { status, cargoReleaseStatus, pendingAction, cbpState, releaseAnswerId, lastError } = await entryNow(e.id);
    const why = JSON.parse(lastError ?? 'null') as { summary: string; action?: string } | null;
    const told = (await prisma.notification.findMany({ where: { abiDocumentId: e.id } })).map((x) => `${x.type}: ${x.message?.match(/REASON \d/)?.[0] ?? ''}`);
    return {
      now: { status, cargoReleaseStatus, pendingAction, cbpState, answer: messages.indexOf(releaseAnswerId ?? ''), why: why && [why.summary, why.action], billed: await billed(e.id) },
      told: [...new Set(told)].sort(),
    };
  }

  const refusesChange = ([app, verdict]: Event) => app === 'AX' && verdict === 'REJECTED';
  /** The news that must be out by the end: the release that counts, and a refused change, after which CBP may have deleted the entry. */
  const endsWith = (events: Event[], answer: number) => events.flatMap(([app, verdict], i) =>
    app === 'AX' && verdict === 'REJECTED' ? [`entry_rejected: REASON ${i}`]
      : i !== answer ? [] : verdict === 'REJECTED' ? [`entry_rejected: REASON ${i}`] : events.some(refusesChange) ? [] : ['entry_accepted: ']);
  /** A release answer about a change CBP refused says nothing about the entry. */
  const neverTrue = (events: Event[]) => {
    const refused = events.some(refusesChange);
    return events.flatMap(([app, , about], i) => (refused && app === 'SX' && about === 'change' ? [`entry_rejected: REASON ${i}`] : []));
  };

  describe.each([
    ['an entry waiting for its release', () => heldEntry()],
    ['an entry accepted before versions named their transmission', async () => {
      const e = await heldEntry();
      const { acceptedVersion } = await entryNow(e.id);
      await prisma.abiDocument.update({ where: { id: e.id }, data: { acceptedVersion: { ...(acceptedVersion as object), transmissionId: undefined } as never } });
      const accepted = await arrives(e.id, { app: 'AX', verdict: 'ACCEPTED', about: e.held, receivedAt: new Date(Date.now() - 1) });
      await handle(accepted.id);
      return e;
    }],
    ['an entry whose earlier release CBP rejected', async () => {
      const e = await heldEntry();
      const at = (await prisma.cbpTransmission.findUniqueOrThrow({ where: { id: e.held } })).createdAt;
      await handle((await arrives(e.id, { app: 'SX', verdict: 'REJECTED', about: e.held, reason: 'EARLIER', receivedAt: at })).id);
      return e;
    }],
  ])('%s', (start, make) => {
    it.each(cases)('%s', async (_name, events, result) => {
      const asSent = events.map((_, i) => i);
      const expected = await outcome(await make(), events, asSent);
      // With an earlier rejection, "still waiting" after a refused change means "still rejected".
      if (start !== 'an entry whose earlier release CBP rejected') expect(expected.now).toMatchObject(result);
      if (expected.now.status === 'ACCEPTED') expect(expected.told.filter((t) => t.includes('accepted'))).toHaveLength(events.some(refusesChange) ? 0 : 1);
      // The reason shown is CBP's latest: why it refused the change, or why it rejected the release.
      const refusal = events.findIndex(([app, verdict]) => app === 'AX' && verdict === 'REJECTED');
      const rejection = expected.now.status === 'REJECTED' ? expected.now.answer : -1;
      const latest = Math.max(refusal, rejection);
      if (latest >= 0) expect(expected.now.why?.[0]).toBe(`REASON ${latest}`);
      for (const order of orders(asSent).slice(1)) {
        const { now, told } = await outcome(await make(), events, order);
        expect(now, `handled in order ${order}`).toEqual(expected.now);
        // News on the way there may differ (it was true when we said it); how it ended is always told.
        for (const t of endsWith(events, now.answer)) expect(told, `order ${order}`).toContain(t);
        for (const t of neverTrue(events)) expect(told, `order ${order}`).not.toContain(t);
      }
    }, 60_000);
  });
});

describe('an accepted replacement of an entry whose release CBP rejected', () => {
  it('waits for its own release: it is not called rejected, and a new rejection is news', async () => {
    const e = await heldEntry();
    await answers(e.id, { app: 'SX', verdict: 'REJECTED', about: e.held, reason: 'HOLD' });
    const change = await e.change();
    const hooks = vi.spyOn(webhooks, 'emitWebhook');
    await answers(e.id, { app: 'AX', verdict: 'ACCEPTED', about: change });
    expect(await entryNow(e.id)).toMatchObject({ ...WAITING, pendingAction: null, lastError: null });
    expect(hooks).not.toHaveBeenCalled();
    await answers(e.id, { app: 'SX', verdict: 'REJECTED', about: change, reason: 'HOLD' });
    expect(await entryNow(e.id)).toMatchObject(NOT_RELEASED);
    expect(hooks.mock.calls.map((c) => c[1])).toEqual(['entry.rejected']);
    expect(await notices(e.id, 'rejected')).toBe(2);
  });

  it('says nothing about a rejection an earlier version of the app already announced', async () => {
    const e = await heldEntry();
    await answers(e.id, { app: 'SX', verdict: 'REJECTED', about: e.held, reason: 'HOLD' });
    await prisma.abiDocument.update({ where: { id: e.id }, data: { releaseAnswerId: null } });
    const hooks = vi.spyOn(webhooks, 'emitWebhook');
    await e.unsentChange();
    await answers(e.id, { app: 'AX', verdict: 'REJECTED', about: await e.change(), reason: 'BAD DATE' });
    expect(hooks.mock.calls.map((c) => (c[2] as { action?: string }).action)).toEqual(['REPLACE']);
  });

  it('CBP repeating the same rejection is not news', async () => {
    const e = await heldEntry();
    await answers(e.id, { app: 'SX', verdict: 'REJECTED', about: e.held, reason: 'HOLD' });
    await answers(e.id, { app: 'SX', verdict: 'REJECTED', about: e.held, reason: 'HOLD' });
    expect(await notices(e.id, 'rejected')).toBe(1);
  });
});

describe('billing', () => {
  it('happens for a release CBP gave before it accepted the cancellation', async () => {
    const e = await heldEntry();
    await transmitEntryNative({ ...e.args, action: 'DELETE' });
    const cancel = (await entryNow(e.id)).lastTransmissionId!;
    await answers(e.id, { app: 'SX', verdict: 'ACCEPTED', about: e.held });
    await answers(e.id, { app: 'AX', verdict: 'ACCEPTED', about: cancel });
    expect((await entryNow(e.id)).status).toBe('CANCELLED');
    expect(await billed(e.id)).toBe(1);
    expect(await notices(e.id, 'accepted')).toBe(0);
  });
});

describe('a release around a change that never left', () => {
  it.each(['tagged', 'untagged'])('is kept and announced once (%s)', async (kind) => {
    const e = await heldEntry();
    await e.unsentChange(() => answers(e.id, { app: 'SX', verdict: 'ACCEPTED', about: kind === 'tagged' ? e.held : undefined }));
    expect(await entryNow(e.id)).toMatchObject({ ...RELEASED, lastTransmissionId: e.held });
    await sweepStuckSends(later());
    expect(await notices(e.id, 'accepted')).toBe(1);
  });

  it('counts when it is handled only after the change was undone', async () => {
    const e = await heldEntry();
    let message = '';
    await e.unsentChange(async () => { message = (await arrives(e.id, { app: 'SX', verdict: 'ACCEPTED' })).id; });
    expect(await entryNow(e.id)).toMatchObject(WAITING);
    expect(await handle(message)).toMatchObject({ transmissionId: e.held });
    expect(await entryNow(e.id)).toMatchObject(RELEASED);
  });

  it('is kept when an earlier change had been refused', async () => {
    const e = await heldEntry();
    const refused = await e.change();
    await answers(e.id, { app: 'AX', verdict: 'REJECTED', about: refused });
    await e.unsentChange(() => answers(e.id, { app: 'SX', verdict: 'ACCEPTED' }));
    expect(await entryNow(e.id)).toMatchObject({ ...RELEASED, lastTransmissionId: refused });
  });

  it('two unsent changes: the newer answer wins', async () => {
    const e = await heldEntry();
    await e.unsentChange(() => answers(e.id, { app: 'SX', verdict: 'REJECTED' }));
    await e.unsentChange(() => answers(e.id, { app: 'SX', verdict: 'ACCEPTED' }));
    expect(await entryNow(e.id)).toMatchObject({ ...RELEASED, lastError: null });
  });

  it.each(['tagged', 'untagged'])('a rejection keeps CBP\'s reason, and people hear about it once (%s)', async (kind) => {
    const e = await heldEntry();
    const hooks = vi.spyOn(webhooks, 'emitWebhook');
    await e.unsentChange(() => answers(e.id, { app: 'SX', verdict: 'REJECTED', reason: 'HOLD', about: kind === 'tagged' ? e.held : undefined }));
    expect(await entryNow(e.id)).toMatchObject({ ...NOT_RELEASED, lastError: expect.stringContaining('HOLD') });
    expect(await notices(e.id, 'rejected')).toBe(1);
    expect(hooks).toHaveBeenCalledOnce();
  });

  it('puts back an accepted entry without a trace', async () => {
    const e = await heldEntry({ status: 'ACCEPTED', cargoReleaseStatus: 'ACCEPTED' });
    await e.unsentChange();
    expect(await entryNow(e.id)).toMatchObject({ ...RELEASED, lastError: null });
    expect(await notices(e.id, 'accepted')).toBe(0);
  });

  it('a rejection that may be about a refused change does not undo an accepted release', async () => {
    const e = await heldEntry({ status: 'ACCEPTED', cargoReleaseStatus: 'ACCEPTED' });
    await e.unsentChange();
    const refused = await e.change();
    await answers(e.id, { app: 'AX', verdict: 'REJECTED', about: refused });
    expect(await answers(e.id, { app: 'SX', verdict: 'REJECTED' })).toMatchObject({ transmissionId: refused });
    await e.unsentChange(() => answers(e.id, { app: 'SX', verdict: 'REJECTED' }));
    expect(await entryNow(e.id)).toMatchObject(RELEASED);
  });
});

describe('announcing an acceptance', () => {
  it('waits while a change is waiting, and does not happen once CBP refused it: it may have deleted the entry', async () => {
    const e = await heldEntry();
    const change = await e.change();
    await answers(e.id, { app: 'SX', verdict: 'ACCEPTED', about: e.held });
    await sweepStuckSends(later());
    expect(await notices(e.id, 'accepted')).toBe(0);
    await answers(e.id, { app: 'AX', verdict: 'REJECTED', about: change });
    expect(await entryNow(e.id)).toMatchObject({ status: 'ACCEPTED', onFileUncertain: true });
    expect(await notices(e.id, 'accepted')).toBe(0);
    expect(await billed(e.id), 'CBP did accept it').toBe(1);
    expect(await notices(e.id, 'rejected'), 'the refused change').toBe(1);
  });

  it.each(['the release', 'the summary'])('still happens when the server dies right after storing %s', async (last) => {
    const e = await heldEntry();
    const change = last === 'the summary' ? await e.change() : null;
    if (change) await answers(e.id, { app: 'SX', verdict: 'ACCEPTED', about: change });
    const real = prisma.cbpTransmission.findMany.bind(prisma.cbpTransmission) as (a: never) => Promise<never>;
    const announcing = vi.spyOn(prisma.cbpTransmission, 'findMany').mockImplementation(((a: { where: { acceptanceOwed?: boolean } }) =>
      (a.where.acceptanceOwed ? Promise.reject(new Error('the server died')) : real(a as never))) as never);
    await expect(answers(e.id, change ? { app: 'AX', verdict: 'ACCEPTED', about: change } : { app: 'SX', verdict: 'ACCEPTED' })).rejects.toThrow('the server died');
    announcing.mockRestore();
    expect(await entryNow(e.id)).toMatchObject(RELEASED);
    expect(await notices(e.id, 'accepted')).toBe(0);
    await sweepStuckSends(later());
    expect(await notices(e.id, 'accepted')).toBe(1);
  });

  it('does not happen when CBP cancelled the entry since', async () => {
    const e = await heldEntry({ status: 'CANCELLED', cargoReleaseStatus: 'CANCELLED' });
    await prisma.cbpTransmission.update({ where: { id: e.held }, data: { acceptanceOwed: true } });
    await sweepStuckSends(later());
    expect(await notices(e.id, 'accepted')).toBe(0);
    expect((await prisma.cbpTransmission.findUniqueOrThrow({ where: { id: e.held } })).acceptanceOwed).toBe(false);
  });
});

describe('announcing from two places at once', () => {
  it('tells people once', async () => {
    const e = await heldEntry({ status: 'ACCEPTED', cargoReleaseStatus: 'ACCEPTED' });
    await prisma.cbpTransmission.update({ where: { id: e.held }, data: { acceptanceOwed: true } });
    const hooks = vi.spyOn(webhooks, 'emitWebhook');
    await Promise.all([announceOwed(e.id), announceOwed(e.id), announceOwed(e.id)]);
    expect(hooks).toHaveBeenCalledOnce();
  });

  it('keeps an acceptance that arrives while an older one is being cleared', async () => {
    const e = await heldEntry({ status: 'REJECTED', cargoReleaseStatus: 'REJECTED' });
    await prisma.cbpTransmission.update({ where: { id: e.held }, data: { acceptanceOwed: true } });
    const real = prisma.abiDocument.findUnique.bind(prisma.abiDocument) as (a: never) => Promise<unknown>;
    vi.spyOn(prisma.abiDocument, 'findUnique').mockImplementationOnce((async (a: never) => {
      const doc = await real(a);
      await prisma.cbpTransmission.update({ where: { id: e.held }, data: { acceptanceOwed: true } });
      return doc;
    }) as never);
    await announceOwed(e.id);
    expect((await prisma.cbpTransmission.findUniqueOrThrow({ where: { id: e.held } })).acceptanceOwed).toBe(true);
  });
});

describe('what CBP said last stays', () => {
  it('a late release never revives an entry CBP cancelled', async () => {
    const e = await heldEntry();
    await applyEntryStatusNotice({ number: null, docId: e.id, summary: { notices: [{ code: '23', narrative: 'CANCELLED', date: '122526', time: '0101' }] } as never });
    await answers(e.id, { app: 'SX', verdict: 'ACCEPTED' });
    expect(await entryNow(e.id)).toMatchObject({ status: 'CANCELLED', cargoReleaseStatus: 'CANCELLED' });
  });

  it('why a change was refused is still shown after the release is accepted', async () => {
    const e = await heldEntry({ status: 'REJECTED', cargoReleaseStatus: 'REJECTED', lastError: '{"summary":"HOLD"}' });
    const refused = await e.change();
    await answers(e.id, { app: 'AX', verdict: 'REJECTED', about: refused, reason: 'BAD DATE' });
    await answers(e.id, { app: 'SX', verdict: 'ACCEPTED' });
    expect(await entryNow(e.id)).toMatchObject({ ...RELEASED, lastError: expect.stringContaining('BAD DATE') });
  });

  it('why a change was refused is not replaced by the older release rejection', async () => {
    const e = await heldEntry();
    await answers(e.id, { app: 'SX', verdict: 'REJECTED', reason: 'HOLD' });
    await answers(e.id, { app: 'AX', verdict: 'REJECTED', about: await e.change(), reason: 'BAD DATE' });
    expect((await entryNow(e.id)).lastError).toContain('BAD DATE');
  });

  it('CBP\'s reason outranks our own timeout', async () => {
    const e = await heldEntry();
    vi.spyOn(cbpTransport, 'send').mockImplementation(async () => {
      await answers(e.id, { app: 'SX', verdict: 'REJECTED', about: e.held, reason: 'HOLD' });
      throw new Error('timeout');
    });
    await e.change();
    expect((await entryNow(e.id)).lastError).toContain('HOLD');
  });
});

describe('at the same moment', () => {
  it('an answer to the change and a release of the held entry both land', async () => {
    for (let i = 0; i < 10; i++) {
      const e = await heldEntry();
      const change = await e.change();
      const release = await arrives(e.id, { app: 'SX', verdict: 'ACCEPTED', about: e.held });
      const refusal = await arrives(e.id, { app: 'AX', verdict: 'REJECTED', about: change });
      await Promise.all([handle(release.id), handle(refusal.id), sweepStuckSends(later())]);
      expect(await entryNow(e.id)).toMatchObject(RELEASED);
    }
  }, 30_000);

  it('a release and a new change never overwrite each other', async () => {
    for (let i = 0; i < 10; i++) {
      const e = await heldEntry();
      const release = await arrives(e.id, { app: 'SX', verdict: 'ACCEPTED', about: e.held });
      const [, sent] = await Promise.all([handle(release.id), transmitEntryNative({ ...e.args, action: 'REPLACE' })]);
      const now = await entryNow(e.id);
      expect(now.cargoReleaseStatus).toBe('ACCEPTED');
      expect(now.pendingAction).toBe(sent.httpStatus === 202 ? 'REPLACE' : null);
    }
  }, 30_000);

  it('does not send an entry whose CBP reason changed while it was being built', async () => {
    const e = await heldEntry({ status: 'REJECTED', cargoReleaseStatus: 'REJECTED', lastError: 'A' });
    const real = prisma.$transaction.bind(prisma) as (fn: never) => Promise<unknown>;
    vi.spyOn(prisma, '$transaction').mockImplementationOnce((async (fn: never) => {
      await prisma.abiDocument.update({ where: { id: e.id }, data: { lastError: 'B' } });
      return real(fn);
    }) as never);
    expect((await transmitEntryNative({ ...e.args, action: 'REPLACE' })).httpStatus).toBe(409);
    expect(await entryNow(e.id)).toMatchObject({ lastError: 'B', pendingAction: null });
  });
});

describe('a release answer does not settle the entry summary sent with it', () => {
  const sendNow = (id: string) => prisma.cbpTransmission.findUniqueOrThrow({ where: { id } });

  it('the send keeps waiting for the summary answer', async () => {
    const e = await heldEntry();
    const change = await e.change();
    await answers(e.id, { app: 'SX', verdict: 'ACCEPTED', about: change });
    expect(await sendNow(change)).toMatchObject({ status: 'SENT', respondedAt: null });
    await answers(e.id, { app: 'AX', verdict: 'ACCEPTED', about: change });
    expect(await sendNow(change)).toMatchObject({ status: 'ACCEPTED', respondedAt: expect.any(Date) });
  });

  it.each(['ACCEPTED', 'REJECTED'] as const)('nor does it change what CBP said about the summary (%s)', async (said) => {
    const e = await heldEntry();
    const change = await e.change();
    await answers(e.id, { app: 'AX', verdict: said, about: change });
    await answers(e.id, { app: 'SX', verdict: said === 'ACCEPTED' ? 'REJECTED' : 'ACCEPTED', about: change });
    expect((await sendNow(change)).status).toBe(said);
  });

  it.each(['UNKNOWN', 'QUEUED', 'FAILED'])('it proves that CBP has a send that was %s', async (status) => {
    const e = await heldEntry();
    const change = await e.change();
    await prisma.cbpTransmission.update({ where: { id: change }, data: { status, sentAt: null, lastError: 'connection lost' } });
    await answers(e.id, { app: 'SX', verdict: 'ACCEPTED', about: change });
    expect(await sendNow(change)).toMatchObject({ status: 'SENT', sentAt: expect.any(Date), lastError: null });
  });

  it('also when we cannot read what it says', async () => {
    const e = await heldEntry();
    const change = await e.change();
    await prisma.cbpTransmission.update({ where: { id: change }, data: { status: 'UNKNOWN' } });
    await answers(e.id, { app: 'SX', verdict: 'INFO', about: change });
    expect((await sendNow(change)).status).toBe('SENT');
  });
});
