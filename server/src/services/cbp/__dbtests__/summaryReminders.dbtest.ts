/** One reminder per step of an entry summary that is due after its release (docs/specs/release-first.md). */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '../../../config/database.js';
import { makeEntry, makeOrg } from '../../../__dbtests__/fixtures.js';
import { remindOfSummaries } from '../summaryReminders.js';

beforeEach(async () => { await prisma.cargoRelease.deleteMany({}); });
afterAll(() => prisma.$disconnect());

/** 7 in the morning in New York, in January 2027. */
const morning = (day: string) => new Date(`2027-01-${day}T12:05:00Z`);

async function released(over: Record<string, unknown> = {}, entry: Record<string, unknown> = {}, at?: Awaited<ReturnType<typeof makeOrg>>) {
  const { org, user, filerCode } = at ?? (await makeOrg());
  await prisma.user.updateMany({ where: { orgId: org.id }, data: { role: 'operator' } });
  const doc = await makeEntry(org.id, user.id, filerCode, entry);
  const release = await prisma.cargoRelease.create({
    data: {
      orgId: org.id, abiDocumentId: doc.id, entryNumber: doc.entryNumber!.replace(/-/g, ''), status: 'ACCEPTED', cbpState: 'ON_FILE', acceptedAt: new Date('2027-01-08T00:00:00Z'),
      releaseDate: '20270108', summaryDue: '20270125', ...over, // MLK Day is the 18th
    },
  });
  return { orgId: org.id, docId: doc.id, number: doc.entryNumber!, releaseId: release.id };
}
const told = (orgId: string) => prisma.notification.findMany({ where: { orgId, type: 'summary_due' }, orderBy: { createdAt: 'asc' } });
const change = (id: string, data: object) => prisma.cargoRelease.update({ where: { id }, data });

describe('summary reminders', () => {
  it('come at 5, 2 and 0 working days left, then on each working day while late', async () => {
    const { orgId, docId, number } = await released();
    const heard: string[] = [];
    for (let day = 8; day <= 31; day++) {
      // Also when the job runs twice.
      const sent = await remindOfSummaries(morning(String(day).padStart(2, '0'))) + await remindOfSummaries(morning(String(day).padStart(2, '0')));
      if (sent) heard.push(`${day}: ${(await told(orgId)).at(-1)!.title}`);
      expect(sent).toBeLessThanOrEqual(1);
    }
    expect(heard).toEqual([
      '15: An entry summary is due in 5 working days', '21: An entry summary is due in 2 working days', '25: An entry summary is due today',
      '26: An entry summary is late', '27: An entry summary is late', '28: An entry summary is late', '29: An entry summary is late',
    ]);
    const notices = await told(orgId);
    expect(notices.map((n) => n.severity)).toEqual(['warning', 'warning', ...Array(5).fill('critical')]);
    expect(notices[1]).toMatchObject({ abiDocumentId: docId, linkUrl: `/abi-documents/${docId}`, message: `${number}: due by Jan 25, 2027, 2 working days left.` });
    expect(notices[4].message).toBe(`${number}: was due by Jan 25, 2027, 2 working days late.`);
    expect(await prisma.notificationDelivery.count({ where: { notification: { orgId } } })).toBe(7);
  });

  it('wait for the next working day when it became late over a weekend', async () => {
    await released({ releaseDate: '20270107', summaryDue: '20270122' }); // a Friday
    expect(await remindOfSummaries(morning('22'))).toBe(1);
    for (const day of ['23', '24']) expect(await remindOfSummaries(morning(day))).toBe(0);
    for (const day of ['25', '26']) expect(await remindOfSummaries(morning(day))).toBe(1);
  });

  it('move with the release date, and end when CBP removes it', async () => {
    const { orgId, releaseId } = await released();
    await remindOfSummaries(morning('21'));
    await change(releaseId, { releaseDate: '20270112', summaryDue: '20270127' });
    expect(await remindOfSummaries(morning('22'))).toBe(1); // 3 left: the first reminder for the new day
    expect((await told(orgId)).at(-1)!.message).toContain('Jan 27, 2027, 3 working days left');
    await change(releaseId, { releaseDate: null, summaryDue: null });
    expect(await remindOfSummaries(morning('28'))).toBe(0);
    // The same day again is no news.
    await change(releaseId, { releaseDate: '20270112', summaryDue: '20270127' });
    expect(await remindOfSummaries(morning('22'))).toBe(0);
  });

  it('stop while the summary is with CBP, and go on when it is rejected', async () => {
    const { orgId, docId } = await released();
    const summary = (data: object) => prisma.abiDocument.update({ where: { id: docId }, data });
    await summary({ status: 'SENT', pendingAction: 'ADD' });
    expect(await remindOfSummaries(morning('21'))).toBe(0);
    await summary({ status: 'REJECTED', pendingAction: null });
    expect(await remindOfSummaries(morning('22'))).toBe(1);
    await summary({ status: 'ACCEPTED', cbpState: 'ON_FILE' });
    expect(await remindOfSummaries(morning('27'))).toBe(0);
    expect(await told(orgId)).toHaveLength(1);
  });

  it.each([
    ['given up', { givenUpAt: new Date(), status: 'REJECTED', cbpState: 'NOT_ON_FILE' }, {}],
    ['cancelled by CBP', { status: 'CANCELLED', cbpState: 'CANCELLED' }, { status: 'CANCELLED' }],
  ])('do not come for one that was %s', async (_what, over, entry) => {
    await released(over, entry);
    expect(await remindOfSummaries(morning('27'))).toBe(0);
  });

  it('come as one notice for several entries, the latest first', async () => {
    const at = await makeOrg();
    const soon = await released({}, {}, at);
    const late = await released({ releaseDate: '20270104', summaryDue: '20270119' }, {}, at);
    expect(await remindOfSummaries(morning('21'))).toBe(1);
    const [notice] = await told(soon.orgId);
    expect(notice).toMatchObject({ title: '2 entry summaries are late or due soon', severity: 'critical', linkUrl: '/abi-documents', abiDocumentId: null });
    expect(notice.message).toBe(`${late.number}: was due by Jan 19, 2027, 2 working days late. ${soon.number}: due by Jan 25, 2027, 2 working days left.`);
  });

  it('wait while nobody can be told, and one organization that fails does not stop the others', async () => {
    const quiet = await released();
    await prisma.user.updateMany({ where: { orgId: quiet.orgId }, data: { isActive: false } });
    expect(await remindOfSummaries(morning('21'))).toBe(0);
    expect(await prisma.cargoRelease.findUnique({ where: { id: quiet.releaseId } })).toMatchObject({ remindedLeft: null });
    await prisma.user.updateMany({ where: { orgId: quiet.orgId }, data: { isActive: true } });
    await released();
    vi.spyOn(prisma, '$transaction').mockRejectedValueOnce(new Error('gone'));
    expect(await remindOfSummaries(morning('21'))).toBe(1);
    vi.restoreAllMocks();
    expect(await remindOfSummaries(morning('21'))).toBe(1);
  });
});
