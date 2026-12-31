/**
 * Reading CBP statements (docs/specs/cbp-ach.md, task 4): a customer sees
 * only its own, only while CBP_STATEMENTS lets it; staff see every one,
 * held ones too, whatever the switch says.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { serve } from '../../__dbtests__/http.js';
import { makeOrg } from '../../__dbtests__/fixtures.js';
import { entryOf, ms, numberOf, pf, statementMessage } from '../../__dbtests__/statementLines.js';
import { prisma } from '../../config/database.js';
import { env } from '../../config/env.js';
import { dispatchPending } from '../../services/cbp/dispatcher.js';
import { statementHandler } from '../../services/cbp/statements.js';
import statements from '../statements.js';
import cbpTraffic from '../cbpTraffic.js';

let api: Awaited<ReturnType<typeof serve>>;
const setting = env.CBP_STATEMENTS;
beforeAll(async () => { api = await serve({ '/statements': statements, '/admin/cbp': cbpTraffic }); });
afterAll(async () => { env.CBP_STATEMENTS = setting; await api.stop(); await prisma.$disconnect(); });
beforeEach(async () => {
  env.CBP_STATEMENTS = 'all';
  await prisma.$executeRaw`UPDATE cbp_inbound_messages SET dispatched_at = now(), matched_entity_type = 'TEST_DONE' WHERE dispatched_at IS NULL`;
});

const dispatch = () => dispatchPending({ environment: 'MOCK', scope: 'abi', handlers: [statementHandler] });

async function broker(staff = false) {
  const made = await makeOrg();
  if (staff) await prisma.user.update({ where: { id: made.user.id }, data: { isPlatformAdmin: true } });
  return made;
}

/** A broker with one daily statement of two entries: $1,000.00 duty + $25.00 MPF + $12.50 HMF, and $500.00 duty. */
async function withStatement() {
  const b = await broker();
  const a = await entryOf(b.org.id, b.user.id, b.filerCode, 100000, { mpf: 2500, hmf: 1250 });
  const c = await entryOf(b.org.id, b.user.id, b.filerCode, 50000);
  const number = numberOf('A');
  await statementMessage(pf(number, b.filerCode, [a, c]));
  await dispatch();
  const s = await prisma.cbpStatement.findUniqueOrThrow({ where: { environment_statementNumber: { environment: 'MOCK', statementNumber: number } } });
  return { ...b, a, c, number, id: s.id };
}

describe('the switch', () => {
  it.each(['/statements', '/statements/00000000-0000-0000-0000-000000000000', '/statements/entry/00000000-0000-0000-0000-000000000000'])('off: %s is not there', async (path) => {
    const b = await withStatement();
    env.CBP_STATEMENTS = 'off';
    expect((await api.call(b.user.id, 'GET', path)).status).toBe(404);
  });

  it('staff: only platform admins', async () => {
    const b = await withStatement();
    env.CBP_STATEMENTS = 'staff';
    expect((await api.call(b.user.id, 'GET', '/statements')).status).toBe(404);
    await prisma.user.update({ where: { id: b.user.id }, data: { isPlatformAdmin: true } });
    expect((await api.call(b.user.id, 'GET', '/statements')).status).toBe(200);
  });
});

