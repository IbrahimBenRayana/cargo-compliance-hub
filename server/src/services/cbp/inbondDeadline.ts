/**
 * The next deadline of an in-bond, or none (docs/specs/native-inbond.md, P2-1).
 *
 * CBP's clocks start when goods arrive, which we do not always learn. Where we
 * do not, this counts from CBP's authorization, which can only be too early.
 */
import type { Prisma } from '@prisma/client';
import { addWorkingDays, daysBetween, easternYmd, laterDay, workingDaysLeft } from './summaryDue.js';
import { canStartInbondEvent } from './inbondLifecycle.js';

export type InbondDeadlineKind = 'REPORT' | 'TRANSIT' | 'EXPORT' | 'ENTRY';
/** `due`: the last day on time, YYYYMMDD, Eastern. */
export interface InbondDeadline { kind: InbondDeadlineKind; due: string }

export interface DeadlineFacts {
  entryType: string;
  status: string;
  cbpState: string;
  /** When CBP first accepted this in-bond. Sending it again does not start the clock again. */
  firstAuthorizedAt: Date | null;
  /** QP20 import mode of transport, when the in-bond names one. */
  importMode: string | null;
  events: { action: string; status: string; occurredAt: Date }[];
}

/** 19 CFR 18.1(h) and (j), 18.7(a)(3), 18.20(g), 18.25(f). */
const REPORT_WORKING_DAYS = 2;
/** 19 CFR 18.1(i)(1). A barge has 60; we do not know what carries the goods. */
const TRANSIT_DAYS = 30;
/** Export: 19 CFR 18.7(a)(2), 18.20(f), 18.25(c). Entry: 18.1(k), 18.12. */
const AFTER_ARRIVAL_DAYS = 15;

/** From here on the next step matters more than a late report. The first reminder comes then too. */
const NEAR_DAYS = 7;

const ARRIVALS = new Set(['1', '2', '3']);
/** Not subject to the time limits: 19 CFR 18.1(i)(1). */
const PIPELINE = '70';

/** The oldest event that still has to reach CBP. One that can no longer be sent, or that a later one replaced, does not. */
function unreported(f: DeadlineFacts): Date | null {
  const idle = { status: f.status, cbpState: f.cbpState, pendingAction: null };
  const open = f.events.filter((e) => e.status !== 'ACCEPTED'
    && canStartInbondEvent(idle, e.action, f.entryType).ok
    && !f.events.some((o) => o.status === 'ACCEPTED' && o.action === e.action && o.occurredAt >= e.occurredAt));
  return open.length ? new Date(Math.min(...open.map((e) => e.occurredAt.getTime()))) : null;
}

function nextStep(f: DeadlineFacts): InbondDeadline | null {
  if (f.status === 'AUTHORIZED') {
    if (!f.firstAuthorizedAt) return null;
    const from = easternYmd(f.firstAuthorizedAt);
    if (f.entryType === '63') return { kind: 'EXPORT', due: laterDay(from, AFTER_ARRIVAL_DAYS) };
    return f.importMode === PIPELINE ? null : { kind: 'TRANSIT', due: laterDay(from, TRANSIT_DAYS) };
  }
  if (f.status !== 'ARRIVED') return null;
  const arrivals = f.events.filter((e) => e.status === 'ACCEPTED' && ARRIVALS.has(e.action)).map((e) => e.occurredAt.getTime());
  if (!arrivals.length) return null;
  return { kind: f.entryType === '62' ? 'EXPORT' : 'ENTRY', due: laterDay(easternYmd(new Date(Math.max(...arrivals))), AFTER_ARRIVAL_DAYS) };
}

export function inbondDeadline(f: DeadlineFacts, now: Date): InbondDeadline | null {
  if (f.cbpState !== 'ON_FILE') return null;
  const step = nextStep(f);
  const happened = unreported(f);
  if (!happened) return step;
  const report: InbondDeadline = { kind: 'REPORT', due: addWorkingDays(easternYmd(happened), REPORT_WORKING_DAYS) };
  if (!step) return report;
  // An event nobody sends must not hide what comes next: it may be a mistake, and cannot be removed.
  const overdue = daysLeft(report, now) < 0 && daysLeft(step, now) <= NEAR_DAYS;
  return step.due < report.due || overdue ? step : report;
}

/** What a stored in-bond must be read with for `storedInbondDeadline`. */
export const DEADLINE_FIELDS = {
  entryType: true, status: true, cbpState: true, acceptedAt: true, payload: true,
  events: { select: { action: true, status: true, occurredAt: true } },
  history: { where: { status: 'AUTHORIZED' }, orderBy: { createdAt: 'asc' }, take: 1, select: { createdAt: true } },
} as const satisfies Prisma.InbondFilingSelect;

type Stored = Prisma.InbondFilingGetPayload<{ select: typeof DEADLINE_FIELDS }>;

export function storedInbondDeadline(row: Stored, now: Date): InbondDeadline | null {
  const { conveyance } = (row.payload ?? {}) as { conveyance?: { importMotCode?: string } };
  return inbondDeadline({ ...row, firstAuthorizedAt: row.history[0]?.createdAt ?? row.acceptedAt, importMode: conveyance?.importMotCode ?? null }, now);
}

/** Days left on a deadline, negative once late: working days for a report, else calendar days. */
export function daysLeft({ kind, due }: InbondDeadline, now: Date): number {
  return kind === 'REPORT' ? workingDaysLeft(due, now) : daysBetween(easternYmd(now), due);
}

/** The deadline as the pages show it. */
export function shownDeadline(row: Stored, now: Date): (InbondDeadline & { left: number }) | null {
  const deadline = storedInbondDeadline(row, now);
  return deadline && { ...deadline, left: daysLeft(deadline, now) };
}
