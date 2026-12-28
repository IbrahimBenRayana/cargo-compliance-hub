/**
 * Inbound CBP messages, at least once (native go-live spec D1/D2).
 *
 * The only reader of the MQ response queue. Each pull browses waiting
 * messages (they stay on the queue), stores every one in
 * cbp_inbound_messages, saves a copy outside this server
 * (services/offsiteCopy.ts), and only then acks those MsgIds, which removes
 * them. Without that copy they stay on the queue; we handle them all the same.
 * A crash between store and ack re-delivers the message; the unique
 * (environment, MsgId) key turns that into a no-op plus a fresh ack. A DB
 * failure stops the pull and acks only what was already stored. A message MQ
 * could not read stays on the queue, with a copy of its bytes kept here, and
 * the ones behind it are still pulled.
 *
 * Parsing, correlation and status changes happen later in the dispatcher,
 * from the stored rows, so a bug there can never lose a CBP message.
 */
import type { Prisma } from '@prisma/client';
import { prisma } from '../../config/database.js';
import logger from '../../config/logger.js';
import { copyOffsite, OffsiteCopyError } from '../offsiteCopy.js';
import { parseBatch } from '../../abi-engine/envelope/batch.js';
import type { AbiTransport, BrowsedMessage } from '../../abi-engine/transport/contract.js';

/** Stored environment label: CERT, PROD, or MOCK for the loopback. */
export type InboundEnvironment = 'CERT' | 'PROD' | 'MOCK';

/** Application id (A record) and the first block's user data (B record). */
export function envelopeKeys(lines: string[]): { application?: string; userDataTag?: string } {
  try {
    const batch = parseBatch(lines);
    const application = batch.appId?.trim() || undefined;
    const userDataTag = (batch.blocks[0]?.header.values.userData ?? '').trim() || undefined;
    return { application, userDataTag };
  } catch {
    return { application: undefined, userDataTag: undefined };
  }
}

const isUniqueViolation = (err: unknown): boolean => (err as { code?: string })?.code === 'P2002';

const utf8 = new TextDecoder('utf-8', { fatal: true });
/**
 * Whether the text we can store differs from what CBP sent. Postgres text
 * cannot hold a zero byte: one would hold up every message behind it. Bytes
 * that are not UTF-8 were replaced by the bridge when it made text of them.
 */
function isAltered(m: BrowsedMessage): boolean {
  if ((m.text ?? m.lines.join('')).includes('\u0000')) return true;
  // An older bridge sends no bytes: this is the character it puts in place of what it could not read.
  if (m.raw === undefined) return (m.text ?? m.lines.join('')).includes('\uFFFD');
  try {
    utf8.decode(Buffer.from(m.raw, 'base64'));
    return false;
  } catch {
    return true;
  }
}
const blankNul = (text: string): string => text.replaceAll('\u0000', ' ');

/** Keep the original bytes, once. Safe to repeat. */
export async function keepOriginals(environment: InboundEnvironment, messages: Array<Pick<BrowsedMessage, 'msgId' | 'raw' | 'unreadable'>>): Promise<void> {
  if (messages.length === 0) return;
  const idsOf = async (where: Prisma.CbpUnreadableMessageWhereInput) => new Set((await prisma.cbpUnreadableMessage.findMany({
    where: { environment, mqMessageId: { in: messages.map((m) => m.msgId) }, ...where },
    select: { mqMessageId: true },
  })).map((k) => k.mqMessageId));
  const known = await idsOf({});
  const withoutBytes = await idsOf({ raw: null });
  for (const m of messages) {
    if (known.has(m.msgId) && !withoutBytes.has(m.msgId)) continue;
    // The bridge leaves the bytes out when many are waiting, and an older one always does; they may come with a later pull.
    const raw = m.raw === undefined ? null : Buffer.from(m.raw, 'base64');
    if (!known.has(m.msgId)) {
      await prisma.cbpUnreadableMessage.createMany({ data: { environment, mqMessageId: m.msgId, reasonCode: m.unreadable?.reasonCode, ccsid: m.unreadable?.ccsid, raw }, skipDuplicates: true });
    } else if (raw) {
      await prisma.cbpUnreadableMessage.updateMany({ where: { environment, mqMessageId: m.msgId, raw: null }, data: { raw } });
    }
  }
}

/** Copied, but still on the queue as far as we know: not copied again on the next pull. */
const copiedNotAcked = new Set<string>();

