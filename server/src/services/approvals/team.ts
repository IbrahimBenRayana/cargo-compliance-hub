/**
 * Who approves filings, and who may change that (docs/specs/filing-approval.md,
 * rules 1, 2 and 8). Every change locks the organization's row, which each send
 * reads first, and writes its audit entry in the same transaction.
 */
import type { Prisma } from '@prisma/client';
import { prisma } from '../../config/database.js';

export type Scope = 'OFF' | 'ENTRIES' | 'ALL';
/** `via`: STAFF when one of our own people does it for the company. */
export interface By { userId: string; via?: 'STAFF'; ipAddress?: string; userAgent?: string }

/** What the caller is told instead of doing it: of the team here, of requests in decisions.ts. */
export class TeamRefusal extends Error {
  constructor(readonly httpStatus: number, readonly code: string, message: string) { super(message); }
}
export const refuse = (httpStatus: number, code: string, message: string): never => { throw new TeamRefusal(httpStatus, code, message); };

type Tx = Prisma.TransactionClient;

/** Waits for the sends that already read it; the next ones see the change. */
export async function lockTeam(tx: Tx, orgId: string): Promise<{ scope: string; emergencySend: boolean }> {
  const [org] = await tx.$queryRaw<Array<{ scope: string; emergencySend: boolean }>>`
    SELECT approval_scope AS scope, emergency_send AS "emergencySend" FROM organizations WHERE id = ${orgId}::uuid FOR NO KEY UPDATE`;
  return org ?? refuse(404, 'NOT_FOUND', 'Organization not found.');
}

const rights = (tx: Tx, orgId: string) => tx.filingApprover.findMany({
  where: { orgId, endedAt: null, user: { orgId, isActive: true } },
  include: { user: { select: { mfaEnabled: true, firstName: true, lastName: true, email: true } } },
  orderBy: { createdAt: 'asc' },
});
type Right = Awaited<ReturnType<typeof rights>>[number];

/** `about`: a person of the team, or a filing. */
export const record = (tx: Tx, orgId: string, by: By, action: string, about: string | { type: string; id: string }, oldValue: unknown, newValue: unknown) =>
  tx.auditLog.create({
    data: {
      orgId, userId: by.userId, via: by.via ?? 'APP', action,
      ...(typeof about === 'string' ? { entityType: action === 'approvals.settings_changed' ? 'organization' : 'user', entityId: about } : { entityType: about.type, entityId: about.id }),
      oldValue: (oldValue ?? undefined) as Prisma.InputJsonValue | undefined, newValue: (newValue ?? undefined) as Prisma.InputJsonValue | undefined,
      ipAddress: by.ipAddress ?? null, userAgent: by.userAgent ?? null,
    },
  });

function requireHolder(live: Right[], userId: string): void {
  const own = live.find((r) => r.userId === userId && r.isLicenceHolder);
  if (!own) refuse(403, 'LICENCE_HOLDER_ONLY', 'Only a licence holder can change this.');
  else if (!own.user.mfaEnabled) refuse(403, 'TWO_STEP_NEEDED', 'Turn on two-step sign-in first.');
}

const lastHolder = (live: Right[], userId: string) => {
  const holders = live.filter((r) => r.isLicenceHolder);
  return holders.length === 1 && holders[0].userId === userId;
};
const LAST_HOLDER = 'This is the only licence holder, and your filings need approval. Name another one first, or turn approvals off.';

const MISSING = {
  VIEWER: 'This person can only view. Give them another role first.',
  EMAIL_NOT_VERIFIED: 'This person has to confirm their email address first.',
  TWO_STEP_NEEDED: 'This person has to turn on two-step sign-in first.',
};
/** Why somebody of the team cannot be named yet. */
const missingFor = (p: { role: string; emailVerified: boolean; mfaEnabled: boolean }): keyof typeof MISSING | null =>
  (p.role === 'viewer' ? 'VIEWER' : !p.emailVerified ? 'EMAIL_NOT_VERIFIED' : !p.mfaEnabled ? 'TWO_STEP_NEEDED' : null);

export interface NewRight { userId: string; isLicenceHolder: boolean; licenceNumber: string | null }

