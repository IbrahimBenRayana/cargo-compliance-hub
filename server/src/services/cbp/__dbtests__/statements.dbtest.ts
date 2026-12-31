/**
 * CBP statements (PF, MS) stored and matched to one customer
 * (docs/specs/cbp-ach.md, task 3). All values are made up.
 */
import { randomUUID } from 'node:crypto';
import { it, expect, beforeEach, afterAll, describe } from 'vitest';
import { prisma } from '../../../config/database.js';
import { makeOrg, makeEntry } from '../../../__dbtests__/fixtures.js';
import { dispatchPending } from '../dispatcher.js';
import { readStoredStatements, statementHandler } from '../statements.js';

afterAll(() => prisma.$disconnect());
beforeEach(async () => {
  await prisma.$executeRaw`UPDATE cbp_inbound_messages SET dispatched_at = now(), matched_entity_type = 'TEST_DONE' WHERE dispatched_at IS NULL OR matched_entity_type IS NULL`;
});

// ── 80-character records at CBP's printed positions ────────
function rec(parts: [number, string][]): string {
  const chars = Array(80).fill(' ');
  for (const [start, text] of parts) for (let i = 0; i < text.length; i++) chars[start - 1 + i] = text[i];
  return chars.join('');
}
const n11 = (cents: number) => String(cents).padStart(11, '0');
const envelope = (app: string, body: string[]) => [
  rec([[1, 'A'], [2, '1303S7P'], [14, '011427']]), rec([[1, 'B'], [4, '1303S7P'], [11, app]]), ...body, rec([[1, 'Y'], [4, '1303S7P']]), rec([[1, 'Z'], [2, '1303S7P']]),
];
type Line = { filer: string; entry: string; cents: number; type?: string };
const q1 = (l: Line) => rec([[1, 'Q1'], [3, '1303'], [7, l.filer], [12, l.entry], [22, '12-3456789AB'], [34, '011427'], [40, n11(l.cents)], [51, n11(0)], [62, 'N'], [78, '01']]);
const q2 = (l: Line) => rec([[1, 'Q2'], [3, '1303'], [7, l.filer], [12, l.entry], [21, n11(0)], [32, n11(0)], [54, l.type ?? '2'], [55, 'Y']]);
const totals = (id: 'Q3' | 'Q5', number: string, filer: string, cents: number) =>
  rec([[1, id], [3, number], [15, '011427'], [21, filer], [38, n11(cents)], [49, n11(0)], [60, n11(0)], [71, '1303']]);
const amount = (id: 'Q4' | 'Q6', cents: number, count: number) => rec([[1, id], [3, n11(0)], [14, n11(0)], [25, n11(cents)], [47, String(count).padStart(5, '0')], [52, '00000']]);

function pf(number: string, filer: string, lines: Line[], opts: { final?: boolean; deleted?: Line[] } = {}) {
  const sum = lines.reduce((s, l) => s + l.cents, 0);
  return envelope('PF', [
    ...lines.flatMap((l) => [q1(l), q2(l)]),
    totals('Q3', number, filer, sum), amount('Q4', sum, lines.length),
    ...(opts.final ? [totals('Q5', number, filer, sum), amount('Q6', sum, lines.length)] : []),
    ...(opts.deleted ?? []).map((d) => rec([[1, 'Q7'], [3, number], [13, d.filer], [18, d.entry], [26, 'ABI']])),
  ]);
}

/** A statement number nobody else in this run uses. */
const numberOf = (letter: string) => `33${String(Math.floor(Math.random() * 1e5)).padStart(5, '0')}${letter}01`;

async function message(lines: string[], application = 'PF', over: Record<string, unknown> = {}) {
  return prisma.cbpInboundMessage.create({ data: { environment: 'MOCK', mqMessageId: randomUUID().replaceAll('-', ''), rawText: lines.join('\n'), application, ...over } });
}
const dispatch = () => dispatchPending({ environment: 'MOCK', scope: 'abi', handlers: [statementHandler] });
const row = (id: string) => prisma.cbpInboundMessage.findUniqueOrThrow({ where: { id } });
const statement = (statementNumber: string) =>
  prisma.cbpStatement.findUniqueOrThrow({ where: { environment_statementNumber: { environment: 'MOCK', statementNumber } }, include: { entries: { orderBy: { entryNumber: 'asc' } }, rollups: true } });

/** One of the org's entries as it appears on a statement: 7 digits and the check digit. */
async function entryOf(orgId: string, userId: string, filer: string, cents: number): Promise<Line & { docId: string }> {
  const doc = await makeEntry(orgId, userId, filer);
  return { filer, entry: doc.entryNumber!.replace(/-/g, '').slice(3), cents, docId: doc.id };
}

