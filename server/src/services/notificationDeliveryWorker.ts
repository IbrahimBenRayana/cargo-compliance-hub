/**
 * Notification Delivery Worker (Phase 6)
 *
 * Drains the `NotificationDelivery` queue. Currently handles `email` only;
 * the schema is general so 'push' or 'sms' can land later as additional
 * cases in the switch.
 *
 *   queued (next_attempt_at <= now)
 *     │
 *     ▼
 *   render → send → outcome
 *     │ success         → status=sent,    sent_at=now
 *     │ retryable error → status=queued,  next_attempt_at += 2^attempts min, attempts++
 *     │ exhausted       → status=failed
 *     └ provider bounce → status=bounced  (set by an external webhook, not here)
 *
 * Backoff schedule (in minutes after each attempt): 1, 2, 4, 8, 16. Capped
 * at MAX_ATTEMPTS = 5 — after that the row is parked in 'failed' and a
 * human (or a future bounce-recovery flow) decides what to do.
 *
 * The worker is in-process and re-entrant: `isRunning` prevents two
 * cron ticks from racing on the same rows. We also `LIMIT 50` per tick
 * so a backlog doesn't lock the DB into one giant transaction.
 */

import { prisma } from '../config/database.js';
import logger from '../config/logger.js';
import { renderDigestEmail, renderNotificationEmail, sendMail } from './email.js';
import { DIGEST_KINDS } from './emailDigest.js';

const BATCH_SIZE = 50;
const MAX_ATTEMPTS = 5;

const DELIVERY_INCLUDE = {
  notification: {
    select: { id: true, type: true, title: true, message: true, linkUrl: true, severity: true, metadata: true },
  },
} as const;

let isRunning = false;
let lastDrain: Date | null = null;
let drainStats = { attempted: 0, sent: 0, failed: 0, retried: 0 };

function backoffMinutes(attempts: number): number {
  // attempt 0 just-failed → wait 1 min before retry
  // attempt 1 → 2, 2 → 4, 3 → 8, 4 → 16
  return Math.min(2 ** attempts, 16);
}

function isRetryableError(message: string): boolean {
  // Conservative: retry network/transient SMTP errors. 5xx auth and
  // 5.x.x permanent failures should NOT retry — they'll only burn budget.
  // For now we treat *every* error as retryable up to MAX_ATTEMPTS, which
  // matches "budget is more important than perfect classification" since
  // MAX_ATTEMPTS = 5. A future patch can add explicit non-retry codes.
  return !!message;
}

