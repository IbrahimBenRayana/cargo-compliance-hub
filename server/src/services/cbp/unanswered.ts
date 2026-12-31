/**
 * Sends to CBP somebody has to know about (BUG-022):
 *
 *   ANSWER    sent, and no answer after NO_ANSWER_MINUTES
 *   RELEASE   the entry summary was accepted, but its cargo release never answered
 *   UNKNOWN   CBP may or may not have received it: told at once
 *   NOT_SENT  it never left, so it can be sent again
 *   NOT_RECEIVED  our staff found that CBP does not have it (resolveSend.ts), so it can be sent again
 *   LATE      CBP has one of those after all: only staff are told
 *   UNCLEAR   CBP answered with neither yes nor no: only staff are told
 *
 * Staff get one email per batch, then the organization is told in the app and
 * by email. What each was told is kept on the row, so a failed alert is tried
 * again and nobody hears twice. Every send is checked again right before its
 * notice. The status is left alone: a late answer still applies.
 *
 * Silence only counts once CBP's answers were read. While they cannot be, or
 * when an answer is stored but was not applied, only staff are told.
 */
import type { CbpTransmission, Prisma } from '@prisma/client';
import { STANDARD_MESSAGE_IDENTIFIERS } from '../../abi-engine/airAms/codec.js';
import { prisma } from '../../config/database.js';
import { env } from '../../config/env.js';
import logger from '../../config/logger.js';
import { escapeHtml, sendMail } from '../email.js';
import { DIS_ENTITY } from '../dis/answers.js';
import { notifyOrThrow } from '../notifications.js';
import { AIR_ENTITY, AIR_UNREADABLE, ANSWERED_AFTER_ALL } from './airAmsVerdicts.js';
import { DIS_APPLICATION, scopeWhere, type DispatchScope } from './dispatcher.js';
import { isChange } from './latestSend.js';
import { SEND_INTERRUPTED } from './stuckSends.js';

export const NO_ANSWER_MINUTES = 20;
const PAGE = 200;
/** How long an answer we cannot place holds back the customer's notice: it may be somebody else's. */
const UNPLACED_HOURS = 2;

/** What CBP answers each send with. */
export const ANSWERED_BY: Record<string, string[]> = { SF: ['SN'], AE: ['AX'], HP: ['SX'], SE: ['SX'], QP: ['QT'], WP: ['WT'], CQ: ['C1'], FSQ: ['FSC', 'FER'], [DIS_APPLICATION]: [DIS_APPLICATION] };

/** The notices that could be about a send whose CBP number we never learned. */
const NOTICES: Record<string, string[]> = { SF: ['SA'], QP: ['NS'], WP: ['NS'] };

/** What a stored message that belongs to nothing yet has to be to be about this send. */
export function couldBeAbout(tx: CbpTransmission): (application: string | null) => boolean {
  const numbered = tx.entryNumber ?? tx.isfTransactionNumber ?? tx.inbondNumber ?? tx.awbKey;
  const kinds = [...(ANSWERED_BY[tx.application] ?? []), ...(isAir(tx) ? ['FER', AIR_UNREADABLE] : []), ...(numbered ? [] : NOTICES[tx.application] ?? [])];
  // Without an application it is too garbled to say; in the air queue that is AIR_UNREADABLE.
  return (application) => (application ? kinds.includes(application.trim()) : queueOf(tx) === 'abi');
}

const AIR_MESSAGES: string[] = [...STANDARD_MESSAGE_IDENTIFIERS];
/** Of the air messages CBP always answers only a question; the rest only when something is wrong (abi-engine/airAms/status.ts). */
const SILENT_WHEN_GOOD = AIR_MESSAGES.filter((m) => m !== 'FSQ');

export function isOverdue(t: { status: string; sentAt: Date | string | null; application?: string }, now: Date = new Date()): boolean {
  if (t.status !== 'SENT' || !t.sentAt || SILENT_WHEN_GOOD.includes(t.application ?? '')) return false;
  return now.getTime() - new Date(t.sentAt).getTime() > NO_ANSWER_MINUTES * 60_000;
}

