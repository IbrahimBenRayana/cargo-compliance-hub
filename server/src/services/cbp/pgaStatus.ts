/**
 * Partner government agency status (FDA PGA spec, "FDA status in the inbox").
 *
 * CBP passes on each agency's decision in SO70 groupings (with SO71 details
 * and SO72 comments to trade) inside the cargo release status notification
 * (SO) and the entry summary status notification (UC). Each grouping is
 * stored as it came, once: a repeated delivery has the same entry, agency,
 * lines, codes and action time. The entry's current status for a line is
 * the latest by action time (SO Note 8).
 *
 * Labels are fixed here from CBP's PGA Status Notification Codes. A code not
 * in the table is shown verbatim and never interpreted. Nothing here says an
 * agency approved or cleared the goods: "may proceed" leaves the agency free
 * to examine or sample them.
 */
import type { Prisma } from '@prisma/client';
import { prisma } from '../../config/database.js';
import logger from '../../config/logger.js';
import { parseCargoReleaseStatusBatch } from '../../abi-engine/cargoRelease/responseParser.js';
import { parseUcNotificationBatch } from '../../abi-engine/apps/uc/parser.js';
import { notifyOrThrow } from '../notifications.js';

/** SO71: one reference the agency holds, with its sub-reasons. */
export interface PgaStatusDetail {
  qualifier?: string;
  number?: string;
  receiptDate?: string;
  receiptTime?: string;
  subReasonCodes: string[];
  qualifier2?: string;
  number2?: string;
}

/** One SO70 grouping, the same whether it came in an SO or a UC. */
export interface PgaStatusGroup {
  /** Entry number as CBP sent it: filer code then number (e.g. SP712345670). */
  entryNumber?: string;
  agencyCode: string;
  programCode?: string;
  /** MMDDYY. */
  actionDate?: string;
  /** HHMM. */
  actionTime?: string;
  entryStatusCode?: string;
  entryStatusText?: string;
  lineStatusCode?: string;
  reasonCode?: string;
  cbpLineStart?: number;
  cbpLineEnd?: number;
  pgaLineStart?: number;
  pgaLineEnd?: number;
  documentTypeCode?: string;
  holdType?: string;
  details: PgaStatusDetail[];
  comments: string[];
}

const int = (v: string | undefined): number | undefined => {
  if (v === undefined || v.trim() === '') return undefined;
  const n = Number(v);
  return Number.isInteger(n) ? n : undefined;
};
const text = (v: string | undefined): string | undefined => (v?.trim() ? v.trim() : undefined);
const entryOf = (filer?: string, number?: string) => (filer && number ? `${filer.trim()}${number.trim()}` : undefined);

