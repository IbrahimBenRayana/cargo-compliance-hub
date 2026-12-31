/**
 * What approvers do with a request, and the queue (docs/specs/filing-approval.md,
 * rules 8 to 10). An approval is of the content the request holds; the send
 * compares it with what is about to go (gate.ts).
 */
import type { FilingApproval, Prisma } from '@prisma/client';
import { prisma } from '../../config/database.js';
import { notifyIn } from '../notifications.js';
import { counts, lockApprovals, lockThing, nameOf, rightOf } from './gate.js';
import { changedSince, notWhatIsShown, recordsOf, WHAT, type About } from './records.js';
import { needsApproval, type ApprovalEntity } from './rule.js';
import { record, refuse, type By } from './team.js';

type Tx = Prisma.TransactionClient;

/** Locks the request as a send and another approver do, so only one of them decides. */
async function open(tx: Tx, orgId: string, id: string, userId: string) {
  const org = await lockApprovals(tx, orgId);
  const right = await rightOf(tx, orgId, { userId });
  if (!right) return refuse(403, 'NOT_AN_APPROVER', 'You cannot approve filings. A licence holder can name you.');
  const asked = await tx.filingApproval.findFirst({ where: { id, orgId } });
  if (!asked) return refuse(404, 'NOT_FOUND', 'Request not found.');
  await lockThing(tx, { kind: asked.entityType, recordId: asked.entityId, action: asked.action });
  const row = await tx.filingApproval.findFirst({ where: { id, ...counts(org) } });
  if (!row || !needsApproval(org.scope, row.entityType as ApprovalEntity)) return refuse(409, 'ALREADY_DECIDED', 'What needs approval was changed since, so this request no longer counts.');
  const about = (await recordsOf(tx, [row])).get(row.entityId);
  if (!about) return refuse(404, 'NOT_FOUND', 'This filing was deleted.');
  return { row, right, about, name: await nameOf(tx, userId) };
}
const decided = () => refuse(409, 'ALREADY_DECIDED', 'This was already decided, or it changed. Reload the page.');

/** Sent to whoever asked, unless they decided it themselves. */
async function tellRequester(tx: Tx, row: FilingApproval, about: About, by: By, notice: { kind: 'approval_given' | 'approval_returned'; title: string; message: string }): Promise<() => void> {
  // Only while they are still on this team: it says what the filing is.
  const asker = row.requestedById && row.requestedById !== by.userId && await tx.user.findFirst({ where: { id: row.requestedById, orgId: row.orgId, isActive: true }, select: { id: true } });
  if (!asker) return () => {};
  return notifyIn(tx, {
    ...notice, audience: { orgId: row.orgId, userIds: [asker.id] }, linkUrl: about.linkUrl,
    ...(row.entityType === 'filing' && { filingId: row.entityId }), ...(row.entityType === 'abi_document' && { abiDocumentId: row.entityId }),
  });
}

/** Sends nothing: whoever prepared it sends it, or the approver does. */
export async function approve(orgId: string, by: By, id: string, /** What the page shows. */ opened?: unknown): Promise<void> {
  const publish = await prisma.$transaction(async (tx) => {
    const { row, right, about, name } = await open(tx, orgId, id, by.userId);
    if (await notWhatIsShown(tx, row, opened)) refuse(409, 'STALE_VERSION', 'Not approved. This was changed somewhere else after you opened it. Read it again, then decide.');
    if (row.status === 'REQUESTED' && await changedSince(tx, row)) refuse(409, 'CHANGED_SINCE', 'This was changed after approval was asked for. It has to be asked for again.');
    const { count } = await tx.filingApproval.updateMany({
      where: { id, status: 'REQUESTED' }, data: { status: 'APPROVED', decidedById: by.userId, decidedByName: name, decidedAt: new Date(), approverId: right.id },
    });
    if (count === 0) decided();
    await record(tx, orgId, by, 'approvals.approved', { type: row.entityType, id: row.entityId }, null, { approvalId: id, action: row.action, contentHash: row.contentHash });
    return tellRequester(tx, row, about, by, { kind: 'approval_given', title: `${WHAT[row.action].of(about.label)} is approved`, message: `${name} approved it. It can go to CBP now, as long as nothing in it changes.` });
  });
  publish();
}

