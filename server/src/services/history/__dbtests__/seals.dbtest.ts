/** The history of who did what: the database refuses to change it, and a change made around that is found. */
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '../../../config/database.js';
import { makeOrg } from '../../../__dbtests__/fixtures.js';

const tellStaff = vi.hoisted(() => vi.fn());
vi.mock('../../cbp/failingMessages.js', async (orig) => ({ ...(await orig<object>()), tellStaff }));
const { checkHistory, checkHistoryAndTell, sealHistory } = await import('../seals.js');

const write = (action = 'test.done', over: object = {}) => prisma.auditLog.create({ data: { action, newValue: { n: 1 }, ...over } });
/** As somebody with the database password could. */
const around = async (sql: string) => {
  await prisma.$transaction([
    prisma.$executeRawUnsafe('SET LOCAL session_replication_role = replica'),
    prisma.$executeRawUnsafe(sql),
  ]);
};
const age = () => around("UPDATE audit_logs SET created_at = created_at - interval '1 hour' WHERE seal_id IS NULL");
const seal = async () => { await age(); return sealHistory(); };

beforeEach(async () => {
  tellStaff.mockReset().mockResolvedValue(true);
  await around('TRUNCATE audit_logs, audit_seals').catch(async () => {
    await around('DELETE FROM audit_logs');
    await around('DELETE FROM audit_seals');
  });
});

describe('the database', () => {
  it('refuses to change, delete or empty the history and its seals', async () => {
    const { id } = await write();
    await seal();
    await expect(prisma.auditLog.update({ where: { id }, data: { action: 'other' } })).rejects.toThrow(/cannot be changed/);
    await expect(prisma.auditLog.update({ where: { id }, data: { sealId: 9 } })).rejects.toThrow(/cannot be changed/);
    await expect(prisma.auditLog.delete({ where: { id } })).rejects.toThrow(/cannot be changed/);
    await expect(prisma.$executeRawUnsafe('TRUNCATE audit_logs')).rejects.toThrow(/cannot be changed/);
    await expect(prisma.auditSeal.updateMany({ data: { hash: 'x' } })).rejects.toThrow(/cannot be changed/);
    await expect(prisma.auditSeal.deleteMany()).rejects.toThrow(/cannot be changed/);
  });

  it('adds nothing to the past', async () => {
    const { id } = await write('test.done', { createdAt: new Date('2020-01-01'), sealId: 1 });
    const row = await prisma.auditLog.findUniqueOrThrow({ where: { id } });
    expect(Date.now() - row.createdAt.getTime()).toBeLessThan(60_000);
    expect(row.sealId).toBeNull();
  });

  it('refuses a person or a company that is not there', async () => {
    await expect(write('test.done', { userId: randomUUID() })).rejects.toThrow(/does not exist/);
    await expect(write('test.done', { orgId: randomUUID() })).rejects.toThrow(/does not exist/);
  });

  it('keeps who it was when the user is deleted', async () => {
    const { org } = await makeOrg();
    const user = await prisma.user.create({ data: { orgId: org.id, email: `${randomUUID()}@example.test`, passwordHash: 'x', firstName: 'Ana', lastName: 'Broker' } });
    const { id } = await write('test.done', { orgId: org.id, userId: user.id });
    await seal();
    await prisma.user.delete({ where: { id: user.id } });
    expect(await prisma.auditLog.findUniqueOrThrow({ where: { id }, include: { user: true } })).toMatchObject({ userId: user.id, actorName: 'Ana Broker', user: null });
    expect(await checkHistory()).toEqual([]);
  });
});

describe('the seals', () => {
  it('cover what has settled, each row once, and fit', async () => {
    await write(); await write();
    expect(await sealHistory()).toBe(0);
    expect(await seal()).toBe(2);
    await write();
    expect(await seal()).toBe(1);
    expect(await sealHistory()).toBe(0);
    expect(await prisma.auditSeal.count()).toBe(2);
    expect(await checkHistory()).toEqual([]);
  });

  it('two at the same moment make one chain', async () => {
    await write();
    await age();
    expect((await Promise.all([sealHistory(), sealHistory()])).sort()).toEqual([0, 1]);
    expect(await checkHistory()).toEqual([]);
  });

  it.each([
    ['a changed row', `UPDATE audit_logs SET new_value = '{"n":2}'`, /A row under seal 1 was changed/],
    ['a changed name', `UPDATE audit_logs SET actor_name = 'Somebody else'`, /A row under seal 1 was changed/],
    ['a changed time', `UPDATE audit_logs SET created_at = created_at - interval '1 second'`, /A row under seal 1 was changed/],
    ['a removed row', 'DELETE FROM audit_logs WHERE seq = (SELECT min(seq) FROM audit_logs)', /covers 2 rows, and there are 1 now/],
    ['a row added later', `INSERT INTO audit_logs (id, action, seal_id) VALUES (gen_random_uuid(), 'x', 1)`, /covers 2 rows, and there are 3 now/],
    ['a removed last seal', 'DELETE FROM audit_seals WHERE id = 2', /1 rows have a seal that is not there/],
    ['a removed seal in between', 'DELETE FROM audit_seals WHERE id = 1', /Seal 1 is missing/],
    ['a replaced seal', `UPDATE audit_seals SET hash = repeat('a', 64) WHERE id = 1`, /Seal 2 does not follow seal 1/],
  ])('find %s', async (_what, sql, says) => {
    await write(); await write();
    await seal();
    await write('second');
    await seal();
    await around(sql + (/^UPDATE audit_logs/.test(sql) ? ' WHERE seal_id = 1' : ''));
    expect((await checkHistory()).join(' ')).toMatch(says);
  });

  it('find a row that was put into the past', async () => {
    await write();
    await seal();
    await around(`INSERT INTO audit_logs (id, action, created_at) VALUES (gen_random_uuid(), 'x', now() - interval '3 days')`);
    await sealHistory();
    expect((await checkHistory()).join(' ')).toMatch(/Seal 2 has a row that is older than seal 1/);
  });

  it('a seal made during the check is no alarm', async () => {
    await write();
    await seal();
    for (let i = 0; i < 5; i += 1) {
      await write();
      await age();
      const [wrong] = await Promise.all([checkHistory(), sealHistory()]);
      expect(wrong).toEqual([]);
    }
  });

  it('tell our staff, and count as failed when they cannot be told', async () => {
    await write();
    await seal();
    await checkHistoryAndTell();
    expect(tellStaff).not.toHaveBeenCalled();
    await around("UPDATE audit_logs SET action = 'x'");
    await checkHistoryAndTell();
    expect(tellStaff).toHaveBeenCalledTimes(1);
    tellStaff.mockResolvedValue(false);
    await expect(checkHistoryAndTell()).rejects.toThrow(/could not be told/);
  });
});