/** The agency groupings in a stored SO or UC message; any other application has none. */
export function pgaGroupsFrom(application: string | null, lines: string[]): PgaStatusGroup[] {
  const app = (application ?? '').trim();
  if (app === 'SO') {
    return parseCargoReleaseStatusBatch(lines).notifications.flatMap((n) =>
      n.pgaStatuses.map((g) => ({
        entryNumber: entryOf(n.entryFilerCode, n.entryNumber),
        agencyCode: g.agencyCode.trim(),
        programCode: text(g.programCode),
        actionDate: text(g.statusActionDate),
        actionTime: text(g.statusActionTime),
        entryStatusCode: text(g.entryLevelStatusCode),
        entryStatusText: text(g.entryLevelStatusMessage),
        lineStatusCode: text(g.lineLevelStatusCode),
        reasonCode: text(g.statusReasonCode),
        cbpLineStart: int(g.beginningCbpLine),
        cbpLineEnd: int(g.endingCbpLine),
        pgaLineStart: int(g.beginningPgaLine),
        pgaLineEnd: int(g.endingPgaLine),
        documentTypeCode: text(g.documentTypeCode),
        holdType: text(g.entryHoldType),
        details: g.details.map((d) => ({
          qualifier: text(d.referenceQualifier), number: text(d.referenceNumber),
          receiptDate: text(d.receiptDate), receiptTime: text(d.receiptTime), subReasonCodes: d.subReasonCodes,
          qualifier2: text(d.secondReferenceQualifier), number2: text(d.secondReferenceNumber),
        })),
        comments: g.comments.map((c) => c.trimEnd()),
      })),
    );
  }
  if (app === 'UC') {
    return parseUcNotificationBatch(lines).notifications.flatMap((n) =>
      n.pgaGroups.map((g) => ({
        entryNumber: entryOf(n.entryFilerCode, n.entryNumber),
        agencyCode: (g.agencyCode ?? '').trim(),
        programCode: text(g.agencyProgramCode),
        actionDate: text(g.statusActionDate),
        actionTime: text(g.statusActionTime),
        entryStatusCode: text(g.entryLevelStatusCode),
        entryStatusText: text(g.entryLevelStatusMessage),
        lineStatusCode: text(g.lineLevelStatusCode),
        reasonCode: text(g.statusReasonCode),
        cbpLineStart: int(g.beginningCbpLine),
        cbpLineEnd: int(g.endingCbpLine),
        pgaLineStart: int(g.beginningPgaLine),
        pgaLineEnd: int(g.endingPgaLine),
        documentTypeCode: text(g.documentTypeCode),
        holdType: text(g.entryHoldType),
        details: g.reviews.map((d) => ({
          qualifier: text(d.referenceIdQualifier), number: text(d.referenceIdNumber),
          receiptDate: text(d.referenceIdReceiptDate), receiptTime: text(d.referenceIdReceiptTime), subReasonCodes: d.subReasonCodes,
          qualifier2: text(d.referenceIdQualifier2), number2: text(d.referenceIdNumber2),
        })),
        comments: g.comments.map((c) => c.trimEnd()),
      })),
    );
  }
  return [];
}

/** MMDDYY + HHMM as a UTC instant (CBP sends no zone), or undefined when the date is not a real one. */
export function actionInstant(date?: string, time?: string): Date | undefined {
  if (!date || !/^\d{6}$/.test(date)) return undefined;
  const [mm, dd, yy] = [Number(date.slice(0, 2)), Number(date.slice(2, 4)), Number(date.slice(4, 6))];
  const t = time && /^\d{4}$/.test(time) ? time : '0000';
  const d = new Date(Date.UTC(2000 + yy, mm - 1, dd, Number(t.slice(0, 2)), Number(t.slice(2, 4))));
  return d.getUTCMonth() === mm - 1 && d.getUTCDate() === dd ? d : undefined;
}

// ── Labels ─────────────────────────────────────────────────

/** action: the filer must do something. review: the agency is still at it. proceed: the agency let it go. */
export type PgaStatusCategory = 'action' | 'review' | 'proceed';

export interface PgaStatusView {
  label: string;
  category: PgaStatusCategory;
  /** A short note under the label, e.g. that "may proceed" is not a final word. */
  note?: string;
  /** False for a code outside the table: shown verbatim, not interpreted. */
  known: boolean;
}

const AGENCY_NAMES: Record<string, string> = { FDA: 'FDA', NHT: 'NHTSA', EPA: 'EPA', APH: 'APHIS', FSI: 'FSIS', NMF: 'NMFS', FWS: 'FWS', ATF: 'ATF', DEA: 'DEA', TTB: 'TTB', CPS: 'CPSC' };
export const agencyName = (code: string): string => AGENCY_NAMES[code] ?? code;

/** Prior Notice reasons: rejected PN data, and the refusals (PGAStat). */
const PN_REASONS = new Set(['26', '30', '31', '52']);

/** CBP's PGA status codes (R-10), fixed in code. */
/** The codes a label is read from, as parsed (undefined) or as stored (null). */
export interface PgaStatusCodes {
  agencyCode: string;
  lineStatusCode?: string | null;
  reasonCode?: string | null;
  entryStatusCode?: string | null;
  entryStatusText?: string | null;
  documentTypeCode?: string | null;
  holdType?: string | null;
}

