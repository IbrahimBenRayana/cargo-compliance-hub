/**
 * Usage limits for document extraction (spec "File types and limits").
 *
 * The unit is one extraction: one set of documents read. Counts come from the
 * document_extractions table, so they survive a restart, plus what is running
 * right now, so two clicks at once cannot both slip under a limit. Extractions
 * that never reached the model (refused files, too many pages) are free.
 */
import { prisma } from '../../config/database.js';
import { env } from '../../config/env.js';

export interface DocLimits {
  userDaily: number;
  orgMonthly: number;
  /** Platform-wide per month: keeps this feature's AI spend inside the budget. */
  globalMonthly: number;
}

/** The one place plans will set limits. */
export function limitsFor(_orgId: string): DocLimits {
  return { userDaily: env.DOC_LIMIT_USER_DAILY, orgMonthly: env.DOC_LIMIT_ORG_MONTHLY, globalMonthly: env.DOC_LIMIT_GLOBAL_MONTHLY };
}

export type LimitScope = 'in_flight' | 'user_daily' | 'org_monthly' | 'global_monthly';

export interface Usage {
  user: { used: number; limit: number; period: 'day'; resetsAt: string };
  organization: { used: number; limit: number; period: 'month'; resetsAt: string };
}

export class DocLimitError extends Error {
  constructor(message: string, public readonly scope: LimitScope, public readonly resetsAt: Date) {
    super(message);
    this.name = 'DocLimitError';
  }
}

interface Who { userId: string; orgId: string }

const dayStart = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
const nextDay = (now: Date) => new Date(dayStart(now).getTime() + 86_400_000);
const monthStart = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
const nextMonth = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));

// Counted: anything that reached the model, or is on its way to it.
const CHARGED = { OR: [{ inputTokens: { gt: 0 } }, { status: { in: ['queued', 'reading'] } }] };
const count = (where: object) => prisma.documentExtraction.count({ where: { ...CHARGED, ...where } });

/** Users with an extraction running in this server process. */
const running = new Set<string>();

export async function usageFor(who: Who, now = new Date()): Promise<Usage> {
  const limits = limitsFor(who.orgId);
  const [user, org] = await Promise.all([
    count({ orgId: who.orgId, userId: who.userId, createdAt: { gte: dayStart(now) } }),
    count({ orgId: who.orgId, createdAt: { gte: monthStart(now) } }),
  ]);
  return {
    user: { used: user, limit: limits.userDaily, period: 'day', resetsAt: nextDay(now).toISOString() },
    organization: { used: org, limit: limits.orgMonthly, period: 'month', resetsAt: nextMonth(now).toISOString() },
  };
}

/**
 * Claims a slot for one extraction, or throws DocLimitError saying which limit
 * was reached. Call the returned function when the extraction ends.
 */
export async function reserve(who: Who, now = new Date()): Promise<() => void> {
  if (running.has(who.userId)) {
    throw new DocLimitError('Your previous set of documents is still being read. Wait for it to finish.', 'in_flight', now);
  }
  // Claim first, so a parallel request sees this one while the counts run.
  running.add(who.userId);
  const release = () => { running.delete(who.userId); };
  try {
    const limits = limitsFor(who.orgId);
    const [userDay, orgMonth, globalMonth] = await Promise.all([
      count({ orgId: who.orgId, userId: who.userId, createdAt: { gte: dayStart(now) } }),
      count({ orgId: who.orgId, createdAt: { gte: monthStart(now) } }),
      count({ createdAt: { gte: monthStart(now) } }),
    ]);
    if (userDay >= limits.userDaily) {
      throw new DocLimitError(`You have read ${limits.userDaily} sets of documents today, which is the daily limit. It resets at midnight UTC.`, 'user_daily', nextDay(now));
    }
    if (orgMonth >= limits.orgMonthly) {
      throw new DocLimitError(`Your organization has read ${limits.orgMonthly} sets of documents this month, which is the monthly limit. It resets on the 1st.`, 'org_monthly', nextMonth(now));
    }
    if (globalMonth >= limits.globalMonthly) {
      // The platform's own budget: nothing the user can act on beyond trying later.
      throw new DocLimitError('Document reading is busy at the moment. Try again later.', 'global_monthly', nextMonth(now));
    }
    return release;
  } catch (err) {
    release();
    throw err;
  }
}
