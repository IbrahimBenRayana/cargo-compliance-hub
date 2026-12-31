/** The messages between us and CBP about one filing, letter for letter but for our password. */
import { envelopeKeys } from '../cbp/inbound.js';
import { SPLIT, splitAnswers } from '../cbp/splitAnswers.js';
import { env } from '../../config/env.js';
import { prisma } from '../../config/database.js';
import type { FilingKind } from '../deleteDraft.js';

export interface PackMessage {
  at: Date;
  way: 'sent' | 'received';
  application: string;
  action: string | null;
  /** Of a send: how it ended. */
  status: string | null;
  text: string;
  /** Taken out of a message that also answered other filings. */
  cut: boolean;
}

const HIDDEN = '******';
/** Characters 9 to 14 of the first and last record around a message hold our connection password. CBP may repeat it elsewhere. */
export function withoutPassword(text: string, password = env.CBP_SENDER_PASSWORD): string {
  const blank = (line: string) => (line.slice(8, 14).trim() ? line.slice(0, 8) + HIDDEN + line.slice(14) : line);
  let outside = true;
  const lines = text.split('\n').map((line) => {
    if (line.startsWith('Z')) { outside = true; return blank(line); }
    if (outside && line.startsWith('A')) return blank(line);
    if (line.trim() !== '') outside = false;
    return line;
  });
  const clean = lines.join('\n');
  return password ? clean.split(password).join(HIDDEN) : clean;
}

/** The filing itself, and what was sent under an id of its own. */
async function partsOf(kind: FilingKind, id: string): Promise<Array<{ entityType: string; entityId: string }>> {
  const own = { entityType: kind as string, entityId: id };
  if (kind === 'abi_document') return [own, ...(await prisma.cargoRelease.findMany({ where: { abiDocumentId: id }, select: { id: true } })).map((r) => ({ entityType: 'cargo_release', entityId: r.id }))];
  if (kind === 'inbond_filing') return [own, ...(await prisma.inbondEvent.findMany({ where: { filingId: id }, select: { id: true } })).map((e) => ({ entityType: 'inbond_event', entityId: e.id }))];
  return [own];
}

/** `inexact`: messages from CBP that are not letter for letter what came. `unclear`: messages that also answer other filings and from which this one's part could not be told. */
export async function messagesOf(orgId: string, kind: FilingKind, id: string): Promise<{ messages: PackMessage[]; unclear: number; inexact: number }> {
  const parts = await partsOf(kind, id);
  const sends = await prisma.cbpTransmission.findMany({ where: { orgId, OR: parts }, orderBy: { createdAt: 'asc' } });
  const answers = await prisma.cbpInboundMessage.findMany({
    where: {
      OR: [{ transmissionId: { in: sends.map((s) => s.id) } }, { OR: parts.map((p) => ({ matchedEntityType: p.entityType, matchedEntityId: p.entityId })) }],
      // The whole of a message that was cut is nobody's. (An empty one is not "not SPLIT" to the database.)
      AND: { OR: [{ matchedEntityType: null }, { matchedEntityType: { not: SPLIT } }] },
    },
    orderBy: [{ receivedAt: 'asc' }, { part: 'asc' }],
  });
  const tags = new Set(sends.map((s) => s.userDataTag.trim()));
  const numbers = [...new Set(sends.flatMap((s) => [s.entryNumber, s.isfTransactionNumber, s.inbondNumber]))].filter((n): n is string => !!n);
  const messages: PackMessage[] = sends.map((s) => ({
    at: s.sendStartedAt ?? s.sentAt ?? s.createdAt, way: 'sent', application: s.application, action: s.action, status: s.status, text: withoutPassword(s.wireText), cut: false,
  }));
  let unclear = 0;
  for (const a of answers) {
    const base = { at: a.receivedAt, way: 'received' as const, application: (a.application ?? '').trim(), action: null, status: null };
    // Rows from before messages were cut can still hold the answers for others.
    const several = a.part === 0 ? splitAnswers(a.application, a.rawText.split('\n')) : null;
    if (!several) { messages.push({ ...base, text: withoutPassword(a.rawText), cut: a.part > 0 }); continue; }
    const mine = several.filter(({ lines, userDataTag }) => {
      const tag = (userDataTag ?? envelopeKeys(lines).userDataTag ?? '').trim();
      return (tag && tags.has(tag)) || numbers.some((n) => lines.some((l) => l.includes(n)));
    });
    if (mine.length === 0) unclear += 1;
    for (const m of mine) messages.push({ ...base, text: withoutPassword(m.lines.join('\n')), cut: true });
  }
  const inexact = await prisma.cbpUnreadableMessage.count({ where: { raw: { not: null }, OR: answers.map((a) => ({ environment: a.environment, mqMessageId: a.mqMessageId })) } });
  return { messages: messages.sort((a, b) => a.at.getTime() - b.at.getTime()), unclear, inexact };
}