describe('daily statements', () => {
  it('stores a statement whose entries are all one customer\'s, linked to them', async () => {
    const { org, user, filerCode } = await makeOrg();
    const a = await entryOf(org.id, user.id, filerCode, 100000);
    const b = await entryOf(org.id, user.id, filerCode, 25040);
    const n = numberOf('A');
    const m = await message(pf(n, filerCode, [a, b]));
    await dispatch();

    const s = await statement(n);
    expect(s).toMatchObject({ orgId: org.id, heldReason: null, kind: 'DAILY', stage: 'PRELIMINARY', filerCode, processingPort: '1303', amountDueCents: 125040n, amountPaidCents: null, version: 1, firstMessageId: m.id, latestMessageId: m.id });
    expect(s.printDate?.toISOString().slice(0, 10)).toBe('2027-01-14');
    expect(s.entries.map((e) => e.abiDocumentId).sort()).toEqual([a.docId, b.docId].sort());
    expect(await row(m.id)).toMatchObject({ matchedEntityType: 'cbp_statement', matchedEntityId: s.id });
  });

  it('a final statement adds what was paid without changing the version', async () => {
    const { org, user, filerCode } = await makeOrg();
    const a = await entryOf(org.id, user.id, filerCode, 50000);
    const n = numberOf('A');
    await message(pf(n, filerCode, [a]));
    await dispatch();
    const f = await message(pf(n, filerCode, [a], { final: true }));
    await dispatch();
    expect(await statement(n)).toMatchObject({ stage: 'FINAL', amountDueCents: 50000n, amountPaidCents: 50000n, version: 1, latestMessageId: f.id });
    expect((await statement(n)).entries).toHaveLength(1);
  });

  it('a statement CBP sends again with another amount gets a new version', async () => {
    const { org, user, filerCode } = await makeOrg();
    const a = await entryOf(org.id, user.id, filerCode, 50000);
    const n = numberOf('A');
    await message(pf(n, filerCode, [a]));
    await dispatch();
    await message(pf(n, filerCode, [{ ...a, cents: 40000 }]));
    await dispatch();
    expect(await statement(n)).toMatchObject({ amountDueCents: 40000n, version: 2 });
  });

  it('an entry CBP takes off the statement is marked deleted, and the version goes up', async () => {
    const { org, user, filerCode } = await makeOrg();
    const a = await entryOf(org.id, user.id, filerCode, 50000);
    const b = await entryOf(org.id, user.id, filerCode, 10000);
    const n = numberOf('A');
    await message(pf(n, filerCode, [a, b]));
    await dispatch();
    await message(pf(n, filerCode, [a], { deleted: [b] }));
    await dispatch();
    const s = await statement(n);
    expect(s.version).toBe(2);
    const gone = s.entries.find((e) => e.abiDocumentId === b.docId)!;
    expect(gone.deletedAt).not.toBeNull();
    expect(gone.deletedSource).toBe('ABI');
  });

  it('reading the same message twice changes nothing', async () => {
    const { org, user, filerCode } = await makeOrg();
    const a = await entryOf(org.id, user.id, filerCode, 50000);
    const n = numberOf('A');
    const m = await message(pf(n, filerCode, [a]));
    await dispatch();
    await prisma.cbpInboundMessage.update({ where: { id: m.id }, data: { dispatchedAt: null } });
    await dispatch();
    const s = await statement(n);
    expect(s.version).toBe(1);
    expect(s.entries).toHaveLength(1);
  });

  it('marks a periodic daily statement from its entries', async () => {
    const { org, user, filerCode } = await makeOrg();
    const a = await entryOf(org.id, user.id, filerCode, 50000);
    const n = numberOf('B');
    await message(pf(n, filerCode, [{ ...a, type: '6' }]));
    await dispatch();
    expect((await statement(n)).kind).toBe('PERIODIC_DAILY');
  });
});

describe('held for staff: shown to no customer', () => {
  it.each([
    ['its entries belong to two customers', 'entries belong to more than one customer'],
    ['an entry matches no filing here', '1 entry matches no filing here'],
  ])('when %s', async (what, reason) => {
    const one = await makeOrg();
    const a = await entryOf(one.org.id, one.user.id, one.filerCode, 50000);
    const other = await makeOrg();
    const b = what.includes('two')
      ? await entryOf(other.org.id, other.user.id, one.filerCode, 10000)
      : { filer: one.filerCode, entry: '99999999', cents: 10000 };
    const n = numberOf('A');
    const m = await message(pf(n, one.filerCode, [a, b]));
    await dispatch();
    expect(await statement(n)).toMatchObject({ orgId: null, heldReason: reason });
    // Left in the list of messages that match no filing, so staff are told.
    expect(await row(m.id)).toMatchObject({ matchedEntityType: null, dispatchedAt: expect.any(Date) });
  });

  it('when it is under our own filer code', async () => {
    const { org, user } = await makeOrg();
    const a = await entryOf(org.id, user.id, 'S7P', 50000);
    const n = numberOf('A');
    await message(pf(n, 'S7P', [a]));
    await dispatch();
    expect(await statement(n)).toMatchObject({ orgId: null, heldReason: 'under our own filer code' });
  });

  it('a held statement that later matches one customer is shown to them', async () => {
    const { org, user, filerCode } = await makeOrg();
    const a = await entryOf(org.id, user.id, filerCode, 50000);
    const n = numberOf('A');
    await message(pf(n, filerCode, [a, { filer: filerCode, entry: '99999999', cents: 10000 }]));
    await dispatch();
    await message(pf(n, filerCode, [a], { deleted: [{ filer: filerCode, entry: '99999999', cents: 0 }] }));
    await dispatch();
    expect(await statement(n)).toMatchObject({ orgId: org.id, heldReason: null });
  });
});