async function give(tx: Tx, orgId: string, scope: string, live: Right[], by: By, to: NewRight, reason?: string): Promise<void> {
  const person = await tx.user.findFirst({ where: { id: to.userId, orgId, isActive: true }, select: { mfaEnabled: true, emailVerified: true, role: true } });
  if (!person) return refuse(404, 'NOT_A_MEMBER', 'This person is not an active member of the team.');
  const missing = missingFor(person);
  if (missing) refuse(409, missing, MISSING[missing]);
  if (to.isLicenceHolder && !to.licenceNumber) refuse(400, 'LICENCE_NUMBER_NEEDED', 'Enter the licence number.');
  const has = live.find((r) => r.userId === to.userId);
  if (has?.isLicenceHolder && to.isLicenceHolder && has.licenceNumber !== to.licenceNumber) {
    await tx.filingApprover.update({ where: { id: has.id }, data: { licenceNumber: to.licenceNumber } });
    await record(tx, orgId, by, 'approvals.licence_number_changed', to.userId, { licenceNumber: has.licenceNumber }, { licenceNumber: to.licenceNumber });
    return;
  }
  if (has) {
    if (has.isLicenceHolder === to.isLicenceHolder) refuse(409, 'ALREADY_NAMED', 'This person can already approve filings.');
    if (scope !== 'OFF' && lastHolder(live, to.userId)) refuse(409, 'LAST_LICENCE_HOLDER', LAST_HOLDER);
    // Another role is another right.
    await tx.filingApprover.update({ where: { id: has.id }, data: { endedAt: new Date(), endedReason: 'Named again in another role' } });
  }
  const right = await tx.filingApprover.create({ data: { orgId, ...to, licenceNumber: to.isLicenceHolder ? to.licenceNumber : null, namedById: by.userId } });
  await record(tx, orgId, by, 'approvals.approver_named', to.userId, null, { rightId: right.id, isLicenceHolder: right.isLicenceHolder, licenceNumber: right.licenceNumber, ...(reason && { reason }) });
}

export interface SettingsChange {
  scope?: Scope;
  emergencySend?: boolean;
  /** Only when approvals are turned on and there is no licence holder yet. */
  licenceHolder?: { userId: string; licenceNumber: string };
}

/** `available`: whether this person sees the feature, so may turn it on. */
export async function changeSettings(orgId: string, by: By, change: SettingsChange, available: boolean): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const was = await lockTeam(tx, orgId);
    const live = await rights(tx, orgId);
    const scope = change.scope ?? was.scope;
    const turnsOn = was.scope === 'OFF' && scope !== 'OFF';

    if (live.some((r) => r.isLicenceHolder)) {
      requireHolder(live, by.userId);
      if (change.licenceHolder) refuse(409, 'LICENCE_HOLDER_EXISTS', 'There is already a licence holder.');
    } else {
      if (was.scope !== 'OFF') refuse(409, 'NO_LICENCE_HOLDER', 'No licence holder is left. Contact us to name one.');
      const owner = await tx.user.count({ where: { id: by.userId, orgId, isActive: true, role: 'owner' } });
      if (owner === 0) refuse(403, 'OWNER_ONLY', 'Only an owner can turn approvals on.');
      if (!turnsOn || !change.licenceHolder) return refuse(400, 'LICENCE_HOLDER_NEEDED', 'Choose what needs approval, and name the licence holder.');
      if (change.emergencySend && change.licenceHolder.userId !== by.userId) refuse(403, 'LICENCE_HOLDER_ONLY', 'Only the licence holder can allow emergency sends.');
    }
    if (turnsOn) {
      if (!available) refuse(404, 'NOT_AVAILABLE', 'Approvals are not available for your account yet.');
      const cbp = await tx.orgCbpConfig.findUnique({ where: { orgId }, select: { gateway: true } });
      if (cbp?.gateway === 'CC') refuse(409, 'APPROVAL_LEGACY_ROUTE', 'Your account still files over the legacy route, which cannot carry approvals. Contact us.');
    }
    if (change.licenceHolder) {
      // Approvers an earlier licence holder named: this one decides anew.
      for (const right of live) await end(tx, orgId, by, right, 'Approvals were turned on again with a new licence holder');
      await give(tx, orgId, was.scope, [], by, { ...change.licenceHolder, isLicenceHolder: true });
    }

    const now = { scope, emergencySend: scope !== 'OFF' && (change.emergencySend ?? was.emergencySend) };
    if (now.scope === was.scope && now.emergencySend === was.emergencySend) return;
    if (now.scope !== was.scope) {
      await tx.filingApproval.updateMany({ where: { orgId, status: { in: ['REQUESTED', 'APPROVED'] } }, data: { status: 'CANCELLED', endedWhy: 'The approval settings changed.' } });
    }
    await tx.organization.update({ where: { id: orgId }, data: { approvalScope: now.scope, emergencySend: now.emergencySend, ...(now.scope !== was.scope && { approvalScopeSince: new Date() }) } });
    await record(tx, orgId, by, 'approvals.settings_changed', orgId, was, now);
  });
}

export async function nameApprover(orgId: string, by: By, to: NewRight): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const { scope } = await lockTeam(tx, orgId);
    const live = await rights(tx, orgId);
    requireHolder(live, by.userId);
    await give(tx, orgId, scope, live, by, to);
  });
}

export async function removeApprover(orgId: string, by: By, rightId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const { scope } = await lockTeam(tx, orgId);
    const live = await rights(tx, orgId);
    requireHolder(live, by.userId);
    const right = live.find((r) => r.id === rightId);
    if (!right) return refuse(404, 'NOT_FOUND', 'This person can no longer approve filings.');
    if (scope !== 'OFF' && lastHolder(live, right.userId)) refuse(409, 'LAST_LICENCE_HOLDER', LAST_HOLDER);
    await end(tx, orgId, by, right, 'Removed as an approver');
  });
}

