/**
 * Reminds a filer of entry summaries that are due after a release sent before
 * them (docs/specs/release-first.md): at 5, 2 and 0 working days left, then on
 * every working day while late. Each organization gets one notice a day at
 * most. Nothing while the summary is on file or waiting for CBP; a rejected one
 * counts as not sent. A changed release date starts again, a removed one ends it.
 */
import { prisma } from '../../config/database.js';
import logger from '../../config/logger.js';
import { notifyIn } from '../notifications.js';
import { shownDay, workingDaysLeft, worksToday } from './summaryDue.js';

/** Working days left, nearest first. */
const STEPS = [0, 2, 5];
/** Named in one notice; the list of entries shows them all. */
const LISTED = 20;

interface Owed { id: string; abiDocumentId: string; summaryDue: string; remindedDue: string | null; remindedLeft: number | null; abiDocument: { entryNumber: string | null } }
interface Due { release: Owed; left: number; step: number }

const days = (n: number) => `${n} working day${n === 1 ? '' : 's'}`;
const inWords = ({ release, left }: Due) => {
  const on = shownDay(release.summaryDue);
  return `${release.abiDocument.entryNumber ?? 'An entry'}: ${left < 0 ? `was due by ${on}, ${days(-left)} late` : left === 0 ? `due today, ${on}` : `due by ${on}, ${days(left)} left`}`;
};

function dueNow(owed: Owed[], now: Date): Due[] {
  // What is late on a weekend is told on Monday, when somebody can act on it.
  if (!worksToday(now)) return [];
  return owed.flatMap((release) => {
    const left = workingDaysLeft(release.summaryDue, now);
    const step = left < 0 ? left : STEPS.find((s) => left <= s);
    if (step === undefined) return [];
    const told = release.remindedDue === release.summaryDue && release.remindedLeft !== null && release.remindedLeft <= step;
    return told ? [] : [{ release, left, step }];
  }).sort((a, b) => a.left - b.left);
}

export async function remindOfSummaries(now = new Date()): Promise<number> {
  const orgs = await prisma.cargoRelease.groupBy({ by: ['orgId'], where: { summaryDue: { not: null } } });
  let sent = 0;
  for (const { orgId } of orgs) {
    try {
      if (await remindOrg(orgId, now)) sent += 1;
    } catch (err) {
      // The next run tries again.
      logger.error({ err, orgId }, '[CBP] Summary reminder failed');
    }
  }
  return sent;
}

async function remindOrg(orgId: string, now: Date): Promise<boolean> {
  const publish = await prisma.$transaction(async (db) => {
    const owed = await db.cargoRelease.findMany({
      where: {
        orgId, status: 'ACCEPTED', givenUpAt: null, summaryDue: { not: null },
        abiDocument: { cbpState: 'NOT_ON_FILE', pendingAction: null, status: { in: ['DRAFT', 'REJECTED'] } },
      },
      select: { id: true, abiDocumentId: true, summaryDue: true, remindedDue: true, remindedLeft: true, abiDocument: { select: { entryNumber: true } } },
    });
    const due = dueNow(owed as Owed[], now);
    if (due.length === 0) return null;
    // Nobody to tell today: it waits.
    if (await db.user.count({ where: { orgId, isActive: true, role: { in: ['operator', 'admin', 'owner'] } } }) === 0) return null;
    const [{ left, release }] = due;
    const one = due.length === 1;
    const more = due.length - LISTED;
    const tell = await notifyIn(db, {
      kind: 'summary_due', severity: left <= 0 ? 'critical' : 'warning',
      audience: { orgId, roles: ['OPERATOR', 'ADMIN', 'OWNER'] },
      title: one
        ? (left < 0 ? 'An entry summary is late' : left === 0 ? 'An entry summary is due today' : `An entry summary is due in ${days(left)}`)
        : `${due.length} entry summaries are ${left < 0 ? 'late or due soon' : 'due soon'}`,
      message: `${due.slice(0, LISTED).map(inWords).join('. ')}.${more > 0 ? ` And ${more} more.` : ''}`,
      linkUrl: one ? `/abi-documents/${release.abiDocumentId}` : '/abi-documents',
      ...(one && { abiDocumentId: release.abiDocumentId }),
    });
    // After the notice, which locks its entry: a send or an answer also takes the entry before its release.
    for (const { release: r, step } of due) await db.cargoRelease.update({ where: { id: r.id }, data: { remindedDue: r.summaryDue, remindedLeft: step } });
    return tell;
  });
  publish?.();
  return !!publish;
}