describe('periodic monthly statements', () => {
  const msQ1 = (pds: string, filer: string, cents: number) =>
    rec([[1, 'Q1'], [3, pds], [13, '1303'], [17, filer], [20, '12-3456789AB'], [32, '011427'], [38, '011527'], [44, n11(cents)], [55, n11(0)]]);
  const msAmounts = (id: 'Q2' | 'Q4', cents: number) => rec([[1, id], [3, n11(0)], [14, n11(0)], [25, n11(cents)]]);
  const ms = (number: string, filer: string, pds: [string, number][]) => envelope('MS', [
    ...pds.flatMap(([p, c]) => [msQ1(p, filer, c), msAmounts('Q2', c)]),
    rec([[1, 'Q3'], [3, number], [13, '021727'], [19, '022227'], [25, filer], [28, '12-3456789AB'], [40, n11(pds.reduce((s, [, c]) => s + c, 0))], [51, n11(0)]]),
    msAmounts('Q4', pds.reduce((s, [, c]) => s + c, 0)),
  ]);

  it('belongs to the customer whose periodic daily statements it lists, linked to them', async () => {
    const { org, user, filerCode } = await makeOrg();
    const a = await entryOf(org.id, user.id, filerCode, 50000);
    const pds = numberOf('B');
    await message(pf(pds, filerCode, [{ ...a, type: '6' }]));
    await dispatch();
    const monthly = numberOf('P');
    await message(ms(monthly, filerCode, [[pds, 50000]]), 'MS');
    await dispatch();
    const s = await statement(monthly);
    expect(s).toMatchObject({ orgId: org.id, kind: 'PERIODIC_MONTHLY', amountDueCents: 50000n });
    expect(s.dueDate?.toISOString().slice(0, 10)).toBe('2027-02-22');
    expect(s.rollups).toEqual([expect.objectContaining({ statementNumber: pds, periodicDailyStatementId: (await statement(pds)).id, amountCents: 50000n })]);
  });

  it('is held while a periodic daily statement on it is unknown here, and linked when it comes', async () => {
    const { org, user, filerCode } = await makeOrg();
    const pds = numberOf('B');
    const monthly = numberOf('P');
    await message(ms(monthly, filerCode, [[pds, 50000]]), 'MS');
    await dispatch();
    expect(await statement(monthly)).toMatchObject({ orgId: null, heldReason: '1 periodic daily statement on it is not here' });

    const a = await entryOf(org.id, user.id, filerCode, 50000);
    await message(pf(pds, filerCode, [{ ...a, type: '6' }]));
    await dispatch();
    const s = await statement(monthly);
    expect(s.rollups[0].periodicDailyStatementId).toBe((await statement(pds)).id);
    expect(s).toMatchObject({ orgId: org.id, heldReason: null });
  });
});

describe('what the handler leaves alone', () => {
  it('a message that is not a statement', async () => {
    const m = await message(['nonsense'], 'UC');
    expect(await statementHandler({ id: m.id, environment: 'MOCK', application: 'UC', userDataTag: null, lines: ['nonsense'] })).toBeNull();
  });

  it('a statement message with nothing readable is left for staff', async () => {
    const m = await message(envelope('PF', [rec([[1, 'Q1'], [3, '1303']])]));
    await dispatch();
    expect(await row(m.id)).toMatchObject({ matchedEntityType: null });
  });
});

describe('statements stored before this was built', () => {
  it('are read once from the messages that matched no filing', async () => {
    const { org, user, filerCode } = await makeOrg();
    const a = await entryOf(org.id, user.id, filerCode, 50000);
    const n = numberOf('A');
    const m = await message(pf(n, filerCode, [a]), 'PF', { dispatchedAt: new Date() });
    const reviewed = await message(pf(numberOf('A'), filerCode, [a]), 'PF', { dispatchedAt: new Date(), reviewedAt: new Date() });
    expect(await readStoredStatements('MOCK')).toMatchObject({ read: 1, matched: 1 });
    expect(await row(m.id)).toMatchObject({ matchedEntityType: 'cbp_statement', matchedEntityId: (await statement(n)).id });
    expect((await row(reviewed.id)).matchedEntityType).toBeNull();
    expect(await readStoredStatements('MOCK')).toMatchObject({ read: 0 });
  });
});
