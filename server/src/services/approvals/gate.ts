/**
 * The approval check of a send (docs/specs/filing-approval.md), inside the
 * transaction that claims the filing: what it decides and the message row are
 * written together, or not at all. The rule itself is in rule.ts.
 */
import type { Prisma } from '@prisma/client';
import { prisma } from '../../config/database.js';
import { contentHash, decide, needsApproval, warningKey, type ApprovalAction, type ApprovalEntity } from './rule.js';

export interface SendAs {
  /** A person sending one filing, a person sending several, or a key. */
  by: 'APP' | 'BULK' | 'API';
  /** Asked to send without approval, and why. */
  emergencyReason?: string;
}

/** What is about to go, as the sender built it. */
export interface ApprovalAsk {
  kind: ApprovalEntity;
  recordId: string;
  action: ApprovalAction;
  /** The records for CBP, without the envelope. */
  lines: string[];
  /** The port, or for air the originator code. */
  port: string | null;
  clientId: string | null;
  /** The record's data, for people to read. */
  content: unknown;
  warnings: Array<{ code: string; message: string }>;
  /** The other filings for its bills. */
  sameBill: Array<{ id: string }>;
  /** An earlier send, on the legacy route, may have reached CBP. */
  earlierSendUnknown: boolean;
  duplicateReason: string | null;
  userId: string;
  /** Left out: refused like a bulk send, so a new sender that forgets it approves nothing. */
  sendAs?: SendAs;
}

export interface OrgApprovals { orgId: string; scope: string; emergencySend: boolean; /** The last change of the scope. */ since: Date | null }
export interface LetGo { id: string; how: 'APPROVAL' | 'OWN_SEND' | 'EMERGENCY' }

/** Under whose code, and to CBP's test or real system. */
export interface Under { filerCode: string; environment: string }

/** The transaction is undone with this; nothing is stored or sent. */
export class NotApproved extends Error {
  constructor(readonly code: string, message: string, readonly orgId: string, readonly ask: ApprovalAsk, readonly under: Under) { super(message); }
}

/**
 * First in every transaction that sends: a change of the setting, of a right
 * or of the route takes this row too (FOR NO KEY UPDATE), so it is either done
 * or waits. Sends do not wait for each other.
 */
export async function lockApprovals(tx: Prisma.TransactionClient, orgId: string): Promise<OrgApprovals> {
  const [org] = await tx.$queryRaw<Array<Omit<OrgApprovals, 'orgId'>>>`
    SELECT approval_scope AS scope, emergency_send AS "emergencySend", approval_scope_since AS since FROM organizations WHERE id = ${orgId}::uuid FOR SHARE`;
  if (!org) throw new Error(`No organization ${orgId}`);
  return { orgId, ...org };
}

/** The contact person on an entry or release is whoever sends it: not part of what is approved. */
const withoutContact = (line: string) => (line.startsWith('SE13') ? line.slice(0, 4) + ' '.repeat(55) + line.slice(59) : line);

function facts(ask: ApprovalAsk, under: Under) {
  const lines = ask.kind === 'abi_document' ? ask.lines.map(withoutContact) : ask.lines;
  return {
    contentHash: contentHash({ lines, ...under, port: ask.port, clientId: ask.clientId }),
    warnings: [
      ...ask.warnings.map((w) => ({ key: warningKey(w), message: w.message })),
      ...ask.sameBill.map(({ id }) => ({ key: `SAME_BILL:${id}`, message: 'Another filing for the same bill was sent.' })),
      ...(ask.earlierSendUnknown ? [{ key: 'EARLIER_SEND_UNKNOWN', message: 'An earlier send got no clear answer, so CBP may already have this filing.' }] : []),
    ],
  };
}
const keysOf = (warnings: Prisma.JsonValue) => (warnings as unknown as Array<{ key: string }>).map((w) => w.key);

const sameThing = (orgId: string, ask: ApprovalAsk) => ({ orgId, entityType: ask.kind, entityId: ask.recordId, action: ask.action });
/** One from before the last change of the scope does not count, also when a send that failed gives it back later. */
const counts = ({ since }: { since: Date | null }) => (since ? { requestedAt: { gte: since } } : {});
const live = { status: { in: ['REQUESTED', 'APPROVED'] } };

/** The right to approve, of somebody who is still a member and has two-step sign-in on. */
const rightOf = (tx: Prisma.TransactionClient, orgId: string, where: Prisma.FilingApproverWhereInput) =>
  tx.filingApprover.findFirst({ where: { ...where, orgId, endedAt: null, user: { orgId, isActive: true, mfaEnabled: true } } });