export function pgaStatusView(g: PgaStatusCodes): PgaStatusView {
  const a = agencyName(g.agencyCode);
  const line = g.lineStatusCode;
  const reason = g.reasonCode;
  if (line === '04' || reason === '40') return { label: `Rejected or refused by ${a}`, category: 'action', known: true };
  if (line === '08' || (reason && PN_REASONS.has(reason))) return { label: 'Prior Notice problem', category: 'action', known: true };
  switch (line) {
    case '01':
      return { label: `Under ${a} review`, category: 'review', known: true };
    case '07':
      return reason === '23'
        ? { label: `Released by ${a}`, category: 'proceed', known: true }
        : { label: `${a}: may proceed`, category: 'proceed', note: `${a} can still examine or sample the goods.`, known: true };
    case '10':
      return { label: g.documentTypeCode ? `Documents required (${g.documentTypeCode})` : 'Documents required', category: 'action', known: true };
    case '12':
      return { label: 'Documents received', category: 'review', known: true };
    case '11':
      return { label: 'Exam or sample', category: 'action', note: 'Arrange for the goods to be available.', known: true };
    case '13':
      return { label: 'Exam resolved', category: 'review', known: true };
    case '02':
      return {
        label: `${a} hold`,
        category: 'action',
        note: g.holdType === '1' ? `Set by CBP for ${a}.` : g.holdType === '2' ? `Set by ${a}.` : undefined,
        known: true,
      };
    case '15':
      return { label: `Document from ${a} available`, category: 'action', known: true };
  }
  const code = line ?? g.entryStatusCode ?? '';
  const words = g.entryStatusText ? `: ${g.entryStatusText}` : '';
  return { label: `${a} status update${code ? ` ${code}` : ''}${words}`, category: 'review', known: false };
}

// ── Current status per line ────────────────────────────────

interface LineEvent {
  agencyCode: string;
  programCode: string | null;
  cbpLineStart: number | null;
  cbpLineEnd: number | null;
  pgaLineStart: number | null;
  pgaLineEnd: number | null;
  actionAt: Date;
  receivedAt: Date;
}

/** Which line an event speaks for: agency and program, then the CBP and PGA line ranges. */
export const lineKey = (e: Pick<LineEvent, 'agencyCode' | 'programCode' | 'cbpLineStart' | 'cbpLineEnd' | 'pgaLineStart' | 'pgaLineEnd'>): string =>
  [e.agencyCode, e.programCode ?? '', e.cbpLineStart ?? '', e.cbpLineEnd ?? '', e.pgaLineStart ?? '', e.pgaLineEnd ?? ''].join('|');

/** The latest event per line by action time (ties: the one received last). */
export function currentByLine<T extends LineEvent>(events: T[]): T[] {
  const latest = new Map<string, T>();
  for (const e of events) {
    const k = lineKey(e);
    const held = latest.get(k);
    const newer = !held || e.actionAt > held.actionAt || (+e.actionAt === +held.actionAt && e.receivedAt >= held.receivedAt);
    if (newer) latest.set(k, e);
  }
  return [...latest.values()].sort((x, y) => (x.cbpLineStart ?? 0) - (y.cbpLineStart ?? 0) || (x.pgaLineStart ?? 0) - (y.pgaLineStart ?? 0));
}

export interface PgaSummary {
  state: 'ACTION' | 'REVIEW' | 'PROCEED';
  agencies: string[];
}

/** The entry's roll-up for the list chip: any line needing the filer wins, then any still in review. */
export function summarize(current: Array<LineEvent & PgaStatusCodes>): PgaSummary | null {
  if (current.length === 0) return null;
  const cats = current.map((e) => pgaStatusView(e).category);
  const state = cats.includes('action') ? 'ACTION' : cats.includes('review') ? 'REVIEW' : 'PROCEED';
  return { state, agencies: [...new Set(current.map((e) => e.agencyCode))].sort() };
}

// ── Storing ────────────────────────────────────────────────

