/** One reminder per step of an in-bond deadline (docs/specs/native-inbond.md, P2-1). */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '../../../config/database.js';
import { makeInbond, makeOrg } from '../../../__dbtests__/fixtures.js';
import { remindOfInbonds } from '../inbondReminders.js';

beforeEach(async () => { await prisma.inbondFiling.deleteMany({}); });
afterAll(() => prisma.$disconnect());

/** 7 in the morning in New York, in January or February 2027. */
const morning = (day: number, month = 1) => new Date(Date.UTC(2027, month - 1, day, 12, 10));
const noon = (day: number) => new Date(Date.UTC(2027, 0, day, 17));

async function authorized(over: Record<string, unknown> = {}, at?: Awaited<ReturnType<typeof makeOrg>>, first = noon(4)) {
  const { org, user } = at ?? (await makeOrg());
  await prisma.user.updateMany({ where: { orgId: org.id }, data: { role: 'operator' } });
  const filing = await makeInbond(org.id, user.id, { status: 'AUTHORIZED', cbpState: 'ON_FILE', acceptedAt: first, ...over });
  await prisma.inbondStatusHistory.create({ data: { filingId: filing.id, status: 'AUTHORIZED', message: 'In-bond accepted by CBP', createdAt: first } });
  return { orgId: org.id, id: filing.id };
}
const event = (filingId: string, action: string, status: string, occurredAt: Date) => prisma.inbondEvent.create({ data: { filingId, action, status, occurredAt, payload: {} } });
const told = (orgId: string) => prisma.notification.findMany({ where: { orgId, type: 'inbond_due' }, orderBy: { createdAt: 'asc' } });
const change = (id: string, data: object) => prisma.inbondFiling.update({ where: { id }, data });

describe('in-bond reminders', () => {
  it('come at 7, 3, 1 and 0 days left, then on each working day while late', async () => {
    const { orgId, id } = await authorized(); // due Wednesday, Feb 3
    const heard: string[] = [];
    for (let day = 25; day <= 40; day++) {
      // Also when the job runs twice.
      const sent = await remindOfInbonds(morning(day)) + await remindOfInbonds(morning(day));
      if (sent) heard.push(`${day}: ${(await told(orgId)).at(-1)!.title}`);
      expect(sent).toBeLessThanOrEqual(1);
    }
    expect(heard).toEqual([
      '27: An in-bond arrival is due in 7 days', '31: An in-bond arrival is due in 3 days', '33: An in-bond arrival is due in 1 day', '34: An in-bond arrival is due today',
      '35: An in-bond arrival is late', '36: An in-bond arrival is late', '39: An in-bond arrival is late', '40: An in-bond arrival is late',
    ]);
    const notices = await told(orgId);
    expect(notices[0]).toMatchObject({ severity: 'warning', linkUrl: `/inbond/${id}`, message: '123456782: arrival due by Feb 3, 2027, 7 days left.' });
    expect(notices[4]).toMatchObject({ severity: 'critical', message: '123456782: arrival was due by Feb 3, 2027, 1 day late.' });
    expect(await prisma.notificationDelivery.count({ where: { notification: { orgId } } })).toBe(8);
  });

  it('stop 30 days after the deadline', async () => {
    await authorized();
    expect(await remindOfInbonds(morning(5, 3))).toBe(1); // Friday, 30 days late
    expect(await remindOfInbonds(morning(8, 3))).toBe(0);
  });

  it('count from the first authorization, not from a corrected resend', async () => {
    const { orgId } = await authorized({ acceptedAt: noon(20) });
    expect(await remindOfInbonds(morning(27))).toBe(1);
    expect((await told(orgId))[0].message).toContain('Feb 3, 2027');
  });

  it('name an event that has not reached CBP, and move on once it has', async () => {
    const { orgId, id } = await authorized({ entryType: '62' });
    const arrival = await event(id, '1', 'RECORDED', noon(12)); // due Thursday the 14th
    expect(await remindOfInbonds(morning(12))).toBe(0);
    expect(await remindOfInbonds(morning(13))).toBe(1);
    expect((await told(orgId))[0]).toMatchObject({ title: 'An in-bond report to CBP is due in 1 working day', message: '123456782: report to CBP due by Jan 14, 2027, 1 working day left.' });
    await prisma.inbondEvent.update({ where: { id: arrival.id }, data: { status: 'ACCEPTED' } });
    await change(id, { status: 'ARRIVED' });
    expect(await remindOfInbonds(morning(14))).toBe(0);
    expect(await remindOfInbonds(morning(20))).toBe(1); // exported by the 27th
    expect((await told(orgId))[1].title).toBe('An in-bond export is due in 7 days');
    await change(id, { status: 'EXPORTED' });
    expect(await remindOfInbonds(morning(27))).toBe(0);
  });

  it('do not call the entry after an arrival late: we do not know whether it was made', async () => {
    const { orgId, id } = await authorized({ status: 'ARRIVED' });
    await event(id, '1', 'ACCEPTED', noon(12));
    expect(await remindOfInbonds(morning(27))).toBe(1);
    expect((await told(orgId))[0]).toMatchObject({ title: 'An entry after an in-bond is due today' });
    expect(await remindOfInbonds(morning(28))).toBe(0);
  });

  it('wait while something is with CBP', async () => {
    const { id } = await authorized({ pendingAction: 'EVENT' });
    expect(await remindOfInbonds(morning(34))).toBe(0);
    await change(id, { pendingAction: null });
    expect(await remindOfInbonds(morning(34))).toBe(1);
  });

  it('come as one notice for several in-bonds, the most urgent first', async () => {
    const at = await makeOrg();
    await authorized({ inbondNumber: '222222222' }, at);
    await authorized({ inbondNumber: '111111111' }, at, noon(2));
    expect(await remindOfInbonds(morning(33))).toBe(1); // Feb 2
    expect(await told(at.org.id)).toMatchObject([{
      title: '2 in-bond deadlines are late or due soon', severity: 'critical', linkUrl: '/inbond',
      message: '111111111: arrival was due by Feb 1, 2027, 1 day late. 222222222: arrival due by Feb 3, 2027, 1 day left.',
    }]);
  });

  it('wait while nobody can be told, and one organization that fails does not stop the others', async () => {
    const quiet = await authorized();
    await prisma.user.updateMany({ where: { orgId: quiet.orgId }, data: { isActive: false } });
    expect(await remindOfInbonds(morning(34))).toBe(0);
    expect(await prisma.inbondFiling.findUnique({ where: { id: quiet.id } })).toMatchObject({ remindedLeft: null });
    await prisma.user.updateMany({ where: { orgId: quiet.orgId }, data: { isActive: true } });
    await authorized();
    vi.spyOn(prisma, '$transaction').mockRejectedValueOnce(new Error('gone'));
    expect(await remindOfInbonds(morning(34))).toBe(1);
    vi.restoreAllMocks();
    expect(await remindOfInbonds(morning(34))).toBe(1);
  });

  it('do not count as a change of the in-bond', async () => {
    const { id } = await authorized();
    const before = await prisma.inbondFiling.findUniqueOrThrow({ where: { id } });
    await remindOfInbonds(morning(34));
    expect(await prisma.inbondFiling.findUniqueOrThrow({ where: { id } })).toMatchObject({ version: before.version, updatedAt: before.updatedAt, remindedLeft: 0 });
  });
});
