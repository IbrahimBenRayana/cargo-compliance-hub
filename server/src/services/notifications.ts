/**
 * Notification Service
 *
 * Architecture (after Phase 2 of the rethink):
 *
 *   ┌─────────────────────────────────────────────────────────────┐
 *   │ notifyFilingSubmitted / notifyFilingAccepted / ...          │  ← public API
 *   │   (thin shims — keep their old signatures so callers stay)  │
 *   └────────────┬────────────────────────────────────────────────┘
 *                │
 *                ▼
 *   ┌─────────────────────────────────────────────────────────────┐
 *   │   notify(event)                                              │  ← single dispatcher
 *   │     • resolves audience (roles → user list)                  │
 *   │     • applies kind→severity defaults                          │
 *   │     • idempotent on dedupeKey                                 │
 *   │     • bulk createMany in one round-trip                       │
 *   └────────────┬────────────────────────────────────────────────┘
 *                │
 *                ▼
 *   ┌─────────────────────────────────────────────────────────────┐
 *   │   prisma.notification                                        │
 *   └─────────────────────────────────────────────────────────────┘
 *
 * Email delivery still happens inside each helper (fire-and-forget) for
 * now. Phase 6 will fold delivery into a queued NotificationDelivery
 * model with retries; this PR is strictly about the in-app fan-out.
 */

import { Prisma, type NotificationSeverity } from '@prisma/client';
import { prisma } from '../config/database.js';
import logger from '../config/logger.js';
import { publishNotificationEvents } from './notificationStream.js';
import { emitWebhook } from './webhooks.js';
import { DIGEST_KINDS } from './emailDigest.js';
// Email delivery moved to the queue worker (Phase 6) — no direct
// send* imports here anymore.

// ─── Defaults per notification kind ───────────────────────────────────

const SEVERITY_BY_KIND: Record<string, NotificationSeverity> = {
  // Filing
  filing_submitted: 'info',
  filing_accepted:  'info',
  filing_rejected:  'critical',
  filing_amended:   'info',
  filing_cancelled: 'info',
  filing_on_hold:   'critical',
  filing_stale:     'warning',
  // In-bond
  inbond_accepted:  'info',
  inbond_rejected:  'critical',
  inbond_due:       'warning', // critical on the last day and once late
  // Deadlines
  deadline_warning: 'warning',  // overridden to critical when hoursRemaining <= 24
  deadline_overdue: 'critical',
  // ABI / CBP entry
  entry_submitted:  'info',
  entry_accepted:   'info',
  entry_rejected:   'critical',
  entry_cbp_notice: 'critical', // CBP status notices: cancellation, holds, documents
  summary_due:      'warning', // critical on the last day and once late
  // FDA or another agency needs the filer (docs/specs/fda-pga.md)
  pga_status:       'critical',
  // Manifest queries
  manifest_query_complete: 'info',
  manifest_query_failed:   'warning',
  // Approvals (docs/specs/filing-approval.md)
  approval_needed:    'warning',
  approval_given:     'info',
  approval_returned:  'warning',
  approval_emergency: 'critical',
  // Clients
  poa_expiring: 'warning',
  // Billing
  billing_subscription_changed:  'info',
  billing_subscription_canceled: 'warning',
  billing_payment_failed:        'critical',
  // Team
  team_member_joined: 'info',
  // CBP never answered a transmission (ISF deadline at risk)
  cbp_no_answer: 'critical',
  // System
  api_error: 'critical',
};

function severityFor(kind: string, fallback: NotificationSeverity = 'info'): NotificationSeverity {
  return SEVERITY_BY_KIND[kind] ?? fallback;
}

// ─── Roles & audience resolution ──────────────────────────────────────
// User.role values in the DB: 'owner' | 'admin' | 'operator' | 'viewer'.
// We treat the union as our role primitive and expose three audience
// tags as the public dispatcher surface.

export type Role = 'owner' | 'admin' | 'operator' | 'viewer';
export type AudienceRole = 'OPERATOR' | 'ADMIN' | 'OWNER';

