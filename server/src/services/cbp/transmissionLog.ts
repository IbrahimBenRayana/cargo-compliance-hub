/**
 * An org's own native CBP traffic, for the submission logs page: what was
 * sent, about which filing, and what CBP answered. The raw message stays out
 * (its envelope identifies our connection), and so do our own transport
 * errors; every query is scoped to the org.
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../../config/database.js';
import { NO_ANSWER_MINUTES, answeredAfterAll, isOverdue } from './unanswered.js';
import type { ResponseSummary } from './responses.js';

/** Traffic a customer sent. Certification console messages are ours, not theirs. */
const CUSTOMER_ENTITIES = ['filing', 'abi_document', 'cargo_release', 'inbond_filing', 'inbond_event', 'manifest_query', 'air_house_waybill'];

export const transmissionLogWhere = (orgId: string, filingId?: string) => ({
  orgId,
  ...(filingId ? { entityType: 'filing', entityId: filingId } : {
    // A document to CBP is a customer's when it was sent for an entry; a certification test claimed none.
    OR: [{ entityType: { in: CUSTOMER_ENTITIES } }, { entityType: 'dis_submission', priorState: { not: Prisma.AnyNull } }],
  }),
});

export interface CbpLogAnswer {
  id: string;
  receivedAt: Date;
  verdict: string | null;
  narrative: string | null;
  conditions: Array<{ code: string; narrative: string; explanation: string | null; blocking: boolean }>;
}

export interface CbpLogRow {
  what: string;
  reference: string | null;
  href: string | null;
  filerCode: string;
  /** CBP's test system or the live one. */
  environment: string;
  status: string;
  /** Of a document: what CBP said of it. Its send counts as accepted once CBP has it, also when CBP then rejects it. */
  documentState: string | null;
  overdue: boolean;
  respondedAt: Date | null;
  tookMs: number | null;
  /** Why it did not go out, in our words; null when it did. */
  problem: string | null;
  answers: CbpLogAnswer[];
}

const SUBJECT: Record<string, string> = { SF: 'ISF', AE: 'Entry summary', HP: 'Cargo release', SE: 'Cargo release', QP: 'In-bond', WP: 'In-bond arrival or export', CQ: 'Manifest query', DIS: 'Document' };
const ACTION: Record<string, string> = { A: 'add', R: 'replace', D: 'delete' };

function whatOf(t: { application: string; action: string | null; entityType: string | null }): string {
  if (t.entityType === 'air_house_waybill') return 'Air manifest message';
  const subject = SUBJECT[t.application] ?? `CBP message ${t.application}`;
  // Only these carry add, replace and delete; other applications use the letters differently.
  const action = ['SF', 'AE', 'SE'].includes(t.application) ? ACTION[t.action ?? ''] : undefined;
  return action ? `${subject} ${action}` : subject;
}

function problemOf(status: string, overdue: boolean, afterAll: boolean, released: boolean): string | null {
  if (status === 'FAILED') return 'This could not be sent. Nothing reached CBP.';
  if (status === 'NOT_RECEIVED' && afterAll) return 'CBP has written about this after all. Do not send it again. MyCargoLens support is checking.';
  if (status === 'NOT_RECEIVED') return 'We checked, and CBP did not receive this. It can be sent again.';
  if (status === 'UNKNOWN') return 'We could not confirm that CBP received this. Wait for an answer before sending it again.';
  if (overdue && released) return 'CBP answered the cargo release, but not the entry summary. Do not send it again. A late answer is still recorded here.';
  return overdue ? `CBP has not answered in more than ${NO_ANSWER_MINUTES} minutes. A late answer is still recorded here.` : null;
}

function answerOf(m: { id: string; receivedAt: Date; parsed: unknown }): CbpLogAnswer {
  // An answer about a document has texts only.
  const p = (m.parsed ?? {}) as Partial<ResponseSummary> & { texts?: string[] };
  const conditions = Array.isArray(p.conditions) ? p.conditions : [];
  const notices = Array.isArray(p.notices) ? p.notices : [];
  return {
    id: m.id,
    receivedAt: m.receivedAt,
    verdict: p.verdict ?? null,
    narrative: p.narrative ?? (p.texts?.join('. ') || null),
    conditions: [
      ...conditions.map((c) => ({ code: c.code, narrative: c.narrative, explanation: c.explanation ?? null, blocking: !!c.blocking })),
      ...notices.map((n) => ({ code: n.code, narrative: n.narrative, explanation: null, blocking: false })),
    ],
  };
}

