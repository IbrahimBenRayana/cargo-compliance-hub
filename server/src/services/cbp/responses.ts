/**
 * Normalised CBP responses (native go-live 1.5; audit BNA-07).
 *
 * Each application's response parser has its own shape. summarizeResponse
 * turns any of them into one: a verdict, conditions described from CBP's
 * own tables (services/cbp/conditions) with record pointers, and the keys
 * CBP assigned or echoed (entry number, ISF transaction number), so status
 * changes, notifications and the UI work the same for every filing type.
 */
import { parseAeResponseBatch } from '../../abi-engine/ae/responseParser.js';
import { parseIsfResponseBatch, parseIsfStatusAdvisoryBatch } from '../../abi-engine/isf/responseParser.js';
import { parseCargoReleaseResponseBatch, parseCargoReleaseStatusBatch, type SeRecordError } from '../../abi-engine/cargoRelease/responseParser.js';
import {
  parseInbondResponseBatch,
  parseInbondEventResponseBatch,
  parseInbondStatusBatch,
  type InbondEchoedRecord,
  type InbondMessage,
  type InbondStructureReject,
} from '../../abi-engine/inbond/responseParser.js';
import type { ParsedCondition } from '../../abi-engine/envelope/batch.js';
import { parseUcNotificationBatch } from '../../abi-engine/apps/uc/parser.js';
import { describeSummaryStatus } from './summaryStatus.js';
import { describeCondition, type CbpConditionView } from './conditions.js';

export type ResponseVerdict = 'ACCEPTED' | 'REJECTED' | 'CONDITIONAL' | 'INFO';

export interface ConditionWithPointers extends CbpConditionView {
  /** Where CBP says the problem is (e.g. LINITM 001, TARIFF 8507600020). */
  pointers?: { type: string; text: string }[];
}

/** MMDDYY → Date (UTC), or undefined when CBP sent no usable date. */
export function cbpDate(mmddyy: string): Date | undefined {
  const m = /^(\d{2})(\d{2})(\d{2})$/.exec(mmddyy.trim());
  if (!m) return undefined;
  const d = new Date(Date.UTC(2000 + Number(m[3]), Number(m[1]) - 1, Number(m[2])));
  return Number.isNaN(d.getTime()) ? undefined : d;
}

export const formatCbpDate = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

/** One CBP status notice, on a cargo release (SO60) or an entry summary (UC), in CBP's words. */
export interface StatusNotice {
  code: string;
  /** MMDDYY and HHMM, as CBP sent them; a UC has no time. */
  date: string;
  time: string;
  narrative: string;
  documentType?: string;
  /** UC only: CBP's number for its request (Action Identification Number), which a document sent for it repeats. */
  requestNumber?: string;
  /** UC only: a CBP officer made it. What CBP's system made can come again as a courtesy copy, with its number (ESS-23, Note 2). */
  manual?: true;
  releaseDate?: string;
  /** What set the release date; 99 is CBP removing it. */
  releaseOrigin?: string;
  /** UC only: what to tell the entry's people; none when there is nothing for them to do. */
  title?: string;
}

export interface ResponseSummary {
  application: string;
  verdict: ResponseVerdict;
  conditions: ConditionWithPointers[];
  keys: { entryNumber?: string; isfTransactionNumber?: string; inbondNumber?: string };
  /** CBP's disposition text, when there is one. */
  narrative?: string;
  /** SO and UC: CBP's status notices, in the order CBP sent them. */
  notices?: StatusNotice[];
  /** SO only: CBP's reason (SO20 RSN/CMT) when it rejects a request. */
  reason?: string;
  /** Set when the message could not be parsed; it is kept for review. */
  parseError?: string;
}

function envelopeConditions(conds: ParsedCondition[]): ConditionWithPointers[] {
  return conds.map((c) => describeCondition({ source: 'batch', code: c.conditionCode, severity: c.severity }));
}

/**
 * Never throws: a malformed message is deterministic, so retrying cannot
 * help. It becomes INFO with parseError and stays visible for review.
 */
export function summarizeResponse(application: string | null, lines: string[]): ResponseSummary {
  const app = (application ?? '').trim();
  try {
    return summarize(app, lines);
  } catch (err) {
    return { application: app, verdict: 'INFO', conditions: [], keys: {}, parseError: err instanceof Error ? err.message : String(err) };
  }
}

