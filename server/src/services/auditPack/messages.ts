/** The messages between us and CBP about one filing, letter for letter but for our password. */
import { isSmi, readMessages } from '../../abi-engine/airAms/codec.js';
import { parseCamirMessage } from '../../abi-engine/airAms/parser.js';
import { correlationKey } from '../cbp/airAmsVerdicts.js';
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
  /** Of a send: how it ended. Of an answer: UNHANDLED when we have not been able to handle it. */
  status: string | null;
  /** CERT: CBP's test system. */
  environment: string;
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

/** The filing itself, what was sent under an id of its own, and the question about the manifest it was made from. */
async function partsOf(orgId: string, kind: FilingKind, id: string): Promise<Array<{ entityType: string; entityId: string }>> {
  const about = kind === 'filing' ? { filingId: id } : kind === 'abi_document' ? { abiDocuments: { some: { id } } } : null;
  const questions = about ? await prisma.manifestQuery.findMany({ where: { orgId, ...about }, select: { id: true } }) : [];
  const own = [{ entityType: kind as string, entityId: id }, ...questions.map((q) => ({ entityType: 'manifest_query', entityId: q.id }))];
  if (kind === 'abi_document') return [...own, ...(await prisma.disSubmission.findMany({ where: { abiDocumentId: id }, select: { id: true } })).map((d) => ({ entityType: 'dis_submission', entityId: d.id })), ...(await prisma.cargoRelease.findMany({ where: { abiDocumentId: id }, select: { id: true } })).map((r) => ({ entityType: 'cargo_release', entityId: r.id }))];
  if (kind === 'inbond_filing') return [...own, ...(await prisma.inbondEvent.findMany({ where: { filingId: id }, select: { id: true } })).map((e) => ({ entityType: 'inbond_event', entityId: e.id }))];
  return own;
}

/** The messages about these waybills, of the several that CBP can put in one; null when there is only one. */
function ownOfAir(text: string, keys: Set<string>, others: Set<string>): string[] | null {
  const several = readMessages(text);
  if (several.length < 2) return null;
  const known = [...keys];
  return several.filter(({ lines }) => {
    const key = correlationKey(parseCamirMessage(lines));
    // CBP answers a question about a master for each of its houses; a house that was filed itself gets its own.
    return key !== null && (keys.has(key) || !others.has(key) && known.some((k) => k.split('-').length === 2 && key.startsWith(`${k}-`)));
  }).map(({ lines }) => lines.join('\n'));
}

/** `inexact`: messages from CBP that are not letter for letter what came; `kept`: those of which we have the original. `unclear`: messages that also answer other filings and from which this one's part could not be told. */
export async function messagesOf(orgId: string, kind: FilingKind, id: string): Promise<{ messages: PackMessage[]; unclear: number; inexact: number; kept: number }> {
  const parts = await partsOf(orgId, kind, id);
  const sends = await prisma.cbpTransmission.findMany({ where: { orgId, OR: parts }, orderBy: { createdAt: 'asc' } });
  const tags = new Set(sends.map((s) => s.userDataTag.trim()).filter(Boolean));
  // One air message can answer for several waybills, and is matched to the first.
  const air = kind === 'air_house_waybill' ? await prisma.airWaybillEvent.findMany({ where: { waybillId: id, inboundMessageId: { not: null } }, select: { inboundMessageId: true } }) : [];
  const answers = await prisma.cbpInboundMessage.findMany({
    where: {
      OR: [{ transmissionId: { in: sends.map((s) => s.id) } }, { OR: parts.map((p) => ({ matchedEntityType: p.entityType, matchedEntityId: p.entityId })) }, { id: { in: air.map((e) => e.inboundMessageId!) } },
        // Matched to nothing, because we could not handle it (yet).
        { userDataTag: { in: [...tags] }, transmissionId: null, matchedEntityId: null }],
      // The whole of a message that was cut is nobody's. (An empty one is not "not SPLIT" to the database.)
      AND: { OR: [{ matchedEntityType: null }, { matchedEntityType: { not: SPLIT } }] },
    },
    orderBy: [{ receivedAt: 'asc' }, { part: 'asc' }],
  });
  const numbers = [...new Set(sends.flatMap((s) => [s.entryNumber, s.isfTransactionNumber, s.inbondNumber]))].filter((n): n is string => !!n);
  const waybills = new Set(sends.flatMap((s) => s.awbKey ?? []));
  const masters = [...waybills].filter((k) => k.split('-').length === 2);
  const others = new Set(masters.length === 0 ? [] : (await prisma.cbpTransmission.findMany({ where: { OR: masters.map((k) => ({ awbKey: { startsWith: `${k}-` } })) }, select: { awbKey: true }, distinct: ['awbKey'] })).map((t) => t.awbKey!));
  const documents = new Map((await prisma.disSubmission.findMany({ where: { id: { in: sends.flatMap((s) => (s.entityType === 'dis_submission' && s.entityId) || []) } }, select: { id: true, state: true } })).map((d) => [d.id, d.state]));
  // The send of a document counts as accepted once CBP has it: what CBP said of the document itself is what matters here.
  const statusOf = (s: (typeof sends)[number]) => (documents.has(s.entityId ?? '') && ['ACCEPTED', 'REJECTED'].includes(s.status) ? `DOCUMENT_${documents.get(s.entityId!)}` : s.status);
  const messages: PackMessage[] = sends.map((s) => ({
    at: s.sendStartedAt ?? s.sentAt ?? s.createdAt, way: 'sent', application: s.application, action: s.action, status: statusOf(s), environment: s.environment, text: withoutPassword(s.wireText), cut: false,
  }));
  let unclear = 0;
  for (const a of answers) {
    const base = { at: a.receivedAt, way: 'received' as const, application: (a.application ?? '').trim(), action: null, environment: a.environment, status: a.transmissionId || a.matchedEntityId ? null : 'UNHANDLED' };
    const ofAir = isSmi(base.application) ? ownOfAir(a.rawText, waybills, others) : null;
    if (ofAir) {
      if (ofAir.length === 0) unclear += 1;
      for (const text of ofAir) messages.push({ ...base, text: withoutPassword(text), cut: true });
      continue;
    }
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
  const altered = { OR: answers.map((a) => ({ environment: a.environment, mqMessageId: a.mqMessageId })) };
  const [inexact, kept] = await Promise.all([prisma.cbpUnreadableMessage.count({ where: altered }), prisma.cbpUnreadableMessage.count({ where: { ...altered, raw: { not: null } } })]);
  return { messages: messages.sort((a, b) => a.at.getTime() - b.at.getTime()), unclear, inexact, kept };
}