// Each audience tag expands to the set of DB roles that should receive
// the notification. Operator-class events fan out to operators+up so
// owners and admins also see them; viewers never get action notifications.
const AUDIENCE_ROLES: Record<AudienceRole, Role[]> = {
  OPERATOR: ['operator', 'admin', 'owner'],
  ADMIN:    ['admin', 'owner'],
  OWNER:    ['owner'],
};

export interface AudienceSpec {
  orgId: string;
  /** Send to anyone in the org with one of these audience tags. */
  roles?: AudienceRole[];
  /** Send to specific user ids (typically the actor). */
  userIds?: string[];
  /** Legacy fallback: every active user in the org. Avoid for new triggers — */
  /** prefer `roles: ['OPERATOR', 'ADMIN', 'OWNER']` which excludes viewers. */
  allInOrg?: boolean;
}

async function resolveAudience(spec: AudienceSpec, db: Prisma.TransactionClient): Promise<string[]> {
  const ids = new Set<string>();

  // Direct user IDs win — actor-only triggers always go through here.
  if (spec.userIds) {
    for (const uid of spec.userIds) ids.add(uid);
  }

  // Role-based fan-out.
  if (spec.roles && spec.roles.length > 0) {
    const roleSet = new Set<Role>();
    for (const tag of spec.roles) {
      for (const r of AUDIENCE_ROLES[tag]) roleSet.add(r);
    }
    const users = await db.user.findMany({
      where: { orgId: spec.orgId, isActive: true, role: { in: Array.from(roleSet) } },
      select: { id: true },
    });
    for (const u of users) ids.add(u.id);
  }

  // Legacy: everyone in the org. Only used by deprecated callers; new
  // triggers should specify roles explicitly.
  if (spec.allInOrg) {
    const users = await db.user.findMany({
      where: { orgId: spec.orgId, isActive: true },
      select: { id: true },
    });
    for (const u of users) ids.add(u.id);
  }

  return Array.from(ids);
}

// ─── notify() — single dispatcher ────────────────────────────────────

export interface NotifyEvent {
  kind: string;
  severity?: NotificationSeverity;
  audience: AudienceSpec;
  title: string;
  message?: string;
  linkUrl?: string;
  metadata?: Prisma.InputJsonValue;
  filingId?: string | null;
  abiDocumentId?: string | null;
  /** Dedupe is global-unique. Use {filingId}_{discriminator}h or similar. */
  dedupeKey?: string;
}

/** Best effort: a failure is logged, never thrown. */
export async function notify(event: NotifyEvent): Promise<void> {
  try {
    await dispatch(event, async (store) => store(prisma));
  } catch (err) {
    logger.error({ err, kind: event.kind }, '[Notifications] Dispatcher failed');
  }
}

/** For callers that try again: throws unless the notices and their emails are stored, both or neither. */
export async function notifyOrThrow(event: NotifyEvent): Promise<void> {
  await dispatch(event, (store) => prisma.$transaction(store, { maxWait: 10_000, timeout: 15_000 }));
}

/**
 * Store the notices and their emails in the caller's transaction, so they
 * exist exactly when what they are about does. Throws when they cannot be
 * stored: the caller's work is then undone too. Call what it returns after the
 * commit; it only tells open pages to refresh.
 */
export async function notifyIn(db: Prisma.TransactionClient, event: NotifyEvent): Promise<() => void> {
  let publish = () => {};
  await dispatch(event, (store) => store(db), { db, whenStored: (now) => { publish = now; } });
  return publish;
}

/** A notice and its webhook: at once, or stored in `db` with the webhook left to the returned function, for after the commit. */
async function tell(event: NotifyEvent, webhook: () => void, db?: Prisma.TransactionClient): Promise<() => void> {
  if (!db) {
    await notify(event);
    webhook();
    return () => {};
  }
  const publish = await notifyIn(db, event);
  return () => { publish(); webhook(); };
}

type Created = Array<{ id: string; userId: string }>;