async function nameOf(tx: Prisma.TransactionClient, userId: string): Promise<string> {
  const user = await tx.user.findUnique({ where: { id: userId }, select: { firstName: true, lastName: true, email: true } });
  return (`${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim() || user?.email || 'Unknown').slice(0, 200);
}

const rowOf = async (tx: Prisma.TransactionClient, orgId: string, ask: ApprovalAsk, { contentHash: hash, warnings }: ReturnType<typeof facts>) => ({
  ...sameThing(orgId, ask),
  contentHash: hash,
  content: JSON.parse(JSON.stringify(ask.content)) as Prisma.InputJsonValue,
  warnings,
  duplicateReason: ask.duplicateReason,
  requestedById: ask.userId,
  requestedByName: await nameOf(tx, ask.userId),
});

/** After the claim: only then are the other filings for its bills known. Null when it needs none. */
export async function letGo(tx: Prisma.TransactionClient, org: OrgApprovals, ask: ApprovalAsk, under: Under): Promise<LetGo | null> {
  if (!needsApproval(org.scope, ask.kind)) return null;
  const { orgId } = org;
  // Also without two-step sign-in: then they cannot approve, but they are still there to decide.
  const holders = await tx.filingApprover.count({ where: { orgId, isLicenceHolder: true, endedAt: null, user: { orgId, isActive: true } } });
  if (holders === 0) throw new NotApproved('NO_LICENCE_HOLDER', 'Filings need approval, and no licence holder is left on the team. Nothing was sent. Contact us to name one.', orgId, ask, under);
  const now = facts(ask, under);
  const approval = await tx.filingApproval.findFirst({ where: { ...sameThing(orgId, ask), ...counts(org), status: 'APPROVED' } });
  const own = await rightOf(tx, orgId, { userId: ask.userId });
  const by = ask.sendAs?.by ?? 'BULK';
  const reason = ask.sendAs?.emergencyReason?.trim() || null;
  const decision = decide({
    scope: org.scope, kind: ask.kind, action: ask.action, by,
    contentHash: now.contentHash, warningKeys: now.warnings.map((w) => w.key),
    approval: approval && {
      id: approval.id, contentHash: approval.contentHash, warningKeys: keysOf(approval.warnings),
      rightLive: !!approval.approverId && !!(await rightOf(tx, orgId, { id: approval.approverId })),
    },
    senderMayApprove: !!own,
    emergency: { allowed: org.emergencySend, reason },
  });
  if (!decision.ok) throw new NotApproved(decision.code, decision.message, orgId, ask, under);
  if (decision.use === 'NOT_NEEDED') return null;

  if (decision.use === 'APPROVAL') {
    const { count } = await tx.filingApproval.updateMany({ where: { id: decision.approvalId, status: 'APPROVED' }, data: { status: 'USED' } });
    if (count === 0) throw new NotApproved('APPROVAL_NEEDED', 'The approval was just withdrawn. Nothing was sent.', orgId, ask, under);
    return { id: decision.approvalId, how: 'APPROVAL' };
  }

  await tx.filingApproval.updateMany({ where: { ...sameThing(orgId, ask), ...live }, data: { status: 'CANCELLED' } });
  const row = await rowOf(tx, orgId, ask, now);
  const { id } = await tx.filingApproval.create({
    data: {
      ...row, kind: decision.use, status: 'USED',
      ...(decision.use === 'OWN_SEND'
        ? { decidedById: ask.userId, decidedByName: row.requestedByName, decidedAt: new Date(), approverId: own!.id }
        : { note: reason }),
    },
  });
  return { id, how: decision.use };
}

/**
 * Puts a filing in the queue for approval. The same content is asked for once,
 * and not again by itself when it was sent back. Asks again whether it is
 * needed: since the send at `refusedAt` it can have been approved or sent.
 */
export async function requestApproval(orgId: string, ask: ApprovalAsk, under: Under, refusedAt: Date): Promise<{ is: 'WAITING' | 'APPROVED' | 'NOT_NEEDED' } | { is: 'SENT_BACK'; note: string | null }> {
  const now = facts(ask, under);
  return prisma.$transaction(async (tx) => {
    const org = await lockApprovals(tx, orgId);
    if (!needsApproval(org.scope, ask.kind)) return { is: 'NOT_NEEDED' };
    // Two calls at the same moment make one request.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`approval:${ask.kind}:${ask.recordId}:${ask.action}`}, 0))`;
    if (await tx.filingApproval.count({ where: { ...sameThing(orgId, ask), status: 'USED', updatedAt: { gte: refusedAt } } }) > 0) return { is: 'NOT_NEEDED' };
    const last = await tx.filingApproval.findFirst({ where: { ...sameThing(orgId, ask), ...counts(org), status: { in: ['REQUESTED', 'APPROVED', 'RETURNED'] } }, orderBy: { requestedAt: 'desc' } });
    if (last && last.contentHash === now.contentHash && now.warnings.every((w) => keysOf(last.warnings).includes(w.key))) {
      if (last.status === 'REQUESTED') return { is: 'WAITING' };
      if (last.status === 'RETURNED') return { is: 'SENT_BACK', note: last.note };
      if (last.approverId && await rightOf(tx, orgId, { id: last.approverId })) return { is: 'APPROVED' };
    }
    await tx.filingApproval.updateMany({ where: { ...sameThing(orgId, ask), ...live }, data: { status: 'CANCELLED' } });
    await tx.filingApproval.create({ data: { ...(await rowOf(tx, orgId, ask, now)), kind: 'REQUESTED', status: 'REQUESTED' } });
    return { is: 'WAITING' };
  });
}

/** The message provably never left: what was asked for and approved can be used again. An approver's own send and an emergency cover that one message only. */
export async function giveBack(tx: Prisma.TransactionClient, approvalId: string): Promise<void> {
  // Not when another one was asked for meanwhile: a record and action have one at most.
  await tx.$executeRaw`
    UPDATE filing_approvals a SET status = 'APPROVED', updated_at = now()
    WHERE a.id = ${approvalId}::uuid AND a.kind = 'REQUESTED' AND a.status = 'USED' AND NOT EXISTS (
      SELECT 1 FROM filing_approvals b WHERE b.entity_type = a.entity_type AND b.entity_id = a.entity_id AND b.action = a.action AND b.status IN ('REQUESTED', 'APPROVED'))`;
}

/** The legacy route cannot carry an approval. First in its claim; null when it may go. */
export async function legacyRefusal(tx: Prisma.TransactionClient, orgId: string, kind: ApprovalEntity) {
  if (!needsApproval((await lockApprovals(tx, orgId)).scope, kind)) return null;
  return { httpStatus: 409, body: { error: 'Your company approves filings before they go to CBP, and the legacy filing route cannot do that. Nothing was sent. Contact us.', code: 'APPROVAL_LEGACY_ROUTE' } };
}
