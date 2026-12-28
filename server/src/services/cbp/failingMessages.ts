/**
 * Tells staff about CBP messages we could not use.
 *
 * Those we stored but keep failing to handle: the dispatcher keeps
 * trying them; nothing else would tell anybody, since the send they answer
 * can already read as answered. And those that match no filing: they stand
 * in the unmatched list of the CBP traffic page until staff settle them
 * (reviewMessage.ts). Staff get one email per batch.
 */
import { prisma } from '../../config/database.js';
import { env } from '../../config/env.js';
import logger from '../../config/logger.js';
import { escapeHtml, sendMail } from '../email.js';

/** How long one fails before staff are told: a short database outage passes unnoticed. */
export const ALERT_AFTER_MS = 5 * 60_000;
const BATCH = 50;

/** Returns how many staff were told about. */
export async function alertFailingMessages(environment: string, now: Date = new Date()): Promise<number> {
  const failing = await prisma.cbpInboundMessage.findMany({
    where: { environment, dispatchedAt: null, failingSince: { lte: new Date(now.getTime() - ALERT_AFTER_MS) }, staffAlertedAt: null },
    orderBy: { receivedAt: 'asc' },
    select: { triedAt: true, id: true, application: true, receivedAt: true, failingSince: true, parseError: true },
  });
  // Failed again since, not once before a time in which nothing was tried.
  const rows = failing.filter((r) => r.triedAt!.getTime() - r.failingSince!.getTime() >= ALERT_AFTER_MS).slice(0, BATCH);
  if (rows.length === 0) return 0;
  const lines = rows.map((r) => {
    // The error can quote customer data, so it stays in the app and the log.
    logger.error({ messageId: r.id, application: r.application, environment, failingSince: r.failingSince, error: r.parseError }, '[CBP] A stored CBP message cannot be handled');
    return `${r.application ?? 'Unknown kind'}, received ${r.receivedAt.toISOString()}, failing since ${r.failingSince!.toISOString()}, ${environment}, message ${r.id}`;
  });
  const sent = await tellStaff(`${rows.length} ${rows.length === 1 ? 'message' : 'messages'} from CBP could not be applied`,
    'We received these messages from CBP but could not apply them, so the filings they are about may show an old status. We keep trying. The CBP traffic page shows the error.', lines);
  if (!sent) return 0;
  // One handled meanwhile may match nothing, which staff have not heard yet.
  await prisma.cbpInboundMessage.updateMany({ where: { id: { in: rows.map((r) => r.id) }, dispatchedAt: null }, data: { staffAlertedAt: now } });
  return rows.length;
}

/** Messages that match no filing, for staff to look at. */
export const UNMATCHED = { dispatchedAt: { not: null }, matchedEntityType: null, reviewedAt: null };
/** So the first run does not report everything from before it existed. */
const UNMATCHED_FOR_DAYS = 7;

/** Returns how many staff were told about. */
export async function alertUnmatchedMessages(environment: string, now: Date = new Date()): Promise<number> {
  const rows = await prisma.cbpInboundMessage.findMany({
    where: { ...UNMATCHED, environment, staffAlertedAt: null, dispatchedAt: { gte: new Date(now.getTime() - UNMATCHED_FOR_DAYS * 86_400_000) } },
    orderBy: [{ receivedAt: 'asc' }, { part: 'asc' }],
    take: BATCH,
    select: { id: true, application: true, receivedAt: true },
  });
  if (rows.length === 0) return 0;
  const lines = rows.map((r) => `${r.application ?? 'Unknown kind'}, received ${r.receivedAt.toISOString()}, ${environment}: ${env.FRONTEND_URL}/admin/cbp?message=${r.id}`);
  const sent = await tellStaff(`${rows.length} ${rows.length === 1 ? 'message from CBP matches' : 'messages from CBP match'} no filing`,
    `CBP sent these messages and we cannot tell which filing they are about, so no customer has seen them. Read each one and mark it as reviewed.`, lines);
  if (!sent) return 0;
  await prisma.cbpInboundMessage.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { staffAlertedAt: now } });
  return rows.length;
}

/** The bridge reads no more than this of one message (GET_BUFFER_BYTES in mqSession.js). */
const LARGEST_READ = 4 * 1024 * 1024;
function originalOf(size: number | null): string {
  if (size === null) return 'not kept yet';
  return size >= LARGEST_READ ? 'cut at 4 MB' : 'kept';
}

/** Messages MQ could not read, or that we could only store with a character replaced. Returns how many staff were told about. */
export async function alertUnreadableMessages(environment: string, now: Date = new Date()): Promise<number> {
  const rows = await prisma.$queryRaw<Array<{ id: string; mqMessageId: string; reasonCode: number | null; ccsid: number | null; firstSeenAt: Date; size: number | null }>>`
    SELECT id, mq_message_id AS "mqMessageId", reason_code AS "reasonCode", ccsid, first_seen_at AS "firstSeenAt", octet_length(raw) AS size
    FROM cbp_unreadable_messages WHERE environment = ${environment} AND staff_alerted_at IS NULL AND reviewed_at IS NULL
    ORDER BY first_seen_at LIMIT ${BATCH}`;
  if (rows.length === 0) return 0;
  const lines = rows.map((r) => `${r.reasonCode === null
    ? 'Some characters could not be read or stored and are replaced in our copy: check it'
    : `Could not be read from CBP's queue (MQ reason ${r.reasonCode}, character set ${r.ccsid ?? 'unknown'})`}, first seen ${r.firstSeenAt.toISOString()}, ${environment}, original ${originalOf(r.size)}, MQ message ${r.mqMessageId}`);
  const sent = await tellStaff(`${rows.length} unreadable ${rows.length === 1 ? 'message' : 'messages'} from CBP`,
    `CBP sent these messages in a form we could not read as they were. A filing may be waiting for one of them. Messages behind them still come through. But while one that could not be read is not settled, customers are not told that CBP did not answer, and a send that was not confirmed cannot be settled as not received. Find out what each one is, with CBP if needed, then mark it as reviewed: ${env.FRONTEND_URL}/admin/cbp?tab=unreadable`, lines);
  if (!sent) return 0;
  await prisma.cbpUnreadableMessage.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { staffAlertedAt: now } });
  return rows.length;
}

/** One email to our staff; false when it could not be sent. */
export const tellStaff = (subject: string, intro: string, lines: string[]): Promise<boolean> => sendMail({
  to: env.CHAT_SUPPORT_EMAIL,
  subject: `[CBP] ${subject}`,
  text: [intro, ...lines].join('\n'),
  html: `<p>${escapeHtml(intro)}</p><ul>${lines.map((l) => `<li>${escapeHtml(l)}</li>`).join('')}</ul>`,
});