async function dispatch(
  event: NotifyEvent,
  run: (store: (db: Prisma.TransactionClient) => Promise<Created>) => Promise<Created>,
  { db: reader = prisma, whenStored = (publish) => publish() }: { db?: Prisma.TransactionClient; whenStored?: (publish: () => void) => void } = {},
): Promise<void> {
  // Idempotency check: if we've already sent this dedupeKey, no-op.
  if (event.dedupeKey) {
    const existing = await reader.notification.findFirst({
      where: { dedupeKey: event.dedupeKey },
      select: { id: true },
    });
    if (existing) return;
  }

  const audienceUserIds = await resolveAudience(event.audience, reader);
  if (audienceUserIds.length === 0) return;

  const severity = event.severity ?? severityFor(event.kind);
  const metadata = event.metadata ?? Prisma.JsonNull;

  // Phase 6: always create Notification rows for the full audience.
  // The bell GET endpoint filters by the user's in-app preference
  // at read time, so opted-out users still have a row (which the
  // email delivery row can FK to) but never see it.
  //
  // createManyAndReturn gives us back the inserted ids so we can
  // chain delivery rows onto them in a single round-trip.
  // Race-safety: only row[0] carries the dedupeKey (rows 1..N use null since
  // Notification.dedupeKey is globally @unique and a single dispatch = one
  // semantic event). We deliberately omit `skipDuplicates` here: if two
  // callers race past the pre-check above with the same dedupeKey, Postgres
  // rejects the whole INSERT atomically with P2002 — we catch it and no-op.
  //
  // With skipDuplicates=true the losing caller would silently insert rows 1..N
  // (their null dedupeKey doesn't conflict), producing duplicate notifications
  // + duplicate email deliveries. That was the root cause of "same email
  // arriving 3 times in a row".
  let created: Created;
  try {
    created = await run(async (db) => {
      const rows = await db.notification.createManyAndReturn({
        data: audienceUserIds.map((userId, i) => ({
          userId,
          orgId:         event.audience.orgId,
          filingId:      event.filingId ?? null,
          abiDocumentId: event.abiDocumentId ?? null,
          type:          event.kind,
          severity,
          title:         event.title,
          message:       event.message ?? null,
          linkUrl:       event.linkUrl ?? null,
          metadata,
          dedupeKey:     i === 0 ? (event.dedupeKey ?? null) : null,
        })),
        select: { id: true, userId: true },
      });
      // Phase 6: enqueue email deliveries. Skip users with email opt-out.
      if (rows.length > 0) await enqueueEmailDeliveries(db, rows, event.kind);
      return rows;
    });
  } catch (err) {
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === 'P2002' &&
      reader === prisma // a failed statement ends the caller's transaction, so it has to know
    ) {
      logger.debug(
        { kind: event.kind, dedupeKey: event.dedupeKey },
        '[Notifications] Deduped (concurrent dispatch lost the race)',
      );
      return;
    }
    throw err;
  }

  if (created.length > 0) {
    // Phase 7: pg_notify so connected SSE clients refetch immediately.
    // Tiny payload — clients use it as a "refetch the bell" signal,
    // not as the full Notification body.
    whenStored(() => {
      publishNotificationEvents(
        created.map(c => ({ userId: c.userId, kind: event.kind, severity })),
      ).catch(() => { /* non-fatal — clients will still poll */ });
    });
  }
}

// ─── Email delivery enqueue (Phase 6) ────────────────────────────────
// One DB round-trip resolves email addresses + opt-outs. We then write
// one NotificationDelivery row per (notification, recipient) pair the
// worker should attempt.