export async function drainEmailDeliveries(): Promise<void> {
  if (isRunning) {
    logger.debug('[Delivery] Skip — previous drain still running');
    return;
  }
  isRunning = true;
  const start = Date.now();
  let attempted = 0, sent = 0, failed = 0, retried = 0;

  try {
    const now = new Date();
    // audit Phase 7.1: on a multi-replica deploy two drainers can
    // findMany() the same rows and both send the email. The deploy is
    // single-VPS today and the in-process isRunning guard above covers
    // same-process re-entry, so this isn't an active issue — but the
    // proper fix is a (locked_until, locked_by) claim column +
    // SELECT ... FOR UPDATE SKIP LOCKED. Tracked to land alongside the
    // multi-replica work (likely in a Phase 7b schema PR).
    const due = await prisma.notificationDelivery.findMany({
      where: {
        status:        'queued',
        channel:       'email',
        nextAttemptAt: { lte: now },
        attempts:      { lt: MAX_ATTEMPTS },
      },
      orderBy: { nextAttemptAt: 'asc' },
      take:    BATCH_SIZE,
      include: DELIVERY_INCLUDE,
    });

    if (due.length === 0) {
      lastDrain = new Date();
      return;
    }

    // When a combined email is due, take along what is still waiting for the
    // same person, so cancellations made seconds apart don't split in two.
    // Rows already retrying keep their own backoff.
    const combinable = planEmailSends(due).map((g) => g[0]).filter((r) => r.notification && DIGEST_KINDS.has(r.notification.type));
    const waiting = combinable.length === 0 ? [] : await prisma.notificationDelivery.findMany({
      where: {
        status: 'queued', channel: 'email', nextAttemptAt: { gt: now }, attempts: 0,
        OR: combinable.map((r) => ({ recipient: r.recipient, notification: { type: r.notification!.type } })),
      },
      orderBy: { nextAttemptAt: 'asc' },
      take:    BATCH_SIZE,
      include: DELIVERY_INCLUDE,
    });

    logger.info({ count: due.length + waiting.length }, '[Delivery] Draining email queue');

    for (const group of planEmailSends([...due, ...waiting])) {
      attempted += group.length;
      const live = group.filter((r) => r.notification);
      // Defensive: notification missing (cascade-delete race?). Mark failed
      // so we stop trying.
      for (const row of group.filter((r) => !r.notification)) {
        await prisma.notificationDelivery.update({
          where: { id: row.id },
          data:  { status: 'failed', lastError: 'Notification record missing' },
        });
        failed++;
      }
      if (live.length === 0) continue;

      const renderable = live.map(({ notification: n }) => ({
        type:     n!.type,
        title:    n!.title,
        message:  n!.message,
        linkUrl:  n!.linkUrl,
        severity: n!.severity as 'info' | 'warning' | 'critical',
        metadata: (n!.metadata as Record<string, unknown> | null) ?? null,
      }));

      let error: string | null = null;
      let retryable = true;
      try {
        const rendered = renderable.length > 1
          ? renderDigestEmail(renderable)
          : renderNotificationEmail(renderable[0]);
        const ok = await sendMail({
          to:      live[0].recipient,
          subject: rendered.subject,
          html:    rendered.html,
        });
        // sendMail returned false: unknown error, treated as retryable.
        if (!ok) error = 'sendMail returned false';
      } catch (err: any) {
        error = err?.message ?? String(err);
        retryable = isRetryableError(error!);
      }

      // Every row in the group shares the one send's outcome.
      for (const row of live) {
        if (error === null) {
          await prisma.notificationDelivery.update({
            where: { id: row.id },
            data:  { status: 'sent', sentAt: new Date(), attempts: row.attempts + 1 },
          });
          sent++;
        } else if (retryable) {
          await markRetryOrFailed(row.id, row.attempts, error);
          if (row.attempts + 1 >= MAX_ATTEMPTS) failed++; else retried++;
        } else {
          await prisma.notificationDelivery.update({
            where: { id: row.id },
            data:  { status: 'failed', attempts: row.attempts + 1, lastError: error.slice(0, 500) },
          });
          failed++;
        }
      }
    }

    drainStats = { attempted, sent, failed, retried };
    const elapsed = Date.now() - start;
    logger.info({ elapsed, ...drainStats }, '[Delivery] Drain complete');
  } catch (err: any) {
    logger.error({ err: err.message }, '[Delivery] Fatal error');
  } finally {
    isRunning = false;
    lastDrain = new Date();
  }
}

/**
 * Split due rows into emails: the kinds we combine (DIGEST_KINDS) go out
 * together per kind and recipient, everything else stays one email per row. Order is kept.
 */
export function planEmailSends<T extends { recipient: string; notification: { type: string } | null }>(rows: T[]): T[][] {
  const groups: T[][] = [];
  const digestFor = new Map<string, T[]>();
  for (const row of rows) {
    const kind = row.notification?.type;
    if (kind && DIGEST_KINDS.has(kind)) {
      const key = `${kind}\u0000${row.recipient.toLowerCase()}`;
      const existing = digestFor.get(key);
      if (existing) { existing.push(row); continue; }
      const group = [row];
      digestFor.set(key, group);
      groups.push(group);
    } else {
      groups.push([row]);
    }
  }
  return groups;
}

async function markRetryOrFailed(rowId: string, attempts: number, error: string): Promise<void> {
  const next = attempts + 1;
  if (next >= MAX_ATTEMPTS) {
    await prisma.notificationDelivery.update({
      where: { id: rowId },
      data:  {
        status:    'failed',
        attempts:  next,
        lastError: error.slice(0, 500),
      },
    });
    return;
  }
  const nextAttemptAt = new Date(Date.now() + backoffMinutes(next) * 60_000);
  await prisma.notificationDelivery.update({
    where: { id: rowId },
    data:  {
      attempts:      next,
      lastError:     error.slice(0, 500),
      nextAttemptAt,
    },
  });
}

// ── Public stats accessor for /api/health-style endpoints ────────────
export function getDeliveryStats() {
  return {
    lastDrain,
    isRunning,
    ...drainStats,
  };
}
