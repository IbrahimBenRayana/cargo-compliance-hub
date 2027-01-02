/**
 * CBP's answers from the Document Image System (docs/specs/dis.md, "How CBP
 * answers"), applied to the submission they are about.
 *
 *   validation   by MessageID, which is our correlation tag: received, or refused
 *   review       by DocumentID; when several carried it (a replacement), by the
 *                file name too, and when that does not settle it our staff read it
 *
 * They can come twice, late, or the review first. A review outranks a
 * validation, "under review" never replaces a decision, and a review never
 * replaces one that CBP wrote after it.
 */
import type { CbpTransmission, Prisma } from '@prisma/client';
import { disLabel, DisReadError, readDisAnswer, type DisAnswer } from '../../abi-engine/dis/index.js';
import { prisma } from '../../config/database.js';
import { ANSWERED_AFTER_ALL } from '../cbp/airAmsVerdicts.js';
import { DIS_APPLICATION, NotYetError, type InboundMatch, type InboundRow } from '../cbp/dispatcher.js';
import { canonicaliseEntryNumber } from '../abiDocumentMapper.js';
import { notifyIn } from '../notifications.js';

export const DIS_ENTITY = 'dis_submission';

/** CBP has this send, or may have it: also what our staff did not find there and CBP answered after all. */
export const reachedCbp = (s: { status: string; lastError: string | null }): boolean =>
  s.status !== 'FAILED' && (s.status !== 'NOT_RECEIVED' || s.lastError === ANSWERED_AFTER_ALL);

function read(text: string): DisAnswer | null {
  try {
    return readDisAnswer(text);
  } catch (err) {
    if (err instanceof DisReadError) return null;
    throw err;
  }
}

/** Everything in this queue is DIS, also what we cannot read. */
export function disEnvelopeKeys(lines: string[], text?: string): { application: string; userDataTag?: string } {
  const answer = read(text ?? lines.join('\n'));
  // As long as the column; ours are 21.
  const userDataTag = answer?.kind === 'validation' && answer.messageId.length <= 21 ? answer.messageId : undefined;
  return { application: DIS_APPLICATION, userDataTag };
}

const DECIDED = ['ACCEPTED', 'REJECTED'];
const DAY = 86_400_000;

/** What the answer makes of the submission, and of its send. Null: it says neither yes nor no. */
function verdictOf(answer: DisAnswer): { state: string; send: 'ACCEPTED' | 'REJECTED'; texts: string[] } | null {
  if (answer.kind === 'review') {
    // Whatever the review says, CBP has the document, so the send itself went well.
    return answer.status === 'UNKNOWN' ? null : { state: answer.status, send: 'ACCEPTED', texts: [answer.reason, answer.comment].filter((t) => t !== undefined) };
  }
  // One document per message, so either level speaks for it.
  const levels = [answer, ...answer.documents];
  const texts = [...new Set(levels.flatMap((l) => l.texts))];
  if (levels.some((l) => l.status === 'FAILED')) return { state: 'REFUSED', send: 'REJECTED', texts };
  return levels.every((l) => l.status === 'PASSED') ? { state: 'RECEIVED', send: 'ACCEPTED', texts } : null;
}

/** Whether CBP said the opposite about this send before. */
async function saidOtherwise(db: Prisma.TransactionClient, sendId: string, now: 'ACCEPTED' | 'REJECTED'): Promise<boolean> {
  const before = await db.cbpInboundMessage.findMany({ where: { transmissionId: sendId, application: DIS_APPLICATION }, select: { parsed: true } });
  return before.some(({ parsed }) => {
    const verdict = (parsed as { verdict?: string } | null)?.verdict;
    return !!verdict && verdict !== 'UNCLEAR' && (verdict === 'REFUSED') !== (now === 'REJECTED');
  });
}

async function findSend(db: Prisma.TransactionClient, environment: string, answer: DisAnswer): Promise<CbpTransmission | null> {
  const ours = { environment, application: DIS_APPLICATION, entityType: DIS_ENTITY, status: { not: 'FAILED' } };
  if (answer.kind === 'validation') return db.cbpTransmission.findFirst({ where: { ...ours, userDataTag: answer.messageId } });
  const carried = await db.disSubmission.findMany({ where: { disDocumentId: answer.documentId }, select: { id: true, fileName: true, action: true } });
  const sends = await db.cbpTransmission.findMany({ where: { ...ours, entityId: { in: carried.map((s) => s.id) } } });
  if (sends.length <= 1) return sends[0] ?? null;
  // A withdrawal has the name of the file it takes back, and nothing to review.
  const meant = new Set(carried.filter((s) => s.action !== 'DELETE' && s.fileName === answer.fileName).map((s) => s.id));
  const [send, ...others] = sends.filter((s) => meant.has(s.entityId!));
  return send && others.length === 0 ? send : null;
}

