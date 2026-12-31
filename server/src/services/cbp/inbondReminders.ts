/**
 * Reminds a filer of in-bond deadlines (docs/specs/native-inbond.md, P2-1): at
 * 7, 3, 1 and 0 days left, then on every working day while late. Each
 * organization gets one notice a day at most. Nothing while something waits
 * for CBP. Another deadline, or another day for it, starts again.
 */
import type { Prisma } from '@prisma/client';
import { prisma } from '../../config/database.js';
import logger from '../../config/logger.js';
import { notifyIn } from '../notifications.js';
import { DEADLINE_FIELDS, daysLeft, storedInbondDeadline, type InbondDeadline, type InbondDeadlineKind } from './inbondDeadline.js';
import { shownDay, worksToday } from './summaryDue.js';

/** Days left, nearest first. */
const STEPS = [0, 1, 3, 7];
/** A report has two working days in all. */
const REPORT_STEPS = [0, 1];
/** After this many days late, nobody is told again. */
const LATE_FOR = 30;
/** Named in one notice; the list of in-bonds shows them all. */
const LISTED = 20;

const WHAT: Record<InbondDeadlineKind, { one: string; short: string }> = {
  REPORT: { one: 'An in-bond report to CBP', short: 'report to CBP' },
  TRANSIT: { one: 'An in-bond arrival', short: 'arrival' },
  EXPORT: { one: 'An in-bond export', short: 'export' },
  ENTRY: { one: 'An entry after an in-bond', short: 'entry of the goods' },
};

const FIELDS = { id: true, inbondNumber: true, remindedFor: true, remindedLeft: true, updatedAt: true, ...DEADLINE_FIELDS } as const;
type Row = Prisma.InbondFilingGetPayload<{ select: typeof FIELDS }>;
interface Due { filing: Row; deadline: InbondDeadline; left: number; step: number }

const keyOf = ({ kind, due }: InbondDeadline) => `${kind}:${due}`;
const days = (n: number, kind: InbondDeadlineKind) => `${n} ${kind === 'REPORT' ? 'working ' : ''}day${n === 1 ? '' : 's'}`;

const inWords = ({ filing, deadline: { kind, due }, left }: Due) => {
  const what = `${filing.inbondNumber ?? 'An in-bond'}: ${WHAT[kind].short}`;
  if (left < 0) return `${what} was due by ${shownDay(due)}, ${days(-left, kind)} late`;
  return left === 0 ? `${what} due today, ${shownDay(due)}` : `${what} due by ${shownDay(due)}, ${days(left, kind)} left`;
};

function dueNow(rows: Row[], now: Date): Due[] {
  return rows.flatMap((filing) => {
    const deadline = storedInbondDeadline(filing, now);
    if (!deadline) return [];
    const left = daysLeft(deadline, now);
    // What is late on a weekend is told on Monday. Whether an entry was made, we do not know.
    if (left < 0 && (deadline.kind === 'ENTRY' || left < -LATE_FOR || !worksToday(now))) return [];
    const step = left < 0 ? left : (deadline.kind === 'REPORT' ? REPORT_STEPS : STEPS).find((s) => left <= s);
    if (step === undefined) return [];
    const told = filing.remindedFor === keyOf(deadline) && filing.remindedLeft !== null && filing.remindedLeft <= step;
    return told ? [] : [{ filing, deadline, left, step }];
  }).sort((a, b) => a.left - b.left);
}

export async function remindOfInbonds(now = new Date()): Promise<number> {
  const orgs = await prisma.inbondFiling.groupBy({ by: ['orgId'], where: { cbpState: 'ON_FILE', status: { in: ['AUTHORIZED', 'ARRIVED'] } } });
  let sent = 0;
  for (const { orgId } of orgs) {
    try {
      if (await remindOrg(orgId, now)) sent += 1;
    } catch (err) {
      // The next run tries again.
      logger.error({ err, orgId }, '[CBP] In-bond reminder failed');
    }
  }
  return sent;
}

async function remindOrg(orgId: string, now: Date): Promise<boolean> {
  const publish = await prisma.$transaction(async (db) => {
    const due = dueNow(await db.inbondFiling.findMany({
      where: { orgId, cbpState: 'ON_FILE', status: { in: ['AUTHORIZED', 'ARRIVED'] }, pendingAction: null }, select: FIELDS,
    }), now);
    if (due.length === 0) return null;
    // Nobody to tell today: it waits.
    if (await db.user.count({ where: { orgId, isActive: true, role: { in: ['operator', 'admin', 'owner'] } } }) === 0) return null;
    const [{ left, deadline: { kind }, filing }] = due;
    const one = due.length === 1;
    const more = due.length - LISTED;
    // A reminder is no change of the in-bond: the list is sorted by the last one.
    for (const { filing: f, deadline, step } of due) await db.inbondFiling.update({ where: { id: f.id }, data: { remindedFor: keyOf(deadline), remindedLeft: step, updatedAt: f.updatedAt } });
    return notifyIn(db, {
      kind: 'inbond_due', severity: left <= 0 ? 'critical' : 'warning',
      audience: { orgId, roles: ['OPERATOR', 'ADMIN', 'OWNER'] },
      title: one
        ? `${WHAT[kind].one} is ${left < 0 ? 'late' : left === 0 ? 'due today' : `due in ${days(left, kind)}`}`
        : `${due.length} in-bond deadlines are ${left < 0 ? 'late or due soon' : 'due soon'}`,
      message: `${due.slice(0, LISTED).map(inWords).join('. ')}.${more > 0 ? ` And ${more} more.` : ''}`,
      linkUrl: one ? `/inbond/${filing.id}` : '/inbond',
    });
  });
  publish?.();
  return !!publish;
}