describe('a customer', () => {
  it('lists its own statements', async () => {
    const b = await withStatement();
    const other = await withStatement();
    const res = await api.call(b.user.id, 'GET', '/statements');
    expect(res.status).toBe(200);
    expect(res.body.statements).toEqual([expect.objectContaining({
      id: b.id, statementNumber: b.number, kind: 'DAILY', stage: 'PRELIMINARY', status: 'Preliminary', changed: false,
      printDate: '2027-01-14', amountDueCents: 153750, amountPaidCents: null, entries: 2, onMonthly: null,
    })]);
    expect(res.body.statements.map((s: { id: string }) => s.id)).not.toContain(other.id);
  });

  it('reads one, with each entry\'s own line and CBP\'s fees by name', async () => {
    const b = await withStatement();
    const res = await api.call(b.user.id, 'GET', `/statements/${b.id}`);
    expect(res.status).toBe(200);
    const s = res.body.statement;
    expect(s).toMatchObject({ statementNumber: b.number, amountDueCents: 153750, entriesAddUp: true, filerCode: b.filerCode });
    const line = s.entries.find((e: { abiDocumentId: string }) => e.abiDocumentId === b.a.docId);
    expect(line).toMatchObject({
      entryNumber: b.a.entryNumber, dutyCents: 100000, taxCents: 0, lineCents: 103750, payIndicator: 'Y', deleted: false,
      fees: [{ classCode: '499', label: 'Merchandise processing fee (MPF)', cents: 2500 }, { classCode: '501', label: 'Harbor maintenance fee (HMF)', cents: 1250 }],
    });
  });

  it('says when the entry lines do not add up to CBP\'s total', async () => {
    const b = await broker();
    const a = await entryOf(b.org.id, b.user.id, b.filerCode, 100000);
    const number = numberOf('A');
    await statementMessage(pf(number, b.filerCode, [a], { total: 99000 }));
    await dispatch();
    const list = await api.call(b.user.id, 'GET', '/statements');
    const res = await api.call(b.user.id, 'GET', `/statements/${list.body.statements[0].id}`);
    expect(res.body.statement).toMatchObject({ amountDueCents: 99000, entriesAddUp: false, entriesCents: 100000 });
  });

  it('sees the statement line of one of its entries', async () => {
    const b = await withStatement();
    const res = await api.call(b.user.id, 'GET', `/statements/entry/${b.a.docId}`);
    expect(res.status).toBe(200);
    expect(res.body.lines).toEqual([expect.objectContaining({ statementId: b.id, statementNumber: b.number, kind: 'DAILY', stage: 'PRELIMINARY', printDate: '2027-01-14', lineCents: 103750, deleted: false })]);
  });

  it('cannot read another customer\'s statement, or an entry line of it', async () => {
    const b = await withStatement();
    const other = await withStatement();
    expect((await api.call(b.user.id, 'GET', `/statements/${other.id}`)).status).toBe(404);
    expect((await api.call(b.user.id, 'GET', `/statements/entry/${other.a.docId}`)).body.lines).toEqual([]);
  });

  it('does not see a statement held for staff, though its entry is on it', async () => {
    const b = await broker();
    const a = await entryOf(b.org.id, b.user.id, b.filerCode, 100000);
    const number = numberOf('A');
    await statementMessage(pf(number, b.filerCode, [a, { filer: b.filerCode, entry: '99999999', cents: 100 }]));
    await dispatch();
    expect((await api.call(b.user.id, 'GET', '/statements')).body.statements).toEqual([]);
    expect((await api.call(b.user.id, 'GET', `/statements/entry/${a.docId}`)).body.lines).toEqual([]);
  });

  it('sees which monthly statement a periodic daily one is on, and the periodic daily ones on a monthly one', async () => {
    const b = await broker();
    const a = await entryOf(b.org.id, b.user.id, b.filerCode, 50000);
    const pds = numberOf('B');
    await statementMessage(pf(pds, b.filerCode, [{ ...a, type: '6' }]));
    await dispatch();
    const monthly = numberOf('P');
    await statementMessage(ms(monthly, b.filerCode, [[pds, 50000]]), 'MS');
    await dispatch();
    const list = (await api.call(b.user.id, 'GET', '/statements')).body.statements as Array<{ id: string; statementNumber: string; onMonthly: unknown; dueDate: string | null }>;
    const m = list.find((s) => s.statementNumber === monthly)!;
    expect(m.dueDate).toBe('2027-02-22');
    expect(list.find((s) => s.statementNumber === pds)!.onMonthly).toEqual({ id: m.id, statementNumber: monthly, dueDate: '2027-02-22' });
    const detail = (await api.call(b.user.id, 'GET', `/statements/${m.id}`)).body.statement;
    expect(detail.periodicDaily).toEqual([expect.objectContaining({ statementNumber: pds, statementId: list.find((s) => s.statementNumber === pds)!.id, amountCents: 50000, presentationDate: '2027-01-15' })]);
  });
});

describe('staff', () => {
  it('list every statement, held ones first with the reason, whatever the switch', async () => {
    env.CBP_STATEMENTS = 'off';
    const staff = await broker(true);
    const b = await broker();
    const a = await entryOf(b.org.id, b.user.id, 'S7P', 100000);
    const number = numberOf('A');
    await statementMessage(pf(number, 'S7P', [a]));
    await dispatch();
    const res = await api.call(staff.user.id, 'GET', '/admin/cbp/statements');
    expect(res.status).toBe(200);
    expect(res.body.statements[0]).toMatchObject({ statementNumber: number, held: true, heldReason: 'under our own filer code', orgName: null });
    const detail = await api.call(staff.user.id, 'GET', `/admin/cbp/statements/${res.body.statements[0].id}`);
    expect(detail.body.statement).toMatchObject({ statementNumber: number, heldReason: 'under our own filer code' });
    expect(detail.body.statement.entries[0]).toMatchObject({ abiDocumentId: a.docId, orgName: 'Test Broker' });
  });

  it('only staff', async () => {
    const b = await broker();
    expect((await api.call(b.user.id, 'GET', '/admin/cbp/statements')).status).toBe(403);
  });
});