/** Also takes back an approval nobody has used yet. */
export async function sendBack(orgId: string, by: By, id: string, note: string): Promise<void> {
  if (note.trim().length < 5) refuse(400, 'NOTE_NEEDED', 'Say in a few words what has to change.');
  const publish = await prisma.$transaction(async (tx) => {
    const { row, about, name } = await open(tx, orgId, id, by.userId);
    const { count } = await tx.filingApproval.updateMany({
      where: { id, status: { in: ['REQUESTED', 'APPROVED'] } }, data: { status: 'RETURNED', decidedById: by.userId, decidedByName: name, decidedAt: new Date(), note },
    });
    if (count === 0) decided();
    await record(tx, orgId, by, 'approvals.returned', { type: row.entityType, id: row.entityId }, null, { approvalId: id, action: row.action, note });
    return tellRequester(tx, row, about, by, { kind: 'approval_returned', title: `${WHAT[row.action].of(about.label)} was sent back to you`, message: `${name}: ${note}` });
  });
  publish();
}

/** No longer wanted: by the person who asked, or an approver. Nothing else takes a request that is never sent out of the queue. */
export async function withdraw(orgId: string, by: By, id: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await lockApprovals(tx, orgId);
    const asked = await tx.filingApproval.findFirst({ where: { id, orgId } });
    if (!asked) return refuse(404, 'NOT_FOUND', 'Request not found.');
    if (asked.requestedById !== by.userId && !await rightOf(tx, orgId, { userId: by.userId })) refuse(403, 'NOT_YOURS', 'Only the person who asked or an approver can withdraw this.');
    await lockThing(tx, { kind: asked.entityType, recordId: asked.entityId, action: asked.action });
    const { count } = await tx.filingApproval.updateMany({ where: { id, status: { in: ['REQUESTED', 'APPROVED', 'RETURNED'] } }, data: { status: 'CANCELLED', endedWhy: `Withdrawn by ${await nameOf(tx, by.userId)}.` } });
    if (count === 0) decided();
    await record(tx, orgId, by, 'approvals.withdrawn', { type: asked.entityType, id: asked.entityId }, null, { approvalId: id, action: asked.action, was: asked.status });
  });
}

/** An emergency send stays in the queue until somebody who may approve, other than the sender, has looked at it. */
export async function review(orgId: string, by: By, id: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await lockApprovals(tx, orgId);
    if (!await rightOf(tx, orgId, { userId: by.userId })) refuse(403, 'NOT_AN_APPROVER', 'You cannot approve filings. A licence holder can name you.');
    const row = await tx.filingApproval.findFirst({ where: { id, orgId, kind: 'EMERGENCY' } });
    if (!row) return refuse(404, 'NOT_FOUND', 'Emergency send not found.');
    if (row.requestedById === by.userId) refuse(403, 'OWN_EMERGENCY', 'Somebody else has to review what you sent.');
    const { count } = await tx.filingApproval.updateMany({ where: { id, reviewedAt: null }, data: { reviewedById: by.userId, reviewedByName: await nameOf(tx, by.userId), reviewedAt: new Date() } });
    if (count === 0) refuse(409, 'ALREADY_DECIDED', 'This was already reviewed.');
    await record(tx, orgId, by, 'approvals.emergency_reviewed', { type: row.entityType, id: row.entityId }, null, { approvalId: id });
  });
}

const brief = ({ id, entityType, entityId, action, kind, status, requestedById, requestedByName, requestedAt, decidedByName, decidedAt, note, reviewedByName, reviewedAt, endedWhy }: Omit<FilingApproval, 'content'>) =>
  ({ id, entityType, entityId, action, kind, status, requestedById, requestedByName, requestedAt, decidedByName, decidedAt, note, reviewedByName, reviewedAt, endedWhy });

const LISTED = 200;

/** How the message of each send ended: it can have never left. */
async function outcomes(rows: Array<{ id: string; status: string }>): Promise<Map<string, string>> {
  const ids = rows.filter((r) => r.status === 'USED').map((r) => r.id);
  if (ids.length === 0) return new Map();
  return new Map((await prisma.cbpTransmission.findMany({ where: { approvalId: { in: ids } }, select: { approvalId: true, status: true } })).map((t) => [t.approvalId!, t.status]));
}