function summarize(app: string, lines: string[]): ResponseSummary {
  switch (app) {
    case 'AX': {
      const r = parseAeResponseBatch(lines);
      if (r.batchRejected) return { application: app, verdict: 'REJECTED', conditions: envelopeConditions(r.envelopeConditions), keys: {} };
      const s = r.summaries[0];
      // CBP can name an entry more than once: all of that is one answer.
      const all = r.summaries.filter((x) => x === s || (x.entryNumber && x.entryNumber === s.entryNumber && x.entryFilerCode === s.entryFilerCode));
      const disposition = all.map((x) => x.disposition).filter(Boolean).pop();
      const conditions: ConditionWithPointers[] = all.flatMap((x) => x.conditions).map((c) => ({
        ...describeCondition({ source: 'entry-summary', code: c.conditionCode, severity: c.severity, narrative: c.narrative }),
        pointers: c.references.map((ref) => ({ type: ref.type, text: ref.text })),
      }));
      const verdict: ResponseVerdict = !disposition ? 'CONDITIONAL' : disposition.accepted ? 'ACCEPTED' : 'REJECTED';
      const entryNumber = s?.entryFilerCode && s.entryNumber ? `${s.entryFilerCode}${s.entryNumber}` : undefined;
      return { application: app, verdict, conditions, keys: { entryNumber }, narrative: disposition?.narrative };
    }
    case 'SN': {
      const r = parseIsfResponseBatch(lines);
      if (r.batchRejected) return { application: app, verdict: 'REJECTED', conditions: envelopeConditions(r.envelopeConditions), keys: {} };
      const f = r.filings[0];
      const conditions: ConditionWithPointers[] = (f?.echoedRecords ?? []).flatMap((rec) =>
        rec.errors.map((e) => ({
          ...describeCondition({ source: 'isf', code: e.errorCode ?? e.messageTypeCode, narrative: e.narrative }),
          blocking: e.messageTypeCode === '11',
          pointers: [{ type: rec.recordId, text: rec.raw.slice(4, 40).trim() }],
        })),
      );
      const verdict: ResponseVerdict = !f?.disposition ? 'CONDITIONAL' : f.accepted ? 'ACCEPTED' : 'REJECTED';
      return { application: app, verdict, conditions, keys: { isfTransactionNumber: f?.isfTransactionNumber }, narrative: f?.disposition?.narrative };
    }
    case 'SA': {
      const r = parseIsfStatusAdvisoryBatch(lines);
      const a = r.advisories[0];
      const conditions = (a?.bills ?? []).map((b) => ({
        ...describeCondition({ source: 'isf-advisory', code: b.dispositionCode, narrative: b.remarks }),
        pointers: [{ type: 'BILL', text: b.billNumber }],
      }));
      return { application: app, verdict: 'INFO', conditions, keys: { isfTransactionNumber: a?.isfTransactionNumber } };
    }
    case 'SX': {
      const r = parseCargoReleaseResponseBatch(lines);
      if (r.batchRejected) return { application: app, verdict: 'REJECTED', conditions: envelopeConditions(r.envelopeConditions), keys: {} };
      const t = r.transactions[0];
      const verdict: ResponseVerdict = !t?.disposition ? 'CONDITIONAL' : t.accepted ? 'ACCEPTED' : 'REJECTED';
      const entryNumber = t?.entryFilerCode && t.entryNumber ? `${t.entryFilerCode}${t.entryNumber}` : undefined;
      const conditions: ConditionWithPointers[] = [
        ...(t?.unattachedErrors ?? []).map((e) => releaseCondition(e)),
        ...(t?.echoedRecords ?? []).flatMap((rec) =>
          rec.errors.map((e) => ({ ...releaseCondition(e), pointers: [{ type: rec.recordId, text: rec.raw.slice(4, 40).trim() }] }))),
      ];
      return { application: app, verdict, conditions, keys: { entryNumber }, narrative: t?.disposition?.narrative };
    }
    case 'SO': {
      const r = parseCargoReleaseStatusBatch(lines);
      const n = r.notifications[0];
      const entryNumber = n?.entryFilerCode && n.entryNumber ? `${n.entryFilerCode.trim()}${n.entryNumber.trim()}` : undefined;
      const notices: StatusNotice[] = (n?.releaseDispositions ?? []).map((d) => ({
        code: d.code.trim(),
        date: d.date,
        time: d.time,
        narrative: d.narrative.trim(),
        ...(d.documentType?.trim() && { documentType: d.documentType.trim() }),
        ...(d.releaseDate?.trim() && { releaseDate: d.releaseDate.trim() }),
        ...(d.releaseOrigin?.code.trim() && { releaseOrigin: d.releaseOrigin.code.trim() }),
      }));
      const reason = (n?.references ?? [])
        .filter((ref) => ref.qualifier === 'RSN' || ref.qualifier === 'CMT')
        .map((ref) => ref.meaning && ref.qualifier === 'RSN' ? ref.meaning : ref.value.trim())
        .filter(Boolean)
        .join('; ');
      const conditions = notices.map((x) => {
        const c = describeCondition({ source: 'cargo-release-status', code: x.code, narrative: x.narrative });
        const on = cbpDate(x.date);
        return on ? { ...c, explanation: [c.explanation, `From CBP, ${formatCbpDate(on)}`].filter(Boolean).join('. ') } : c;
      });
      return { application: app, verdict: 'INFO', conditions, keys: { entryNumber }, notices, ...(reason && { reason }) };
    }
    case 'UC': {
      const r = parseUcNotificationBatch(lines);
      if (r.batchRejected) return { application: app, verdict: 'INFO', conditions: envelopeConditions(r.envelopeConditions), keys: {} };
      const n = r.notifications[0];
      const entryNumber = n?.entryFilerCode && n.entryNumber ? `${n.entryFilerCode}${n.entryNumber}` : undefined;
      if (!entryNumber) return { application: app, verdict: 'INFO', conditions: [], keys: {} };
      const { condition, title } = describeSummaryStatus(n, entryNumber);
      const notice: StatusNotice = { code: condition.code, date: n.dateOfAction ?? '', time: '', narrative: condition.narrative, ...(title && { title }), ...(n.cbpAction?.actionIdentificationNumber?.trim() && { requestNumber: n.cbpAction.actionIdentificationNumber.trim() }), ...(n.manual && { manual: true as const }) };
      return { application: app, verdict: 'INFO', conditions: [condition], keys: { entryNumber }, notices: [notice] };
    }
    case 'QT': {
      const r = parseInbondResponseBatch(lines);
      const rejected = inbondRejected(r.batchRejected, r.envelopeConditions, r.structureRejects);
      if (rejected) return { application: app, ...rejected };
      const q = r.inBonds[0];
      const records = q ? [...q.headerRecords, ...q.bills.flatMap((b) => b.echoedRecords)] : [];
      const disposition = q?.disposition ?? q?.bills[q.bills.length - 1]?.disposition;
      const verdict: ResponseVerdict = !q || !disposition ? 'CONDITIONAL' : q.accepted ? 'ACCEPTED' : 'REJECTED';
      return {
        application: app, verdict, conditions: inbondConditions(records),
        keys: { inbondNumber: q?.inBondNumber?.trim() || undefined }, narrative: disposition?.narrative,
      };
    }
    case 'WT': {
      const r = parseInbondEventResponseBatch(lines);
      const rejected = inbondRejected(r.batchRejected, r.envelopeConditions, r.structureRejects);
      if (rejected) return { application: app, ...rejected };
      const e = r.events[0];
      const verdict: ResponseVerdict = !e?.disposition ? 'CONDITIONAL' : e.accepted ? 'ACCEPTED' : 'REJECTED';
      return {
        application: app, verdict, conditions: inbondConditions(e?.echoedRecords ?? []),
        keys: { inbondNumber: e?.inBondNumber?.trim() || undefined }, narrative: e?.disposition?.narrative,
      };
    }
    case 'NS': {
      const r = parseInbondStatusBatch(lines);
      const n = r.notifications[0];
      const inbondNumber = n?.header?.kind === 'inbond' ? n.header.inBondNumber.trim() : undefined;
      const conditions = r.notifications.filter((x) => x.dispositionCode).map((x) => ({
        ...describeCondition({ source: 'inbond-status', code: x.dispositionCode!, narrative: x.remarks.join(' ').trim() || undefined }),
        pointers: x.billNumber ? [{ type: 'BILL', text: `${x.billIssuerCode ?? ''} ${x.billNumber}`.trim() }] : undefined,
      }));
      return { application: app, verdict: 'INFO', conditions, keys: { inbondNumber: inbondNumber || undefined } };
    }
    default:
      return { application: app, verdict: 'INFO', conditions: [], keys: {} };
  }
}

