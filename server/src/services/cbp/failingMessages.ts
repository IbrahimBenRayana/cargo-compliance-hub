/**
 * Tells staff about CBP messages we could not use.
 *
 * Those we stored but keep failing to handle: the dispatcher keeps
 * trying them; nothing else would tell anybody, since the send they answer
 * can already read as answered. Staff get one email per batch.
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
    FROM cbp_unreadable_messages WHERE environment = ${environment} AND staff_alerted_at IS NULL
    ORDER BY first_seen_at LIMIT ${BATCH}`;
  if (rows.length === 0) return 0;
  const lines = rows.map((r) => `${r.reasonCode === null
    ? 'Received, but some characters were replaced because we could not read or store them: check it'
    : `Not readable, still on CBP's queue (MQ reason ${r.reasonCode}, character set ${r.ccsid ?? 'unknown'})`}, first seen ${r.firstSeenAt.toISOString()}, ${environment}, original ${originalOf(r.size)}, MQ message ${r.mqMessageId}`);
  const sent = await tellStaff(`${rows.length} unreadable ${rows.length === 1 ? 'message' : 'messages'} from CBP`,
    'CBP sent these messages in a form we could not read as they were. A filing may be waiting for one of them. Originals are in the database (cbp_unreadable_messages). Messages behind them still come through.', lines);
  if (!sent) return 0;
  await prisma.cbpUnreadableMessage.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { staffAlertedAt: now } });
  return rows.length;
}

const tellStaff = (subject: string, intro: string, lines: string[]): Promise<boolean> => sendMail({
  to: env.CHAT_SUPPORT_EMAIL,
  subject: `[CBP] ${subject}`,
  text: [intro, ...lines].join('\n'),
  html: `<p>${escapeHtml(intro)}</p><ul>${lines.map((l) => `<li>${escapeHtml(l)}</li>`).join('')}</ul>`,
});