/** Our staff, when nobody is left who could do it. */
export async function nameHolderAsStaff(orgId: string, by: By, to: { userId: string; licenceNumber: string }, reason: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const { scope } = await lockTeam(tx, orgId);
    const live = await rights(tx, orgId);
    if (scope === 'OFF') refuse(409, 'APPROVALS_OFF', 'Approvals are off. An owner names the licence holder when turning them on.');
    if (live.some((r) => r.isLicenceHolder)) refuse(409, 'LICENCE_HOLDER_EXISTS', 'There is a licence holder, who decides this.');
    await give(tx, orgId, scope, live, by, { ...to, isLicenceHolder: true }, reason);
  });
}

async function end(tx: Tx, orgId: string, by: By, right: { id: string; userId: string; isLicenceHolder: boolean }, why: string): Promise<void> {
  await tx.filingApprover.update({ where: { id: right.id }, data: { endedAt: new Date(), endedReason: why.slice(0, 200) } });
  await record(tx, orgId, by, 'approvals.approver_ended', right.userId, { rightId: right.id, isLicenceHolder: right.isLicenceHolder }, { reason: why });
}

/**
 * First in every transaction that takes somebody out of an organization. The
 * right ends with the membership; coming back does not bring it back.
 * `lastHolder`: false refuses to take out the only licence holder.
 */
export async function endMembership(tx: Tx, orgId: string, userId: string, by: By, why: string, may: { lastHolder: boolean }): Promise<void> {
  const { scope } = await lockTeam(tx, orgId);
  if (lastHolder(await rights(tx, orgId), userId)) {
    if (scope !== 'OFF' && !may.lastHolder) refuse(409, 'LAST_LICENCE_HOLDER', LAST_HOLDER);
    // The next one decides anew about emergency sends.
    await tx.organization.update({ where: { id: orgId }, data: { emergencySend: false } });
  }
  for (const right of await tx.filingApprover.findMany({ where: { orgId, userId, endedAt: null } })) await end(tx, orgId, by, right, why);
}

/** First in a change of role: somebody who can only view decides nothing. An approver's right ends; a licence holder has to give theirs up first. */
export async function mayBecome(tx: Tx, orgId: string, by: By, userId: string, role: string): Promise<void> {
  if (role !== 'viewer') return;
  await lockTeam(tx, orgId);
  const own = (await rights(tx, orgId)).find((r) => r.userId === userId);
  if (own?.isLicenceHolder) {
    refuse(409, 'LICENCE_HOLDER', 'This person is a licence holder who decides about approvals, so they cannot be made view-only.');
  }
  if (own) await end(tx, orgId, by, own, 'Made view-only');
}

const nameOf = (u: { firstName: string | null; lastName: string | null; email: string }) => `${u.firstName ?? ''} ${u.lastName ?? ''}`.trim() || u.email;

/** For the settings page: everybody may read who approves; the details are for a licence holder. */
export async function readTeam(orgId: string, userId: string, available: boolean) {
  const [org, live, cbp, me] = await Promise.all([
    prisma.organization.findUniqueOrThrow({ where: { id: orgId }, select: { approvalScope: true, emergencySend: true } }),
    rights(prisma, orgId),
    prisma.orgCbpConfig.findUnique({ where: { orgId }, select: { gateway: true } }),
    prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { role: true, mfaEnabled: true } }),
  ]);
  const own = live.find((r) => r.userId === userId);
  const mayChange = !!own?.isLicenceHolder && me.mfaEnabled;
  const holder = live.some((r) => r.isLicenceHolder);
  const mayTurnOn = !holder && org.approvalScope === 'OFF' && me.role === 'owner' && available;
  const people = mayChange || mayTurnOn
    ? await prisma.user.findMany({ where: { orgId, isActive: true }, select: { id: true, firstName: true, lastName: true, email: true, role: true, emailVerified: true, mfaEnabled: true }, orderBy: { createdAt: 'asc' } })
    : null;
  return {
    available: available || org.approvalScope !== 'OFF',
    scope: org.approvalScope,
    emergencySend: org.emergencySend,
    legacyRoute: cbp?.gateway === 'CC',
    approvers: live.map((r) => ({
      id: r.id, userId: r.userId, name: nameOf(r.user),
      isLicenceHolder: r.isLicenceHolder, since: r.createdAt,
      ...(mayChange && { email: r.user.email, licenceNumber: r.licenceNumber, twoStep: r.user.mfaEnabled }),
    })),
    me: {
      mayApprove: !!own && me.mfaEnabled,
      mayChange,
      mayTurnOn,
      /** Named, but it does not count until they turn on two-step sign-in. */
      twoStepNeeded: !!own && !me.mfaEnabled,
    },
    /** For whoever may name somebody: the team, and what each one lacks for it. */
    ...(people && { people: people.map((p) => ({ userId: p.id, name: nameOf(p), email: p.email, missing: missingFor(p) })) }),
  };
}
