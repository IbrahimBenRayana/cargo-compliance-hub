/**
 * The approval check of a send (docs/specs/filing-approval.md), inside the
 * transaction that claims the filing: what it decides and the message row are
 * written together, or not at all. The rule itself is in rule.ts.
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../../config/database.js';
import { notifyIn } from '../notifications.js';
import { recordsOf, WHAT } from './records.js';
import { allKnown, contentHash, decide, needsApproval, warningKey, type ApprovalAction, type ApprovalEntity } from './rule.js';

export interface SendAs {
  /** A person sending one filing, a person sending several, or a key. */
  by: 'APP' | 'BULK' | 'API';
  apiKeyId?: string;
  /** Asked to send without approval, and why. */
  emergencyReason?: string;
  /** Only ask for approval: everything is checked and built as for a send, and nothing is sent whatever the rule says. */
  ask?: boolean;
}

/** For the ways out that never come to the check below. */
export const NOTHING_TO_ASK = { httpStatus: 409, body: { error: 'This does not need approval, so none was asked for. Nothing was sent.', code: 'APPROVAL_NOT_NEEDED' } };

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
  /** Not typed now, but when approval was asked for: only good with that approval. */
  reasonFromApproval?: boolean;
  userId: string;
  /** Left out: refused like a bulk send, so a new sender that forgets it approves nothing. */
  sendAs?: SendAs;
}

export const REASON_NEEDED = 'REASON_NEEDED';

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

/** Before the record is claimed, so that asking, approving and sending never wait for each other crosswise. */
export async function waitTurn(tx: Prisma.TransactionClient, org: OrgApprovals, ask: ApprovalAsk): Promise<void> {
  if (needsApproval(org.scope, ask.kind)) await lockThing(tx, ask);
}

/** The contact person on an entry or release is whoever sends it: not part of what is approved. */
const withoutContact = (line: string) => (line.startsWith('SE13') ? line.slice(0, 4) + ' '.repeat(55) + line.slice(59) : line);

const sameBillKey = (id: string) => `SAME_BILL:${id}`;
const EARLIER_SEND = 'EARLIER_SEND_UNKNOWN';

function facts(ask: ApprovalAsk, under: Under) {
  const lines = ask.kind === 'abi_document' ? ask.lines.map(withoutContact) : ask.lines;
  return {
    contentHash: contentHash({ lines, ...under, port: ask.port, clientId: ask.clientId }),
    warnings: [
      ...ask.warnings.map((w) => ({ key: warningKey(w), message: w.message })),
      ...ask.sameBill.map(({ id }) => ({ key: sameBillKey(id), message: 'Another filing for the same bill was sent.' })),
      ...(ask.earlierSendUnknown ? [{ key: EARLIER_SEND, message: 'An earlier send got no clear answer, so CBP may already have this filing.' }] : []),
    ],
  };
}
const keysOf = (warnings: Prisma.JsonValue) => (warnings as unknown as Array<{ key: string }>).map((w) => w.key);

const sameThing = (orgId: string, ask: ApprovalAsk) => ({ orgId, entityType: ask.kind, entityId: ask.recordId, action: ask.action });
/** One from before the last change of the scope does not count, also when a send that failed gives it back later. */
export const counts = ({ since }: { since: Date | null }) => (since ? { requestedAt: { gte: since } } : {});
const live = { status: { in: ['REQUESTED', 'APPROVED'] } };