async function enqueueEmailDeliveries(
  db: Prisma.TransactionClient,
  notifications: Array<{ id: string; userId: string }>,
  kind: string,
): Promise<void> {
  const userIds = notifications.map(n => n.userId);

  // Pull email addresses for the audience.
  const users = await db.user.findMany({
    where: { id: { in: userIds }, isActive: true },
    select: { id: true, email: true },
  });
  if (users.length === 0) return;

  // Pull opt-outs in one shot (default = opted in, so we only fetch the
  // explicit `false` rows).
  const optedOut = await db.notificationPreference.findMany({
    where: { kind, email: false, userId: { in: userIds } },
    select: { userId: true },
  });
  const optedOutSet = new Set(optedOut.map(p => p.userId));

  // Build (notificationId, recipientEmail) pairs, skipping opt-outs.
  const emailById = new Map(users.map(u => [u.id, u.email]));
  // Kinds the worker combines wait a minute, so a whole deadline run (or several
  // cancellations in a row) reaches each person as one email.
  const nextAttemptAt = DIGEST_KINDS.has(kind) ? new Date(Date.now() + 60_000) : undefined;
  const deliveries: Array<{ notificationId: string; channel: string; recipient: string; nextAttemptAt?: Date }> = [];
  for (const n of notifications) {
    if (optedOutSet.has(n.userId)) continue;
    const recipient = emailById.get(n.userId);
    if (!recipient) continue;
    deliveries.push({ notificationId: n.id, channel: 'email', recipient, ...(nextAttemptAt && { nextAttemptAt }) });
  }

  if (deliveries.length === 0) return;
  // skipDuplicates pairs with the @@unique([notificationId, recipient, channel])
  // constraint added in migration 5. If a duplicate enqueue ever happens
  // (e.g. dispatcher retry path), the dup row is silently skipped instead of
  // throwing — the original delivery still wins and the user gets exactly
  // one email.
  await db.notificationDelivery.createMany({ data: deliveries, skipDuplicates: true });
}

/**
 * Read-time helper for the bell GET endpoint: returns the kinds the
 * user has explicitly opted out of (in-app channel). Caller uses this
 * as a `notIn` filter so opted-out kinds disappear from the feed.
 */
export async function inAppOptedOutKinds(userId: string): Promise<string[]> {
  const rows = await prisma.notificationPreference.findMany({
    where: { userId, inApp: false },
    select: { kind: true },
  });
  return rows.map(r => r.kind);
}

// ─── Backwards-compat wrappers (kept so existing call sites compile) ─

export interface CreateNotificationParams {
  userId: string;
  orgId: string;
  filingId?: string;
  abiDocumentId?: string;
  type: string;
  severity?: NotificationSeverity;
  title: string;
  message?: string;
  linkUrl?: string;
  metadata?: Prisma.InputJsonValue;
  dedupeKey?: string;
}

/** Single-user notification. Use `notify({ audience: { orgId, userIds: [...] }, ... })` for new code. */
export async function createNotification(params: CreateNotificationParams): Promise<void> {
  await notify({
    kind:          params.type,
    severity:      params.severity,
    audience:      { orgId: params.orgId, userIds: [params.userId] },
    title:         params.title,
    message:       params.message,
    linkUrl:       params.linkUrl,
    metadata:      params.metadata,
    filingId:      params.filingId ?? null,
    abiDocumentId: params.abiDocumentId ?? null,
    dedupeKey:     params.dedupeKey,
  });
}

interface NotifyOrgUsersOptions {
  severity?: NotificationSeverity;
  linkUrl?: string;
  metadata?: Prisma.InputJsonValue;
  dedupeKey?: string;
}

/** Org-wide broadcast (legacy — fans out to every active user, including viewers). */
/** Prefer `notify({ audience: { orgId, roles: ['OPERATOR', 'ADMIN', 'OWNER'] } })` for new triggers. */
export async function notifyOrgUsers(
  orgId: string,
  filingId: string | null,
  type: string,
  title: string,
  message?: string,
  options: NotifyOrgUsersOptions = {},
): Promise<void> {
  await notify({
    kind:      type,
    severity:  options.severity,
    audience:  { orgId, allInOrg: true },
    title,
    message,
    linkUrl:   options.linkUrl,
    metadata:  options.metadata,
    filingId,
    dedupeKey: options.dedupeKey,
  });
}

// ─── Pre-built triggers (public API — keep their signatures stable) ──
// All seven now route through notify() with explicit role audiences.

const filingLink = (filingId: string) => `/shipments/${filingId}`;

/**
 * Deep-link to the Compliance Center action queue with a focus hint.
 * The Overview tab reads ?focus=<kind>:<filingId> and scrolls/pulses
 * the matching ActionCard so a notification click lands the user on
 * the exact item that needs attention.
 *
 * Mirror of the ActionItem.id format produced by GET /api/v1/compliance/action-queue.
 */
const complianceFocusLink = (filingId: string, focusKind: 'rejection' | 'uflpa' | 'psc' | 'liquidation' | 'deadline' | 'draft_review') =>
  `/compliance?tab=overview&focus=${focusKind}:${filingId}`;