/** Waiting, approved but not sent, sent back, and emergency sends to review. Newest first, so a long tail never hides a new one. */
export async function readQueue(orgId: string) {
  const [org] = await prisma.$queryRaw<Array<{ since: Date | null }>>`SELECT approval_scope_since AS since FROM organizations WHERE id = ${orgId}::uuid`;
  // Only the last word on a record: one that was sent since it was sent back is done.
  const last = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM (
      SELECT DISTINCT ON (entity_type, entity_id, action) id, status, requested_at FROM filing_approvals
      WHERE org_id = ${orgId}::uuid AND requested_at >= ${org?.since ?? new Date(0)}
      ORDER BY entity_type, entity_id, action, requested_at DESC
    ) latest WHERE status IN ('REQUESTED', 'APPROVED', 'RETURNED') ORDER BY requested_at DESC LIMIT ${LISTED}`;
  const [asked, emergencies] = await Promise.all([
    prisma.filingApproval.findMany({ where: { id: { in: last.map((r) => r.id) } }, omit: { content: true } }),
    prisma.filingApproval.findMany({ where: { orgId, kind: 'EMERGENCY', reviewedAt: null }, omit: { content: true }, orderBy: { requestedAt: 'desc' }, take: LISTED }),
  ]);
  const rows = [...asked, ...emergencies].sort((a, b) => b.requestedAt.getTime() - a.requestedAt.getTime());
  const sent = await outcomes(rows);
  const about = await recordsOf(prisma, rows);
  // A deleted draft has nothing left to approve; what was sent stays.
  const data = await Promise.all(rows.filter((r) => about.has(r.entityId) || r.kind === 'EMERGENCY').map(async (r) => ({ ...brief(r), problem: await problemOf(r), label: about.get(r.entityId)?.label ?? 'Deleted filing', importer: about.get(r.entityId)?.importer ?? null, linkUrl: about.get(r.entityId)?.linkUrl ?? null, outcome: sent.get(r.id) ?? null })));
  return { data, more: last.length === LISTED || emergencies.length === LISTED };
}

/** With what was approved, for people to read. */
export async function readRequest(orgId: string, id: string) {
  const row = await prisma.filingApproval.findFirst({ where: { id, orgId } });
  if (!row) return null;
  const about = (await recordsOf(prisma, [row])).get(row.entityId);
  return { ...brief(row), label: about?.label ?? 'Deleted filing', linkUrl: about?.linkUrl ?? null, outcome: (await outcomes([row])).get(row.id) ?? null, content: row.content, warnings: row.warnings, duplicateReason: row.duplicateReason };
}

/** Why a request or an approval on the page no longer counts, as far as people can see it. The send decides. */
async function problemOf(row: Omit<FilingApproval, 'content'>): Promise<'CHANGED' | 'APPROVER_GONE' | null> {
  if (row.status !== 'REQUESTED' && row.status !== 'APPROVED') return null;
  if (row.status === 'APPROVED' && !(row.approverId && await rightOf(prisma, row.orgId, { id: row.approverId }))) return 'APPROVER_GONE';
  return await changedSince(prisma, await prisma.filingApproval.findUniqueOrThrow({ where: { id: row.id } })) ? 'CHANGED' : null;
}

/** What the page itself does not show: a correction not saved yet, next to what CBP holds, the reason of an air amendment, an event. */
function proposedIn(content: unknown) {
  const { edits, filing, amendment, event, document, entryId } = content as { entryId?: string; document?: Record<string, unknown>; edits?: Record<string, unknown>; filing?: Record<string, unknown>; amendment?: { code: string }; event?: { action: string; occurredAt: string } };
  return {
    ...(edits && { edits, held: Object.fromEntries(['filingType', ...Object.keys(edits)].map((key) => [key, filing?.[key] ?? null])) }),
    ...(amendment && { amendment: amendment.code }),
    ...(document && { document: { ...document, entryId } }),
    ...(event && { event: { action: event.action, occurredAt: event.occurredAt } }),
  };
}

/** What was asked for and decided on one record, newest first; for an in-bond also on its events, for an entry also on its documents. */
export async function readHistory(orgId: string, entityId: string) {
  const events = await prisma.inbondEvent.findMany({ where: { filingId: entityId, filing: { orgId } }, select: { id: true } });
  const rows = await prisma.filingApproval.findMany({ where: { orgId, OR: [{ entityId: { in: [entityId, ...events.map((e) => e.id)] } }, { entityType: 'document', content: { path: ['entryId'], equals: entityId } }] }, omit: { content: true }, orderBy: { requestedAt: 'desc' }, take: 50 });
  const sent = await outcomes(rows);
  // Only of those somebody can still act on: the copies are large.
  const open = rows.filter((r) => ['REQUESTED', 'APPROVED', 'RETURNED'].includes(r.status) || (r.kind === 'EMERGENCY' && !r.reviewedAt));
  const proposed = new Map((await prisma.filingApproval.findMany({ where: { id: { in: open.map((r) => r.id) } }, select: { id: true, content: true } })).map((r) => [r.id, proposedIn(r.content)]));
  return Promise.all(rows.map(async (r) => ({
    ...brief(r), warnings: (r.warnings as unknown as Array<{ message: string }>).map((w) => w.message), duplicateReason: r.duplicateReason,
    outcome: sent.get(r.id) ?? null, problem: await problemOf(r), proposed: proposed.get(r.id) ?? null,
  })));
}