const dedupeKeyOf = (docId: string, g: PgaStatusGroup, actionAt: Date | undefined, inboundId: string): string =>
  [
    docId, g.agencyCode, g.programCode ?? '', g.cbpLineStart ?? '', g.cbpLineEnd ?? '', g.pgaLineStart ?? '', g.pgaLineEnd ?? '',
    g.lineStatusCode ?? '', g.reasonCode ?? '', g.entryStatusCode ?? '',
    // Without CBP's action time a repeat cannot be told apart: the message itself is the key.
    actionAt ? actionAt.toISOString() : `msg:${inboundId}`,
  ].join('|');

/**
 * Store the agency groupings of one inbound SO or UC against the entry it
 * matched, refresh the entry's roll-up, and notify the filer once for each
 * new current status that needs them. Groupings for another entry number
 * (an SO can carry several notifications) are left alone.
 */
export async function recordPgaStatuses(opts: {
  docId: string;
  inboundMessageId: string;
  application: string | null;
  lines: string[];
  entryNumber?: string;
}): Promise<number> {
  const groups = pgaGroupsFrom(opts.application, opts.lines)
    .filter((g) => g.agencyCode && (!opts.entryNumber || !g.entryNumber || g.entryNumber === opts.entryNumber));
  if (groups.length === 0) return 0;

  const doc = await prisma.abiDocument.findUnique({ where: { id: opts.docId }, select: { id: true, orgId: true, entryNumber: true, mbolNumber: true } });
  if (!doc) return 0;
  const source = (opts.application ?? '').trim();

  const created: string[] = [];
  for (const g of groups) {
    const at = actionInstant(g.actionDate, g.actionTime);
    const pn = g.details.find((d) => d.qualifier === '01')?.number;
    const data: Prisma.PgaStatusEventUncheckedCreateInput = {
      orgId: doc.orgId,
      abiDocumentId: doc.id,
      inboundMessageId: opts.inboundMessageId,
      source,
      agencyCode: g.agencyCode,
      programCode: g.programCode ?? null,
      cbpLineStart: g.cbpLineStart ?? null,
      cbpLineEnd: g.cbpLineEnd ?? null,
      pgaLineStart: g.pgaLineStart ?? null,
      pgaLineEnd: g.pgaLineEnd ?? null,
      lineStatusCode: g.lineStatusCode ?? null,
      reasonCode: g.reasonCode ?? null,
      entryStatusCode: g.entryStatusCode ?? null,
      entryStatusText: g.entryStatusText ?? null,
      documentTypeCode: g.documentTypeCode ?? null,
      holdType: g.holdType ?? null,
      actionAt: at ?? new Date(),
      details: g.details as unknown as Prisma.InputJsonValue,
      comments: g.comments,
      pnConfirmation: pn ?? null,
      dedupeKey: dedupeKeyOf(doc.id, g, at, opts.inboundMessageId),
    };
    try {
      const row = await prisma.pgaStatusEvent.create({ data, select: { id: true } });
      created.push(row.id);
    } catch (err) {
      if ((err as { code?: string })?.code !== 'P2002') throw err;
    }
  }

  // A message handled again after a failure half way finds its own rows here and
  // finishes the job; the same news in another message has none, and stays quiet.
  const events = await prisma.pgaStatusEvent.findMany({ where: { abiDocumentId: doc.id } });
  if (!events.some((e) => e.inboundMessageId === opts.inboundMessageId)) return 0;
  const current = currentByLine(events);
  const summary = summarize(current);
  await prisma.abiDocument.update({ where: { id: doc.id }, data: { pgaSummary: (summary ?? undefined) as Prisma.InputJsonValue | undefined } });

  const ref = doc.entryNumber || doc.mbolNumber || doc.id.slice(0, 8);
  for (const e of current.filter((x) => x.inboundMessageId === opts.inboundMessageId)) {
    const view = pgaStatusView(e);
    if (view.category !== 'action') continue;
    const comments = (e.comments as string[]).filter(Boolean).join(' ');
    await notifyOrThrow({
      kind: 'pga_status',
      audience: { orgId: doc.orgId, roles: ['OPERATOR', 'ADMIN', 'OWNER'] },
      title: `${view.label}: entry ${ref}`,
      message: [`${view.label} on entry ${ref}${e.cbpLineStart ? `, line ${e.cbpLineStart}` : ''}.`, view.note, comments && `${agencyName(e.agencyCode)}: ${comments}`]
        .filter(Boolean).join(' '),
      linkUrl: `/abi-documents/${doc.id}`,
      metadata: { entryNumber: ref, agencyCode: e.agencyCode, lineStatusCode: e.lineStatusCode, reasonCode: e.reasonCode },
      abiDocumentId: doc.id,
      dedupeKey: `pga_${e.id}`,
    });
  }
  logger.info({ docId: doc.id, stored: created.length, state: summary?.state }, '[CBP] Agency status recorded');
  return created.length;
}