/** One decision at a time about one action on one record. After lockApprovals. */
export const lockThing = (tx: Prisma.TransactionClient, { kind, recordId, action }: { kind: string; recordId: string; action: string }) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`approval:${kind}:${recordId}:${action}`}, 0))`;

/** The right to approve, of somebody who is still a member and has two-step sign-in on. */
export const rightOf = (tx: Prisma.TransactionClient, orgId: string, where: Prisma.FilingApproverWhereInput) =>
  tx.filingApprover.findFirst({ where: { ...where, orgId, endedAt: null, user: { orgId, isActive: true, mfaEnabled: true } } });

/** Everybody who may approve, except the person who did it: a key is nobody. Null when nobody is left to tell. */
async function tellApprovers(tx: Prisma.TransactionClient, orgId: string, ask: ApprovalAsk, kind: 'approval_needed' | 'approval_emergency', words: (label: string) => { title: string; message: string }): Promise<(() => void) | null> {
  const approvers = await tx.filingApprover.findMany({ where: { orgId, endedAt: null, ...(ask.sendAs?.by !== 'API' && { userId: { not: ask.userId } }), user: { orgId, isActive: true } }, select: { userId: true } });
  if (approvers.length === 0) return null;
  const about = (await recordsOf(tx, [{ entityType: ask.kind, entityId: ask.recordId }])).get(ask.recordId);
  return notifyIn(tx, {
    kind, audience: { orgId, userIds: approvers.map((a) => a.userId) }, linkUrl: about?.linkUrl,
    ...(ask.kind === 'filing' && { filingId: ask.recordId }), ...(ask.kind === 'abi_document' && { abiDocumentId: ask.recordId }),
    ...words(WHAT[ask.action].of(about?.label ?? 'a filing')),
  });
}

export async function nameOf(tx: Prisma.TransactionClient, userId: string): Promise<string> {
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

/**
 * After the claim: only then are the other filings for its bills known. Null
 * when it needs none. `afterwards`: what to call once this is committed.
 */
export async function letGo(tx: Prisma.TransactionClient, org: OrgApprovals, ask: ApprovalAsk, under: Under, afterwards: Array<() => void> = []): Promise<LetGo | null> {
  const { orgId } = org;
  if (!needsApproval(org.scope, ask.kind)) {
    if (ask.sendAs?.ask) throw new NotApproved(NOTHING_TO_ASK.body.code, NOTHING_TO_ASK.body.error, orgId, ask, under);
    return null;
  }
  // Also without two-step sign-in: then they cannot approve, but they are still there to decide.
  const holders = await tx.filingApprover.count({ where: { orgId, isLicenceHolder: true, endedAt: null, user: { orgId, isActive: true } } });
  if (holders === 0) throw new NotApproved('NO_LICENCE_HOLDER', 'Filings need approval, and no licence holder is left on the team. Nothing was sent. Contact us to name one.', orgId, ask, under);
  if (ask.sendAs?.ask) throw new NotApproved('APPROVAL_NEEDED', 'Only asked for approval. Nothing was sent.', orgId, ask, under);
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
  // Typed for what was approved then, by somebody else perhaps.
  if (ask.reasonFromApproval && !(decision.ok && decision.use === 'APPROVAL')) throw new NotApproved(REASON_NEEDED, 'Say why a second filing for this bill is right. Nothing was sent.', orgId, ask, under);
  if (!decision.ok) throw new NotApproved(decision.code, decision.message, orgId, ask, under);
  if (decision.use === 'NOT_NEEDED') return null;

  // A deletion was asked for of what CBP held before this correction.
  if (ask.action === 'CORRECT') {
    await tx.filingApproval.updateMany({ where: { ...sameThing(orgId, ask), action: 'CANCEL', ...live }, data: { status: 'CANCELLED', endedWhy: 'A correction was sent since.' } });
  }

  if (decision.use === 'APPROVAL') {
    const { count } = await tx.filingApproval.updateMany({ where: { id: decision.approvalId, status: 'APPROVED' }, data: { status: 'USED' } });
    if (count === 0) throw new NotApproved('APPROVAL_NEEDED', 'The approval was just withdrawn. Nothing was sent.', orgId, ask, under);
    return { id: decision.approvalId, how: 'APPROVAL' };
  }

  const row = await rowOf(tx, orgId, ask, now);
  await tx.filingApproval.updateMany({ where: { ...sameThing(orgId, ask), ...live }, data: { status: 'CANCELLED', endedWhy: `${row.requestedByName} ${decision.use === 'OWN_SEND' ? 'approved and sent it' : 'sent it without approval'}.` } });
  const { id } = await tx.filingApproval.create({
    data: {
      ...row, kind: decision.use, status: 'USED',
      ...(decision.use === 'OWN_SEND'
        ? { decidedById: ask.userId, decidedByName: row.requestedByName, decidedAt: new Date(), approverId: own!.id }
        : { note: reason }),
    },
  });
  if (decision.use === 'EMERGENCY') {
    const publish = await tellApprovers(tx, orgId, ask, 'approval_emergency', (what) => ({ title: `${what} is being sent without approval`, message: `${row.requestedByName} used the emergency send: ${reason}. Please review it.` }));
    if (!publish) throw new NotApproved('EMERGENCY_NOBODY', 'Nobody else on the team can review an emergency send. Nothing was sent. If you approve filings yourself, turn on two-step sign-in.', orgId, ask, under);
    afterwards.push(publish);
  }
  return { id, how: decision.use };
}

/**
 * Puts a filing in the queue for approval. The same content is asked for once,
 * and after it was sent back only when a person asks. Asks again whether it is
 * needed: since the send at `refusedAt` it can have been approved or sent.
 */
export async function requestApproval(...of: Parameters<typeof request>): ReturnType<typeof request> {
  try {
    return await request(...of);
  } catch (err) {
    // A send that never left gave its approval back in between: look again.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') return request(...of);
    throw err;
  }
}

async function request(orgId: string, ask: ApprovalAsk, under: Under, refusedAt: Date): Promise<{ is: 'WAITING' | 'APPROVED' | 'NOT_NEEDED' } | { is: 'SENT_BACK'; note: string | null }> {
  const now = facts(ask, under);
  let publish = () => {};
  const outcome = await prisma.$transaction(async (tx): Promise<{ is: 'WAITING' | 'APPROVED' | 'NOT_NEEDED' } | { is: 'SENT_BACK'; note: string | null }> => {
    const org = await lockApprovals(tx, orgId);
    if (!needsApproval(org.scope, ask.kind)) return { is: 'NOT_NEEDED' };
    // Two calls at the same moment make one request.
    await lockThing(tx, ask);
    if (await tx.filingApproval.count({ where: { ...sameThing(orgId, ask), status: 'USED', updatedAt: { gte: refusedAt } } }) > 0) return { is: 'NOT_NEEDED' };
    const last = await tx.filingApproval.findFirst({ where: { ...sameThing(orgId, ask), ...counts(org), status: { in: ['REQUESTED', 'APPROVED', 'RETURNED', 'USED'] } }, orderBy: { requestedAt: 'desc' } });
    // Another reason for a second filing is something new to look at.
    const sameReason = !ask.duplicateReason || ask.duplicateReason === last?.duplicateReason;
    if (last && last.contentHash === now.contentHash && allKnown(now.warnings.map((w) => w.key), keysOf(last.warnings))) {
      if (last.status === 'REQUESTED' && sameReason) return { is: 'WAITING' };
      if (last.status === 'RETURNED' && sameReason && !ask.sendAs?.ask) return { is: 'SENT_BACK', note: last.note };
      if (last.status === 'APPROVED' && last.approverId && await rightOf(tx, orgId, { id: last.approverId })) return { is: 'APPROVED' };
    }
    const row = await rowOf(tx, orgId, ask, now);
    await tx.filingApproval.updateMany({ where: { ...sameThing(orgId, ask), ...live }, data: { status: 'CANCELLED', endedWhy: `${row.requestedByName} asked again.` } });
    const { id } = await tx.filingApproval.create({ data: { ...row, kind: 'REQUESTED', status: 'REQUESTED' } });
    await tx.auditLog.create({ data: { orgId, userId: ask.userId, ...(ask.sendAs?.by === 'API' ? { via: 'API', apiKeyId: ask.sendAs.apiKeyId ?? null } : { via: 'APP' }), action: 'approvals.requested', entityType: ask.kind, entityId: ask.recordId, newValue: { approvalId: id, action: ask.action, contentHash: row.contentHash, by: ask.sendAs?.by } } });
    publish = await tellApprovers(tx, orgId, ask, 'approval_needed', (what) => ({ title: `${what} needs your approval`, message: `${row.requestedByName} asked for approval to ${WHAT[ask.action].todo}.` })) ?? publish;
    return { is: 'WAITING' };
  });
  publish();
  return outcome;
}

/**
 * The reason typed when approval was asked for, so nobody types it again at the
 * send. Only when the approver saw each of these other filings. In the send's
 * transaction; a reason typed now comes first.
 */
export async function approvedReason(tx: Prisma.TransactionClient, thing: { orgId: string; kind: ApprovalEntity; recordId: string; action: ApprovalAction }, others: Array<{ id: string }>, earlierSendUnknown: boolean): Promise<string | undefined> {
  if (others.length === 0 && !earlierSendUnknown) return undefined;
  const org = await lockApprovals(tx, thing.orgId);
  if (!needsApproval(org.scope, thing.kind)) return undefined;
  const approval = await tx.filingApproval.findFirst({
    where: { orgId: thing.orgId, entityType: thing.kind, entityId: thing.recordId, action: thing.action, status: 'APPROVED', ...counts(org) }, select: { warnings: true, duplicateReason: true },
  });
  const seen = approval ? keysOf(approval.warnings) : [];
  const asked = [...others.map(({ id }) => sameBillKey(id)), ...(earlierSendUnknown ? [EARLIER_SEND] : [])];
  return approval?.duplicateReason && asked.every((key) => seen.includes(key)) ? approval.duplicateReason : undefined;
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
