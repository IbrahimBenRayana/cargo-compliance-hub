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
  const rows = await prisma.cbpInboundMessage.findMany({
    where: { environment, dispatchedAt: null, failingSince: { lte: new Date(now.getTime() - ALERT_AFTER_MS) }, staffAlertedAt: null },
    orderBy: { receivedAt: 'asc' },
    take: BATCH,
    select: { id: true, application: true, receivedAt: true, failingSince: true, parseError: true },
  });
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

/** Messages MQ could not read, or that we could only store with a character replaced. Returns how many staff were told about. */
export async function alertUnreadableMessages(environment: string, now: Date = new Date()): Promise<number> {
  const rows = await prisma.cbpUnreadableMessage.findMany({
    where: { environment, staffAlertedAt: null },
    orderBy: { firstSeenAt: 'asc' },
    take: BATCH,
    select: { id: true, mqMessageId: true, reasonCode: true, ccsid: true, firstSeenAt: true },
  });
  if (rows.length === 0) return 0;
  const lines = rows.map((r) => `${r.reasonCode === null
    ? 'Applied, but with characters we could not store replaced by blanks: check it'
    : `Not readable, still on CBP's queue (MQ reason ${r.reasonCode}, character set ${r.ccsid ?? 'unknown'})`}, first seen ${r.firstSeenAt.toISOString()}, ${environment}, MQ message ${r.mqMessageId}`);
  const sent = await tellStaff(`${rows.length} unreadable ${rows.length === 1 ? 'message' : 'messages'} from CBP`,
    'CBP sent these messages in a form we could not read as they were. A filing may be waiting for one of them. We keep the original bytes in the database (cbp_unreadable_messages). Messages behind them still come through.', lines);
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