export async function notifyFilingSubmitted(orgId: string, userId: string, filingId: string, bolNumber: string): Promise<void> {
  const ref = bolNumber || filingId.slice(0, 8);
  // Pull the submitter's name into metadata so the worker can render the
  // "Submitted by …" line in the email without re-fetching at send time.
  let submitterName: string | undefined;
  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, firstName: true, lastName: true },
    });
    if (user) submitterName = `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim() || user.email;
  } catch {}

  await notify({
    kind:     'filing_submitted',
    audience: { orgId, userIds: [userId] },
    title:    'Filing Submitted',
    message:  `ISF filing ${ref} has been submitted to CBP.`,
    linkUrl:  filingLink(filingId),
    metadata: { bolNumber: ref, submitterName },
    filingId,
  });
  emitWebhook(orgId, 'filing.submitted', { filingId, bolNumber: ref });
}

export async function notifyFilingAccepted(orgId: string, filingId: string, bolNumber: string, db?: Prisma.TransactionClient): Promise<() => void> {
  const ref = bolNumber || filingId.slice(0, 8);
  // Pull cbpTransactionId into metadata so the email renderer can show
  // it without a second DB lookup at send time.
  let cbpTransactionId: string | undefined;
  try {
    const filing = await (db ?? prisma).filing.findUnique({
      where: { id: filingId },
      select: { cbpTransactionId: true },
    });
    cbpTransactionId = filing?.cbpTransactionId ?? undefined;
  } catch {}

  return tell({
    kind:     'filing_accepted',
    audience: { orgId, roles: ['OPERATOR', 'ADMIN', 'OWNER'] },
    title:    'Filing Accepted',
    message:  `ISF filing ${ref} has been accepted by CBP.`,
    linkUrl:  filingLink(filingId),
    metadata: { bolNumber: ref, cbpTransactionId },
    filingId,
  }, () => emitWebhook(orgId, 'filing.accepted', { filingId, bolNumber: ref, cbpTransactionId }), db);
}

export async function notifyFilingRejected(orgId: string, filingId: string, bolNumber: string, reason?: string, db?: Prisma.TransactionClient): Promise<() => void> {
  const ref = bolNumber || filingId.slice(0, 8);
  return tell({
    kind:     'filing_rejected',
    audience: { orgId, roles: ['OPERATOR', 'ADMIN', 'OWNER'] },
    title:    'Filing Rejected',
    message:  `ISF filing ${ref} was rejected by CBP.${reason ? ` Reason: ${reason}` : ''}`,
    // Deep-link into the Compliance Center action queue (the triage surface)
    // rather than the filing detail page — the queue is where rejections
    // get fixed, with AI coach + bulk-fix discovery right there.
    linkUrl:  complianceFocusLink(filingId, 'rejection'),
    metadata: { bolNumber: ref, reason: reason ?? null },
    filingId,
  }, () => emitWebhook(orgId, 'filing.rejected', { filingId, bolNumber: ref, reason: reason ?? null }), db);
}

/**
 * CBP refused an amendment or delete of an ISF it already holds. Same kind as
 * any rejection (so the same preferences apply), but the filing stays accepted
 * and has no rejection item in the action queue, so this links to the filing.
 */
export async function notifyFilingChangeRejected(orgId: string, filingId: string, bolNumber: string, action: 'REPLACE' | 'DELETE', reason?: string, db?: Prisma.TransactionClient): Promise<() => void> {
  const ref = bolNumber || filingId.slice(0, 8);
  const change = action === 'REPLACE' ? 'amendment' : 'delete';
  return tell({
    kind:     'filing_rejected',
    audience: { orgId, roles: ['OPERATOR', 'ADMIN', 'OWNER'] },
    title:    `ISF ${action === 'REPLACE' ? 'Amendment' : 'Delete'} Rejected by CBP`,
    message:  action === 'REPLACE'
      ? `CBP rejected the amendment to ISF filing ${ref}. The earlier version stays on file at CBP, so your changes are not in effect.${reason ? ` Reason: ${reason}` : ''}`
      : `CBP rejected the delete of ISF filing ${ref}. The ISF stays on file at CBP.${reason ? ` Reason: ${reason}` : ''}`,
    linkUrl:  filingLink(filingId),
    metadata: { bolNumber: ref, reason: reason ?? null, rejectedChange: change },
    filingId,
  }, () => emitWebhook(orgId, 'filing.rejected', { filingId, bolNumber: ref, reason: reason ?? null, action, onFile: true }), db);
}

interface FilingBills { houseBol: string | null; masterBol: string | null }

/** House bills can share one master bill, so the house bill names the filing. */
function nameFiling(filingId: string, bills: FilingBills): { ref: string; masterBol: string | null; label: string } {
  const ref = bills.houseBol || bills.masterBol || filingId.slice(0, 8);
  const masterBol = bills.houseBol && bills.masterBol ? bills.masterBol : null;
  return { ref, masterBol, label: masterBol ? `${ref} (master bill ${masterBol})` : ref };
}

export async function notifyFilingAmended(orgId: string, userId: string, filingId: string, bills: FilingBills): Promise<void> {
  const { ref, masterBol, label } = nameFiling(filingId, bills);
  await notify({
    kind:     'filing_amended',
    audience: { orgId, userIds: [userId] },
    title:    'Filing Amendment Submitted',
    message:  `Amendment for ISF filing ${label} has been submitted.`,
    linkUrl:  filingLink(filingId),
    metadata: { bolNumber: ref, masterBol },
    filingId,
  });
}

export async function notifyFilingCancelled(orgId: string, userId: string, filingId: string, bills: FilingBills): Promise<void> {
  const { ref, masterBol, label } = nameFiling(filingId, bills);
  await notify({
    kind:     'filing_cancelled',
    audience: { orgId, userIds: [userId] },
    title:    'Filing Cancelled',
    message:  `ISF filing ${label} has been cancelled.`,
    linkUrl:  filingLink(filingId),
    metadata: { bolNumber: ref, masterBol },
    filingId,
  });
}

/**
 * CBP accepted the delete of an ISF. The webhook stays `filing.accepted`, as
 * it has always been for a delete, but now says what CBP accepted.
 */
export async function notifyFilingDeletedAtCbp(orgId: string, filingId: string, bills: FilingBills, db?: Prisma.TransactionClient): Promise<() => void> {
  const { ref, masterBol, label } = nameFiling(filingId, bills);
  return tell({
    kind:     'filing_cancelled',
    audience: { orgId, roles: ['OPERATOR', 'ADMIN', 'OWNER'] },
    title:    'ISF Deleted at CBP',
    message:  `CBP accepted the delete of ISF filing ${label}. It is no longer on file at CBP.`,
    linkUrl:  filingLink(filingId),
    metadata: { bolNumber: ref, masterBol },
    filingId,
  }, () => emitWebhook(orgId, 'filing.accepted', { filingId, bolNumber: ref, action: 'DELETE', onFile: false }), db);
}

export async function notifyDeadlineApproaching(orgId: string, filingId: string, bolNumber: string, hoursRemaining: number): Promise<void> {
  const ref = bolNumber || filingId.slice(0, 8);
  // 24h or less → critical; 48h/72h → warning. Matches operational urgency.
  const severity: NotificationSeverity = hoursRemaining <= 24 ? 'critical' : 'warning';

  await notify({
    kind:      'deadline_warning',
    severity,
    audience:  { orgId, roles: ['OPERATOR', 'ADMIN', 'OWNER'] },
    title:     `Deadline in ${hoursRemaining}h`,
    message:   `ISF filing ${ref} deadline is in ${hoursRemaining} hours. Submit soon to avoid penalties.`,
    linkUrl:   filingLink(filingId),
    metadata:  { bolNumber: ref, hoursRemaining },
    filingId,
    dedupeKey: `${filingId}_deadline_${hoursRemaining}h`,
  });
}

export async function notifyApiError(orgId: string, userId: string, message: string): Promise<void> {
  await notify({
    kind:     'api_error',
    audience: { orgId, userIds: [userId] },
    title:    'API Connection Error',
    message,
  });
}