/** Something the broker has to act on. Not for a certification test. */
async function tellBroker(db: Prisma.TransactionClient, id: string, state: 'REFUSED' | 'REJECTED', texts: string[]): Promise<() => void> {
  const sent = await db.disSubmission.findUniqueOrThrow({ where: { id }, include: { abiDocument: { select: { entryNumber: true } } } });
  if (!sent.abiDocumentId || sent.certTest) return () => {};
  const entry = sent.abiDocument?.entryNumber;
  return notifyIn(db, {
    kind: 'entry_cbp_notice', audience: { orgId: sent.orgId, roles: ['OPERATOR'] },
    title: `CBP ${state === 'REFUSED' ? 'refused' : 'rejected'} a document${entry ? ` of entry ${canonicaliseEntryNumber(entry)}` : ''}`,
    message: `${disLabel(sent.label)?.name ?? sent.label}: ${texts.join('. ') || 'CBP gave no reason'}. ${state === 'REFUSED' ? 'Correct it and send it again.' : 'Send a better copy.'}`,
    linkUrl: `/abi-documents/${sent.abiDocumentId}`, abiDocumentId: sent.abiDocumentId, dedupeKey: `dis:${id}:${state}`,
  });
}

export async function disHandler(row: InboundRow): Promise<InboundMatch | null> {
  const answer = read(row.lines.join('\n'));
  if (!answer) return null; // staff are told of what matches nothing
  let tell = () => {};
  const match = await prisma.$transaction(async (db) => {
    const found = await findSend(db, row.environment, answer);
    if (!found?.entityId) return null;
    // The send, and our staff settling it, wait here until this is done.
    await db.$queryRaw`SELECT id FROM cbp_transmissions WHERE id = ${found.id}::uuid FOR UPDATE`;
    const send = await db.cbpTransmission.findUniqueOrThrow({ where: { id: found.id } });
    if (send.status === 'QUEUED') throw new NotYetError('The document is still being sent; this answer waits until that is settled');
    if (send.status === 'FAILED') return null;

    const verdict = verdictOf(answer);
    const at = row.receivedAt ?? new Date();
    const apply = async (id: string, v: NonNullable<typeof verdict>) => {
      const review = answer.kind === 'review';
      // A clock that is far ahead would shut out every later review.
      const wrote = answer.sentAt && answer.sentAt.getTime() < at.getTime() + DAY ? answer.sentAt : undefined;
      const { count } = await db.disSubmission.updateMany({
        where: {
          id, state: review ? (v.state === 'UNDER_REVIEW' ? { notIn: DECIDED } : undefined) : 'WAITING',
          ...(review && wrote && { OR: [{ reviewedAt: null }, { reviewedAt: { lte: wrote } }] }),
        },
        data: { state: v.state, cbpTexts: v.texts, ...(review ? { reviewedAt: wrote ?? at } : { validatedAt: at }) },
      });
      if (count > 0 && (v.state === 'REFUSED' || v.state === 'REJECTED')) tell = await tellBroker(db, id, v.state, v.texts);
    };
    if (send.status === 'NOT_RECEIVED') {
      // CBP answers what our staff found it did not have: they are alerted (unanswered.ts), and what it says of the document counts.
      await db.cbpTransmission.update({ where: { id: send.id }, data: { lastError: ANSWERED_AFTER_ALL } });
      if (verdict) await apply(found.entityId, verdict);
      return { entityType: 'cbp_transmission', entityId: send.id, transmissionId: send.id, parsed: { verdict: verdict?.state ?? 'UNCLEAR', texts: verdict?.texts ?? [] } };
    }
    // Neither yes nor no, or CBP contradicting itself about the send, is for our staff to read (UNCLEAR in unanswered.ts).
    // A clear answer settles one that was only unclear.
    const contradicts = verdict !== null && (['ACCEPTED', 'REJECTED'].includes(send.status) ? send.status !== verdict.send : send.status === 'CONDITIONAL' && await saidOtherwise(db, send.id, verdict.send));
    if (!verdict || contradicts) {
      await db.cbpTransmission.updateMany({ where: { id: send.id }, data: { status: 'CONDITIONAL', respondedAt: send.respondedAt ?? at } });
    } else {
      await db.cbpTransmission.updateMany({ where: { id: send.id, status: { in: ['SENT', 'UNKNOWN', 'CONDITIONAL'] } }, data: { status: verdict.send, respondedAt: at, lastError: null } });
    }
    if (verdict) await apply(found.entityId, verdict);
    return { entityType: DIS_ENTITY, entityId: found.entityId, transmissionId: send.id, parsed: { verdict: verdict?.state ?? 'UNCLEAR', texts: verdict?.texts ?? [] } };
  });
  tell();
  return match;
}