type Reason = 'ANSWER' | 'RELEASE' | 'UNKNOWN' | 'NOT_SENT' | 'NOT_RECEIVED' | 'LATE' | 'UNCLEAR';
/** The customer can do nothing with these. */
type StaffOnly = 'LATE' | 'UNCLEAR';
const forStaffOnly = (reason: Reason): reason is StaffOnly => reason === 'LATE' || reason === 'UNCLEAR';
/** Good news for the customer: staff hear it only when customers do not. */
const CAN_SEND_AGAIN: Reason[] = ['NOT_SENT', 'NOT_RECEIVED'];
interface Alert { reason: Reason; tx: CbpTransmission }
/** Which queues were read to their end. One that is not named was not. */
export type AnswersRead = { abi: boolean; air: boolean; dis?: boolean };

export async function flagUnansweredTransmissions(read: AnswersRead, now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - NO_ANSWER_MINUTES * 60_000);
  let flagged = 0;
  // UNCLEAR before LATE: one that is both is told once.
  for (const reason of ['UNCLEAR', 'LATE', 'UNKNOWN', 'NOT_SENT', 'NOT_RECEIVED', 'ANSWER', 'RELEASE'] as const) {
    for (let after: string | null = null; ;) {
      const ids: string[] = reason === 'RELEASE' ? await releaseIds(cutoff, after) : await idsWhere(whereOf(reason, cutoff), after);
      const rows = await prisma.cbpTransmission.findMany({ where: { id: { in: ids } } });
      flagged += await tell(rows.map((tx) => ({ tx, reason })), read, cutoff, now);
      if (ids.length < PAGE) break;
      after = ids[ids.length - 1];
    }
  }
  return flagged;
}

function whereOf(reason: Exclude<Reason, 'RELEASE'>, cutoff: Date): Prisma.CbpTransmissionWhereInput {
  const orgId = { not: null };
  if (reason === 'UNKNOWN') return { orgId, status: 'UNKNOWN', alertedFor: null };
  // Called unknown first, then the server that sent it reported that it never left.
  if (reason === 'NOT_SENT') return { orgId, status: 'FAILED', OR: [{ lastError: SEND_INTERRUPTED, alertedFor: null }, { alertedFor: 'UNKNOWN' }] };
  // Matched to the send itself, not its record: it came after our staff had decided.
  const answered: Prisma.CbpTransmissionWhereInput = { OR: [{ inbound: { some: { matchedEntityType: 'cbp_transmission' } } }, { lastError: ANSWERED_AFTER_ALL }] };
  const notYet = (...told: Reason[]): Prisma.CbpTransmissionWhereInput => ({ OR: [{ alertedFor: null }, { alertedFor: { notIn: told } }] });
  if (reason === 'NOT_RECEIVED') return { orgId, status: 'NOT_RECEIVED', AND: [{ inbound: { none: { matchedEntityType: 'cbp_transmission' } } }, { OR: [{ lastError: null }, { lastError: { not: ANSWERED_AFTER_ALL } }] }, notYet('NOT_RECEIVED', 'LATE')] };
  if (reason === 'LATE') return { orgId, OR: [{ status: 'NOT_RECEIVED', AND: [answered, notYet('LATE')] }, { status: { in: ['ACCEPTED', 'CONDITIONAL'] }, alertedFor: 'NOT_SENT' }] };
  // Air has warnings instead, and sends from before protocol 2 are history.
  if (reason === 'UNCLEAR') return { orgId, status: 'CONDITIONAL', sendProtocol: 2, application: { notIn: AIR_MESSAGES }, ...notYet('UNCLEAR') };
  // Called unknown or not sent first, and CBP turned out to have it after all.
  return { orgId, status: 'SENT', sentAt: { lt: cutoff }, application: { notIn: SILENT_WHEN_GOOD }, OR: [{ alertedFor: null }, { alertedFor: { in: ['UNKNOWN', 'NOT_SENT'] } }] };
}

