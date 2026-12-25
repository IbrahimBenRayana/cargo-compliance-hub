/**
 * CBP messages we stored but keep failing to handle. The dispatcher keeps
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
  const intro = 'We received these messages from CBP but could not apply them, so the filings they are about may show an old status. We keep trying. The CBP traffic page shows the error.';
  const sent = await sendMail({
    to: env.CHAT_SUPPORT_EMAIL,
    subject: `[CBP] ${rows.length} ${rows.length === 1 ? 'message' : 'messages'} from CBP could not be applied`,
    text: [intro, ...lines].join('\n'),
    html: `<p>${escapeHtml(intro)}</p><ul>${lines.map((l) => `<li>${escapeHtml(l)}</li>`).join('')}</ul>`,
  });
  if (!sent) return 0;
  await prisma.cbpInboundMessage.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { staffAlertedAt: now } });
  return rows.length;
}