/** Saves the messages outside this server, one by one: one that cannot be saved does not keep the others on the queue. Returns the ids of those saved. */
async function copyEach(messages: Array<Prisma.CbpInboundMessageUncheckedCreateInput & { raw?: string }>): Promise<string[]> {
  const saved: string[] = [];
  let failures = 0;
  for (const message of messages) {
    const msgId = message.mqMessageId;
    try {
      if (!copiedNotAcked.has(msgId)) await copyOffsite('received', { ...message });
    } catch (err) {
      if (!(err instanceof OffsiteCopyError)) throw err; // reported there
      if (++failures === 2) break; // it is the storage, not the message
      continue;
    }
    copiedNotAcked.add(msgId);
    saved.push(msgId);
  }
  return saved;
}

export interface PullResult {
  /** The batches that could be read, in queue order (stored or already stored). */
  batches: string[][];
  received: number;
  /** Left on the queue because MQ could not read them, and not settled by our staff yet. */
  unreadable: number;
  /** Everything waiting on the queue was seen. */
  emptied: boolean;
  stored: number;
  duplicates: number;
  acked: number;
  missing: number;
}

export async function pullInbound(opts: {
  transport: Pick<AbiTransport, 'browse' | 'ack'>;
  environment: InboundEnvironment;
  max?: number;
  timeoutMs?: number;
  /** How to read application and tag; ABI envelope by default (air: airAmsVerdicts.airEnvelopeKeys). */
  keysOf?: (lines: string[], text?: string) => { application?: string; userDataTag?: string };
}): Promise<PullResult> {
  const { messages: browsed, emptied } = await opts.transport.browse({ max: opts.max ?? 25, timeoutMs: opts.timeoutMs ?? 0 });
  const messages = browsed.filter((m) => !m.unreadable);
  for (const { msgId, unreadable } of browsed) {
    if (unreadable) logger.error({ msgId, environment: opts.environment, ...unreadable }, '[CBP] A message could not be read; it stays on the queue');
  }
  await keepOriginals(opts.environment, browsed.filter((m) => m.unreadable)).catch((err) => logger.error({ err, environment: opts.environment }, '[CBP] Could not keep the bytes of a message that cannot be read; will retry'));
  const unreadableIds = browsed.filter((m) => m.unreadable).map((m) => m.msgId);
  const settled = unreadableIds.length === 0 ? 0 : await prisma.cbpUnreadableMessage.count({ where: { environment: opts.environment, mqMessageId: { in: unreadableIds }, reviewedAt: { not: null } } })
    .catch(() => 0); // then all of them could still be an answer
  /** Stored: they may go off the queue once they are copied, with their bytes if the text we could store differs. */
  const storedNow: Parameters<typeof copyEach>[0] = [];
  let stored = 0;
  let duplicates = 0;
  let failure: unknown;

  for (const received of messages) {
    const odd = isAltered(received);
    const m = odd ? { ...received, text: received.text && blankNul(received.text), lines: received.lines.map(blankNul) } : received;
    // On the queue is the only original until we have its bytes; what we could read is handled meanwhile.
    const canGo = !odd || received.raw !== undefined;
    const { application, userDataTag } = opts.keysOf ? opts.keysOf(m.lines, m.text) : envelopeKeys(m.lines);
    const data = { environment: opts.environment, mqMessageId: m.msgId, rawText: m.text ?? m.lines.join('\n'), application, userDataTag, receivedAt: new Date() };
    const toCopy = { ...data, ...(odd && { raw: received.raw }) };
    try {
      if (odd) await keepOriginals(opts.environment, [received]);
      await prisma.cbpInboundMessage.create({ data });
      stored++;
      if (canGo) storedNow.push(toCopy);
    } catch (err) {
      if (isUniqueViolation(err)) {
        duplicates++;
        // It came earlier, when it could not be copied.
        const earlier = canGo && await prisma.cbpInboundMessage.findFirst({ where: { environment: opts.environment, mqMessageId: m.msgId, part: 0 }, select: { receivedAt: true } });
        if (canGo) storedNow.push({ ...toCopy, ...(earlier && earlier) });
        continue;
      }
      failure = err;
      break;
    }
  }

  let acked = 0;
  let missing = 0;
  const copied = await copyEach(storedNow);
  if (copied.length > 0) {
    const result = await opts.transport.ack(copied);
    copied.forEach((id) => copiedNotAcked.delete(id));
    acked = result.acked.length;
    missing = result.missing.length;
  }
  if (failure) throw failure;
  return { batches: messages.map((m) => m.lines), received: messages.length, unreadable: unreadableIds.length - settled, emptied, stored, duplicates, acked, missing };
}