async function idsWhere(where: Prisma.CbpTransmissionWhereInput, after: string | null): Promise<string[]> {
  const rows = await prisma.cbpTransmission.findMany({ where: { AND: [where, after ? { id: { gt: after } } : {}] }, orderBy: { id: 'asc' }, take: PAGE, select: { id: true } });
  return rows.map((r) => r.id);
}

/** The accepted summaries whose entry still waits for a release. Versions sent before protocol 2 are left out. */
async function releaseIds(cutoff: Date, after: string | null, only: string | null = null): Promise<string[]> {
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT t.id FROM abi_documents d
    JOIN cbp_transmissions t ON t.entity_type = 'abi_document' AND t.entity_id = d.id AND t.id::text = d.accepted_version->>'transmissionId'
    WHERE d.cbp_state = 'ON_FILE' AND d.release_requested AND d.cargo_release_status IS NULL AND d.status <> 'CANCELLED' AND d.pending_action IS NULL
      AND t.org_id IS NOT NULL AND t.send_protocol = 2 AND t.created_at < ${cutoff} AND t.responded_at < ${cutoff}
      AND t.alerted_for IS DISTINCT FROM 'RELEASE'
      AND (${after}::uuid IS NULL OR t.id > ${after}::uuid) AND (${only}::uuid IS NULL OR t.id = ${only}::uuid)
    ORDER BY t.id LIMIT ${PAGE}`;
  return rows.map((r) => r.id);
}

/** Returns how many are done: everybody who should know was told. */
async function tell(alerts: Alert[], read: AnswersRead, cutoff: Date, now: Date): Promise<number> {
  if (alerts.length === 0) return 0;
  const silence = new Map<Alert, Silence>();
  for (const alert of alerts) await oneByOne(alert, async () => { silence.set(alert, await silenceOf(alert, read, now)); });

  const known = alerts.filter((a) => silence.has(a));
  const forStaff = known.filter(({ tx, reason }) => tx.staffAlertedFor !== reason && (!CAN_SEND_AGAIN.includes(reason) || !customersAreTold()));
  const staffKnow = forStaff.length === 0 || (await tellStaff(forStaff, silence).catch((err) => { logger.error({ err }, '[CBP] Could not email staff; will retry'); return false; }));

  let done = 0;
  for (const alert of known) {
    await oneByOne(alert, async () => {
      const waiting = !staffKnow && forStaff.includes(alert);
      if (customersAreTold() && !forStaffOnly(alert.reason) && silence.get(alert) !== 'UNAPPLIED' && alert.tx.entityType !== 'manifest_query') {
        if (silence.get(alert) === 'UNREAD') return;
        if (await stillTrue(alert, cutoff)) await tellCustomer({ tx: alert.tx, reason: alert.reason }, !waiting, now);
      }
      if (waiting) return;
      await mark('alerted_for', [alert]);
      done++;
    });
  }
  return done;
}

const customersAreTold = () => env.CBP_ALERT_CUSTOMERS === 'true';

/** One bad row must not keep the rest from being told. */
async function oneByOne({ tx, reason }: Alert, run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (err) {
    logger.error({ err, transmissionId: tx.id, reason }, '[CBP] Could not alert about a send; will retry');
  }
}

/** Not through Prisma: that would move updated_at, which says when the send itself last changed. */
async function mark(column: 'alerted_for' | 'staff_alerted_for', alerts: Alert[]): Promise<void> {
  const ids = alerts.map((a) => a.tx.id);
  if (column === 'alerted_for') await prisma.$executeRaw`UPDATE cbp_transmissions SET alerted_for = ${alerts[0].reason} WHERE id = ANY(${ids}::uuid[])`;
  else await prisma.$executeRaw`UPDATE cbp_transmissions SET staff_alerted_for = ${alerts[0].reason} WHERE id = ANY(${ids}::uuid[])`;
}

/** SILENT: CBP has not answered. UNREAD: it may have, in something not read or placed yet. UNAPPLIED: we hold an answer that did not settle this. */
type Silence = 'SILENT' | 'UNREAD' | 'UNAPPLIED';

/** Whether CBP wrote about a send after our staff found that it did not have it. */
export const answeredAfterAll = (t: { status: string; lastError: string | null; inbound: Array<{ matchedEntityType: string | null }> }): boolean =>
  t.status === 'NOT_RECEIVED' && (t.lastError === ANSWERED_AFTER_ALL || t.inbound.some((m) => m.matchedEntityType === 'cbp_transmission'));

/** Notices CBP sends on its own. They are linked to the latest send for the record, whatever that was. */
export const UNSOLICITED = ['SO', 'SA', 'NS', 'UC', 'FSN', 'FSI'];

export const isAir = (tx: { application: string }): boolean => AIR_MESSAGES.includes(tx.application);
/** Where the answer to a send arrives. */
export const queueOf = (tx: { application: string }): DispatchScope => (isAir(tx) ? 'air' : tx.application === DIS_APPLICATION ? 'dis' : 'abi');

async function silenceOf({ tx, reason }: Alert, read: AnswersRead, now: Date): Promise<Silence> {
  if (reason === 'NOT_SENT' || forStaffOnly(reason)) return 'SILENT';
  if (reason === 'NOT_RECEIVED') return (await mayHaveAnswered(tx, read, now)) ? 'UNREAD' : 'SILENT';
  if (await holdsAnswer({ tx, reason })) return 'UNAPPLIED';
  if (reason === 'UNKNOWN') return 'SILENT'; // told at once
  if (!read[queueOf(tx)]) return 'UNREAD';
  if (now.getTime() - tx.createdAt.getTime() > UNPLACED_HOURS * 3_600_000) return 'SILENT';
  return (await holdsUnplaced(tx, reason)) ? 'UNREAD' : 'SILENT';
}

/**
 * Before "you can send it again": CBP may have answered since our staff decided, in something not read or not handled yet.
 * Also when staff reviewed that message: what they found may be that it is the answer.
 */
async function mayHaveAnswered(tx: CbpTransmission, read: AnswersRead, now: Date): Promise<boolean> {
  if (!read[queueOf(tx)]) return true;
  if (now.getTime() - tx.updatedAt.getTime() > UNPLACED_HOURS * 3_600_000) return false;
  const rows = await prisma.cbpInboundMessage.findMany({
    where: {
      environment: tx.environment,
      AND: [scopeWhere(queueOf(tx)), { OR: [{ userDataTag: null }, { userDataTag: tx.userDataTag }] }],
      // Those from before were read by our staff when they decided, which is when this row last changed.
      OR: [{ dispatchedAt: null, receivedAt: { gte: tx.createdAt } }, { matchedEntityType: null, receivedAt: { gte: tx.updatedAt } }],
    },
    select: { application: true, dispatchedAt: true },
  });
  const about = couldBeAbout(tx);
  return rows.some((r) => !r.dispatchedAt || about(r.application));
}

/** An answer of the right kind that is not applied to anything, or one too garbled to say what it is (such as the refusal of a whole batch). */
async function holdsUnplaced(tx: CbpTransmission, reason: Reason): Promise<boolean> {
  const kinds = reason === 'RELEASE' ? ['SX', 'SO'] : ANSWERED_BY[tx.application] ?? [];
  const rows = await prisma.cbpInboundMessage.findMany({
    where: {
      environment: tx.environment,
      receivedAt: { gte: tx.createdAt },
      matchedEntityType: null,
      reviewedAt: null, // staff know what it is about
      OR: [{ application: { in: isAir(tx) ? [...kinds, AIR_UNREADABLE] : kinds } }, ...(queueOf(tx) === 'abi' ? [{ application: null }] : [])],
    },
    select: { userDataTag: true },
  });
  if (rows.length === 0) return false;
  // One that names another of our sends is not ours.
  const tags = rows.flatMap((r) => r.userDataTag ?? []);
  const others = new Set((await prisma.cbpTransmission.findMany({ where: { userDataTag: { in: tags } }, select: { userDataTag: true } })).map((t) => t.userDataTag));
  return rows.some((r) => !r.userDataTag || !others.has(r.userDataTag));
}

async function holdsAnswer({ tx, reason }: Alert): Promise<boolean> {
  if (reason === 'RELEASE') {
    return !!(await prisma.cbpInboundMessage.findFirst({
      where: { matchedEntityType: tx.entityType, matchedEntityId: tx.entityId, application: { in: ['SX', 'SO'] }, receivedAt: { gte: tx.createdAt } },
      select: { id: true },
    }));
  }
  const rows = await prisma.cbpInboundMessage.findMany({
    where: { OR: [{ transmissionId: tx.id }, { environment: tx.environment, userDataTag: tx.userDataTag }] },
    select: { application: true, userDataTag: true, transmissionId: true },
  });
  return rows.some((row) => {
    const application = (row.application ?? '').trim();
    // The release answer says nothing about the entry summary sent with it. One under our tag that is about something else needs a person.
    if (reason === 'ANSWER' && tx.application === 'AE' && application === 'SX') return row.transmissionId !== tx.id;
    return row.userDataTag === tx.userDataTag || !UNSOLICITED.includes(application);
  });
}

/** Things move on while others are being told: an answer lands, or the user sends again. */
async function stillTrue({ tx, reason }: Alert, cutoff: Date): Promise<boolean> {
  if (reason === 'RELEASE') return (await releaseIds(cutoff, null, tx.id)).length > 0;
  if (!(await prisma.cbpTransmission.findFirst({ where: { AND: [{ id: tx.id }, whereOf(reason, cutoff)] }, select: { id: true } }))) return false;
  if (reason === 'ANSWER' && tx.entityType === 'abi_document') return !(await prisma.abiDocument.findFirst({ where: { id: tx.entityId ?? '', status: 'CANCELLED' }, select: { id: true } }));
  if (reason === 'ANSWER' && tx.entityType === 'cargo_release') return !(await prisma.cargoRelease.findFirst({ where: { id: tx.entityId ?? '', status: 'CANCELLED' }, select: { id: true } }));
  if (!CAN_SEND_AGAIN.includes(reason)) return true;
  // An entry and the release before it are one filing to the customer.
  const release = tx.entityId && (tx.entityType === 'cargo_release' || tx.entityType === 'abi_document')
    ? await prisma.cargoRelease.findFirst({ where: tx.entityType === 'cargo_release' ? { id: tx.entityId } : { abiDocumentId: tx.entityId }, select: { id: true, abiDocumentId: true, cbpState: true } })
    : null;
  // CBP took another send of this release: there is nothing to send again.
  if (release && tx.entityType === 'cargo_release' && release.cbpState !== 'NOT_ON_FILE') return false;
  const same = release
    ? { OR: [{ entityType: 'cargo_release', entityId: release.id }, { entityType: 'abi_document', entityId: release.abiDocumentId }] }
    : { entityType: tx.entityType, entityId: tx.entityId };
  const newer = await prisma.cbpTransmission.findFirst({ where: { ...same, createdAt: { gt: tx.createdAt }, ...(tx.application !== 'FSQ' && { application: { not: 'FSQ' } }) }, select: { id: true } });
  return !newer && (await targetOf(tx)).exists;
}

const WHAT: Record<string, string> = {
  SF: 'ISF', AE: 'entry', HP: 'cargo release', SE: 'cargo release', QP: 'in-bond', WP: 'in-bond event',
  FRI: 'air waybill', FRC: 'air waybill change', FRX: 'air waybill cancellation', FSQ: 'air waybill status query', CQ: 'bill lookup', [DIS_APPLICATION]: 'document',
};

/** What was sent, and whether it was about something CBP already holds. */
export function whatOf(tx: CbpTransmission): { what: string; change: boolean } {
  const what = WHAT[tx.application] ?? 'filing';
  const change = isChange(tx);
  if (change && tx.action === 'R') return { what: `${what} change`, change };
  if (change && tx.action === 'D') return { what: `${what} cancellation`, change };
  return { what, change };
}

async function tellCustomer({ tx, reason }: { tx: CbpTransmission; reason: Exclude<Reason, StaffOnly> }, staffKnow: boolean, now: Date): Promise<void> {
  const { what, change } = whatOf(tx);
  const minutes = Math.round((now.getTime() - (tx.sentAt ?? tx.createdAt).getTime()) / 60_000);
  const support = staffKnow ? ' MyCargoLens support has been alerted.' : '';
  const words: Record<Exclude<Reason, StaffOnly>, { title: string; message: string }> = {
    ANSWER: (await holdsRelease(tx)) ? {
      title: 'No answer from CBP for your entry summary',
      message: `CBP answered the cargo release of the entry sent ${minutes} minutes ago, but not the entry summary. Do not send it again.${support}`,
    } : {
      title: `No answer from CBP for your ${what}`,
      message: `Sent under filer code ${tx.filerCode} ${minutes} minutes ago, and we have no answer from CBP that matches it. `
        + `If you file under your own filer code, check with your CBP client representative that our queue is approved for it.${support}`,
    },
    RELEASE: {
      title: 'No cargo release answer from CBP for your entry',
      message: `CBP accepted the entry summary, sent ${minutes} minutes ago, but we have no answer to the cargo release request.${support}`,
    },
    UNKNOWN: {
      title: `Delivery to CBP not confirmed for your ${what}`,
      message: `The connection failed while it was being sent, so CBP may or may not have it. Do not send it again.${support}`,
    },
    NOT_SENT: {
      title: `Your ${what} was not sent to CBP`,
      message: `The send was interrupted before it left. ${change ? 'What CBP already has is unchanged' : 'CBP did not receive it'}, and you can send it again.`,
    },
    NOT_RECEIVED: {
      title: `CBP did not receive your ${what}`,
      message: `We checked the send that was not confirmed. ${change ? 'What CBP already has is unchanged' : 'CBP does not have it'}, and you can send it again.`,
    },
  };
  const { exists: _exists, ...target } = await targetOf(tx);
  await notifyOrThrow({
    kind: 'cbp_no_answer',
    audience: { orgId: tx.orgId!, roles: ['OPERATOR'] },
    ...words[reason],
    ...target,
    // Without a suffix: the key of the alerts sent before the other reasons existed.
    dedupeKey: reason === 'ANSWER' ? `cbp-no-answer:${tx.id}` : `cbp-no-answer:${tx.id}:${reason}`,
  });
}

/** CBP answers an entry twice; whether we hold the one about its release. */
const holdsRelease = async (tx: CbpTransmission): Promise<boolean> => tx.application === 'AE'
  && !!(await prisma.cbpInboundMessage.findFirst({ where: { environment: tx.environment, transmissionId: tx.id, application: 'SX' }, select: { id: true } }));

/** Where the notice leads. A deleted draft leaves its transmissions behind, so the record may be gone. */
async function targetOf(tx: CbpTransmission): Promise<{ exists: boolean; linkUrl: string; filingId?: string; abiDocumentId?: string }> {
  const id = tx.entityId ?? '';
  const by = { where: { id }, select: { id: true } };
  switch (tx.entityType) {
    case 'filing':
      return (await prisma.filing.findUnique(by)) ? { exists: true, linkUrl: `/shipments/${id}`, filingId: id } : { exists: false, linkUrl: '/shipments' };
    case 'abi_document':
      return (await prisma.abiDocument.findUnique(by)) ? { exists: true, linkUrl: `/abi-documents/${id}`, abiDocumentId: id } : { exists: false, linkUrl: '/abi-documents' };
    case 'cargo_release': {
      const release = await prisma.cargoRelease.findUnique({ where: { id }, select: { abiDocumentId: true } });
      return release ? { exists: true, linkUrl: `/abi-documents/${release.abiDocumentId}`, abiDocumentId: release.abiDocumentId } : { exists: false, linkUrl: '/abi-documents' };
    }
    case 'inbond_filing':
      return (await prisma.inbondFiling.findUnique(by)) ? { exists: true, linkUrl: `/inbond/${id}` } : { exists: false, linkUrl: '/inbond' };
    case 'inbond_event': {
      const event = await prisma.inbondEvent.findUnique({ where: { id }, select: { filingId: true } });
      return event ? { exists: true, linkUrl: `/inbond/${event.filingId}` } : { exists: false, linkUrl: '/inbond' };
    }
    case DIS_ENTITY: {
      const document = await prisma.disSubmission.findUnique({ where: { id }, select: { abiDocumentId: true } });
      return document?.abiDocumentId ? { exists: true, linkUrl: `/abi-documents/${document.abiDocumentId}`, abiDocumentId: document.abiDocumentId } : { exists: true, linkUrl: '/' };
    }
    case AIR_ENTITY:
      return { exists: !!(await prisma.airHouseWaybill.findUnique(by)), linkUrl: '/air-manifest' };
    default:
      return { exists: true, linkUrl: '/' };
  }
}

const STAFF_WORDS: Record<Reason, string> = {
  ANSWER: 'no answer from CBP',
  RELEASE: 'entry summary accepted, no cargo release answer',
  UNKNOWN: 'delivery not confirmed, CBP may or may not have it. Do not send it again',
  NOT_SENT: 'interrupted before it left, can be sent again (the customer was not told)',
  NOT_RECEIVED: 'found not to be with CBP, can be sent again (the customer was not told)',
  LATE: 'marked as not received, but CBP has now answered it. Check for a double filing before anything is sent again. A cargo release that CBP accepted is on file now; nothing else was changed',
  UNCLEAR: 'CBP answered with neither yes nor no. Read its answer on the CBP traffic page',
};
const SILENCE_WORDS: Record<Silence, string> = {
  SILENT: '',
  UNREAD: " (we could not read or apply all of CBP's answers, so it may have answered; the customer is not told yet)",
  UNAPPLIED: ' (we hold a CBP message about it that did not settle it; the customer is not told)',
};

/** One email for the batch. False when it could not be sent. */
async function tellStaff(alerts: Alert[], silence: Map<Alert, Silence>): Promise<boolean> {
  const orgs = await prisma.organization.findMany({ where: { id: { in: alerts.map((a) => a.tx.orgId!) } }, select: { id: true, name: true } });
  const nameOf = new Map(orgs.map((o) => [o.id, o.name]));
  // CBP has them, though we said they never left.
  const notSent = alerts.filter((a) => a.tx.alertedFor === 'NOT_SENT').map((a) => a.tx.id);
  const toldTo = new Set((await prisma.notification.findMany({ where: { dedupeKey: { in: notSent.map((id) => `cbp-no-answer:${id}:NOT_SENT`) } }, select: { dedupeKey: true } })).map((n) => n.dedupeKey));
  const lines = alerts.map((alert) => {
    const { tx, reason } = alert;
    logger.error({ transmissionId: tx.id, orgId: tx.orgId, application: tx.application, action: tx.action, filerCode: tx.filerCode, reason, silence: silence.get(alert) }, '[CBP] A send to CBP needs attention');
    const words = tx.alertedFor !== 'NOT_SENT' ? STAFF_WORDS[reason]
      : `${reason === 'LATE' ? 'CBP has answered it' : STAFF_WORDS[reason]}. CBP has it, though we took it for not sent`
        + `${toldTo.has(`cbp-no-answer:${tx.id}:NOT_SENT`) ? ' and told the customer to send it again' : ''}. Check for a double filing`;
    return `${nameOf.get(tx.orgId!) ?? tx.orgId}: ${whatOf(tx).what}, ${words}${SILENCE_WORDS[silence.get(alert)!]}. `
      + `Filer ${tx.filerCode}, ${tx.environment}, started ${tx.createdAt.toISOString()}, transmission ${tx.id}`;
  });
  const sent = await sendMail({
    to: env.CHAT_SUPPORT_EMAIL,
    subject: `[CBP] ${alerts.length} ${alerts.length === 1 ? 'send needs' : 'sends need'} attention`,
    text: lines.join('\n'),
    html: `<ul>${lines.map((l) => `<li>${escapeHtml(l)}</li>`).join('')}</ul>`,
  });
  if (sent) await mark('staff_alerted_for', alerts);
  return sent;
}