/** SE90 record level: 11 = record rejected, 13 = accepted with a warning. */
function releaseCondition(e: SeRecordError): CbpConditionView {
  return describeCondition({ source: 'cargo-release', code: e.errorCode ?? e.messageTypeCode, severity: e.messageTypeCode === '11' ? 'F' : 'W', narrative: e.narrative });
}

/** A rejected envelope or an EA/EB/EY/EZ structure reject: CBP never read the in-bond itself. */
function inbondRejected(
  batchRejected: boolean,
  envelope: ParsedCondition[],
  structure: InbondStructureReject[],
): Omit<ResponseSummary, 'application'> | null {
  if (!batchRejected && structure.length === 0) return null;
  return {
    verdict: 'REJECTED',
    conditions: [
      ...envelopeConditions(envelope),
      ...structure.map((x) => describeCondition({ source: 'inbond', code: x.recordId, narrative: x.narrative })),
    ],
    keys: {},
  };
}

/** Rejections and warnings in CBP's words, pointing at the echoed record (acceptances are the disposition). */
function inbondConditions(records: InbondEchoedRecord[]): ConditionWithPointers[] {
  return records.flatMap((rec) =>
    rec.messages
      .filter((m: InbondMessage) => m.typeCode !== '02')
      .map((m) => ({
        ...describeCondition({ source: 'inbond', code: m.messageId, severity: m.typeCode, narrative: m.narrative }),
        pointers: [{ type: rec.recordId, text: inbondPointer(rec) }],
      })),
  );
}

function inbondPointer(rec: InbondEchoedRecord): string {
  const v = rec.values;
  if (v.billNumber) return `${v.billIssuerCode ?? ''} ${v.billNumber}`.trim();
  if (v.inBondNumber) return v.inBondNumber.trim();
  return rec.raw.slice(2, 40).trim();
}