export async function loadTransmissionLog(orgId: string, ids: string[]): Promise<Map<string, CbpLogRow>> {
  if (ids.length === 0) return new Map();
  const rows = await prisma.cbpTransmission.findMany({
    where: { orgId, id: { in: ids } },
    select: {
      id: true, environment: true, application: true, action: true, entityType: true, entityId: true, filerCode: true,
      entryNumber: true, inbondNumber: true, reference: true, awbKey: true, status: true, sentAt: true, respondedAt: true, createdAt: true, lastError: true,
      inbound: { orderBy: [{ receivedAt: 'asc' }, { part: 'asc' }], select: { id: true, receivedAt: true, parsed: true, matchedEntityType: true } },
    },
  });
  const idsOf = (type: string) => [...new Set(rows.filter((r) => r.entityType === type && r.entityId).map((r) => r.entityId!))];
  // A deleted draft leaves its transmissions behind, so a link needs the record to exist.
  const [filings, entries, releases, events, documents] = await Promise.all([
    prisma.filing.findMany({ where: { orgId, id: { in: idsOf('filing') } }, select: { id: true, houseBol: true, masterBol: true } }),
    prisma.abiDocument.findMany({ where: { orgId, id: { in: idsOf('abi_document') } }, select: { id: true, entryNumber: true, mbolNumber: true, status: true } }),
    prisma.cargoRelease.findMany({ where: { orgId, id: { in: idsOf('cargo_release') } }, select: { id: true, abiDocumentId: true, status: true } }),
    prisma.inbondEvent.findMany({ where: { id: { in: idsOf('inbond_event') } }, select: { id: true, filingId: true } }),
    prisma.disSubmission.findMany({ where: { orgId, id: { in: idsOf('dis_submission') } }, select: { id: true, abiDocumentId: true, state: true } }),
  ]);
  const filingOf = new Map(filings.map((f) => [f.id, f]));
  const entryOf = new Map(entries.map((e) => [e.id, e]));
  const releaseOf = new Map(releases.map((r) => [r.id, r]));
  const eventOf = new Map(events.map((e) => [e.id, e.filingId]));

  const documentOf = new Map(documents.map((d) => [d.id, d]));

  const target = (t: (typeof rows)[number]): { reference: string | null; href: string | null } => {
    const id = t.entityId ?? '';
    switch (t.entityType) {
      case 'filing': {
        const f = filingOf.get(id);
        return { reference: f?.houseBol || f?.masterBol || null, href: f ? `/shipments/${f.id}` : null };
      }
      case 'abi_document': {
        const e = entryOf.get(id);
        return { reference: e?.entryNumber || t.entryNumber || e?.mbolNumber || null, href: e ? `/abi-documents/${e.id}` : null };
      }
      case 'cargo_release': return { reference: t.entryNumber, href: releaseOf.has(id) ? `/abi-documents/${releaseOf.get(id)!.abiDocumentId}` : null };
      case 'inbond_filing': return { reference: t.inbondNumber, href: `/inbond/${id}` };
      case 'inbond_event': return { reference: t.inbondNumber, href: eventOf.has(id) ? `/inbond/${eventOf.get(id)}` : null };
      case 'dis_submission': return { reference: t.entryNumber, href: documentOf.get(id)?.abiDocumentId ? `/abi-documents/${documentOf.get(id)!.abiDocumentId}` : null };
      case 'manifest_query': return { reference: t.reference, href: '/manifest-query' };
      default: return { reference: t.awbKey ?? t.reference, href: null };
    }
  };

  return new Map(rows.map((t) => {
    // A cancelled entry is no longer waiting for an answer.
    const overdue = isOverdue(t) && (t.entityType === 'cargo_release' ? releaseOf : entryOf).get(t.entityId ?? '')?.status !== 'CANCELLED';
    // An answer can land before our send returns, so sentAt may be the later of the two.
    const start = t.sentAt && t.respondedAt && t.sentAt > t.respondedAt ? t.createdAt : t.sentAt ?? t.createdAt;
    return [t.id, {
      what: whatOf(t), ...target(t), filerCode: t.filerCode, environment: t.environment, status: t.status, overdue,
      documentState: (t.entityType === 'dis_submission' && documentOf.get(t.entityId ?? '')?.state) || null,
      respondedAt: t.respondedAt, tookMs: t.respondedAt ? t.respondedAt.getTime() - start.getTime() : null,
      problem: problemOf(t.status, overdue, answeredAfterAll(t),
        t.application === 'AE' && t.inbound.some((m) => (m.parsed as Partial<ResponseSummary> | null)?.application === 'SX')), answers: t.inbound.map(answerOf),
    }];
  }));
}