// ── Timeline for the entry page ────────────────────────────

/** FDA takes documents, and answers about exams, in its own system (IOM6 6.2.3): the inbox links there. */
export const FDA_ITACS_URL = 'https://www.accessdata.fda.gov/scripts/itacs/';
const ITACS_CODES = new Set(['10', '11', '15']);

type StoredEvent = Awaited<ReturnType<typeof prisma.pgaStatusEvent.findMany>>[number];

export interface PgaEventView extends PgaStatusView {
  id: string;
  source: string;
  actionAt: string;
  receivedAt: string;
  lineStatusCode: string | null;
  reasonCode: string | null;
  entryStatusCode: string | null;
  entryStatusText: string | null;
  comments: string[];
  /** Where to answer, when the agency answers outside ABI. */
  answerAt?: { label: string; url: string };
}

export interface PgaLineTimeline {
  key: string;
  agencyCode: string;
  agencyName: string;
  programCode: string | null;
  cbpLineStart: number | null;
  cbpLineEnd: number | null;
  pgaLineStart: number | null;
  pgaLineEnd: number | null;
  pnConfirmation: string | null;
  current: PgaEventView;
  /** Every status for the line, newest first (the current one included). */
  history: PgaEventView[];
}

function eventView(e: StoredEvent): PgaEventView {
  const view = pgaStatusView(e);
  const answerAt = e.agencyCode === 'FDA' && e.lineStatusCode && ITACS_CODES.has(e.lineStatusCode)
    ? { label: 'Open FDA ITACS', url: FDA_ITACS_URL }
    : undefined;
  return {
    ...view,
    id: e.id,
    source: e.source,
    actionAt: e.actionAt.toISOString(),
    receivedAt: e.receivedAt.toISOString(),
    lineStatusCode: e.lineStatusCode,
    reasonCode: e.reasonCode,
    entryStatusCode: e.entryStatusCode,
    entryStatusText: e.entryStatusText,
    comments: (e.comments as string[]) ?? [],
    ...(answerAt && { answerAt }),
  };
}

const newestFirst = (a: StoredEvent, b: StoredEvent) => +b.actionAt - +a.actionAt || +b.receivedAt - +a.receivedAt;

/** The entry's agency statuses: one timeline per line, the roll-up on top. */
export function pgaTimeline(events: StoredEvent[]): { summary: PgaSummary | null; lines: PgaLineTimeline[] } {
  const current = currentByLine(events);
  return {
    summary: summarize(current),
    lines: current.map((c) => {
      const key = lineKey(c);
      const history = events.filter((e) => lineKey(e) === key).sort(newestFirst);
      return {
        key,
        agencyCode: c.agencyCode,
        agencyName: agencyName(c.agencyCode),
        programCode: c.programCode,
        cbpLineStart: c.cbpLineStart,
        cbpLineEnd: c.cbpLineEnd,
        pgaLineStart: c.pgaLineStart,
        pgaLineEnd: c.pgaLineEnd,
        pnConfirmation: history.find((e) => e.pnConfirmation)?.pnConfirmation ?? null,
        current: eventView(c),
        history: history.map(eventView),
      };
    }),
  };
}
