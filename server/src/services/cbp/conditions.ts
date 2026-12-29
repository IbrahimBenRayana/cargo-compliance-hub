/**
 * CBP condition catalog (audit BNA-08, FNA-10): one place that turns a CBP
 * condition into what a user sees, built only from CBP's official tables:
 *   - entry summary (AX): ACE CATAIR Error Dictionary (refdata/aeErrorDictionary)
 *   - batch control (X1): CATAIR Batch & Block Control condition codes
 *   - ISF (SF90) message types and SA status-advisory dispositions
 *   - in-bond QT95/WT95 messages and NS30 status dispositions (CATAIR In-Bond)
 *   - cargo release SX conditions (Cargo Release Condition Codes) and SO60
 *     status dispositions (CATAIR SO chapter)
 * CBP's narrative is always kept; nothing here is invented. Batch-control
 * conditions are about our transmission or authorization, not the filer's
 * data, so they are flagged for operations.
 */
import { AE_ERROR_DICTIONARY, AE_ERROR_DICTIONARY_VERSION } from '../../abi-engine/refdata/aeErrorDictionary.js';
import { CONDITION_CODES } from '../../abi-engine/envelope/conditionCodes.js';
import { SF90_MESSAGE_TYPES, SA_DISPOSITION_CODES } from '../../abi-engine/isf/recordDefs.js';
import { NARRATIVE_MESSAGE_TYPES } from '../../abi-engine/inbond/recordDefs.js';
import { SO60_DISPOSITION_CODES } from '../../abi-engine/cargoRelease/recordDefs.js';

export type ConditionSource = 'entry-summary' | 'batch' | 'isf' | 'isf-advisory' | 'inbond' | 'inbond-status' | 'cargo-release' | 'cargo-release-status' | 'entry-summary-status';

/** AX condition severities (AE output E0/E1 records). */
export const SEVERITY_LABELS: Record<string, string> = {
  F: 'Fatal: must be corrected',
  W: 'Warning: accepted, review recommended',
  P: 'PGA message',
  I: 'Informational',
};

export interface CbpConditionView {
  source: ConditionSource;
  code: string;
  severity?: string;
  /** CBP's own short text. */
  narrative: string;
  /** CBP's explanation of the rule, when published. */
  explanation?: string;
  /** Plain-language "what this means for you / what to do", where we know it. */
  guidance?: string;
  /** True when CBP will not accept the transaction until it is fixed. */
  blocking: boolean;
  /** Who acts on it: the filer (data) or our operations team (transmission/authorization). */
  audience: 'filer' | 'operations';
  reference: string;
}

// ISF bill-match advisories: CBP's wording doesn't say whether to act.
const STILL_MISSING = (days: number) =>
  `The carrier's bill still isn't on file ${days} days after you filed. Check the bill number with the carrier or forwarder, and amend the ISF if it changed.`;
const BILL_TYPE = 'Your ISF gives this bill a different bill type (house or regular) from the carrier\'s manifest. Check the bill type and amend the ISF to match.';
const ADVISORY_GUIDANCE: Record<string, string> = {
  S1: 'CBP matched this ISF to the carrier\'s bill. Nothing to do.',
  S2: 'Normal at this stage: the carrier hasn\'t sent its manifest for this bill yet, and CBP matches them automatically when it does. Nothing to do now.',
  S3: STILL_MISSING(5),
  S4: STILL_MISSING(20),
  S5: STILL_MISSING(30),
  S6: BILL_TYPE, SA: BILL_TYPE, SB: BILL_TYPE, SC: BILL_TYPE,
  S7: 'Another filer has filed an ISF for this bill and importer. Check with your client or forwarder so only one ISF stands.',
};

// Cargo release status notices: CBP's wording doesn't say what to do.
const NO_BILL_MATCH = 'CBP has not matched this entry to the carrier\'s bill. Check the bill number with the carrier or forwarder; CBP cancels entries whose bill never matches.';
export const RELEASE_STATUS_GUIDANCE: Record<string, string> = {
  '23': 'CBP cancelled this entry. It cannot be changed; file a new entry if the goods still need one.',
  '25': 'CBP will cancel this entry in 7 days unless its bill matches. Check the bill number with the carrier or forwarder now.',
  '26': NO_BILL_MATCH,
  '28': NO_BILL_MATCH,
  '96': 'CBP needs a document for this entry. Send it through DIS (Document Imaging System).',
  '84': 'CBP needs a document before it will act on your correction request.',
  '85': 'CBP needs a document before it will act on your cancellation request.',
};

// Foreign importer of record conditions on a release (Cargo Release Condition
// Codes, Dec 15 2026). Warnings become rejections on May 6, 2027 (CSMS #70738275).
const FROM_MAY_6 = 'CBP only warns about this until May 5, 2027; from May 6, 2027 it rejects the entry.';
const NAME_THE_PRINCIPAL = `The broker is the importer of record, so CBP wants the client's importer number (the principal on the power of attorney). ${FROM_MAY_6}`;
const CARGO_RELEASE_GUIDANCE: Record<string, string> = {
  '337': `The importer of record is foreign, and CBP finds neither the importer nor the broker in CTPAT. ${FROM_MAY_6}`,
  '338': NAME_THE_PRINCIPAL,
  '339': `The importer of record is foreign, and CBP finds neither the broker nor the client it acts for in CTPAT. ${FROM_MAY_6}`,
  '340': NAME_THE_PRINCIPAL,
  '341': `CBP does not recognise the client's importer number (the principal on the power of attorney). ${FROM_MAY_6}`,
  '343': 'The entry does not say whether the importer of record is a U.S. or a foreign importer of record. Choose one on the Importer step and send again.',
  '346': NAME_THE_PRINCIPAL,
};

/**
 * Adds today's guidance to conditions stored before it existed (CBP's answers
 * are summarised once, when they arrive).
 */
export function withGuidance<T extends { conditions?: Array<{ source?: string; code?: string; guidance?: string }> }>(parsed: T): T {
  if (!parsed?.conditions) return parsed;
  return {
    ...parsed,
    conditions: parsed.conditions.map((c) =>
      c.source === 'isf-advisory' && !c.guidance && c.code && ADVISORY_GUIDANCE[c.code.toUpperCase()]
        ? { ...c, guidance: ADVISORY_GUIDANCE[c.code.toUpperCase()] }
        : c),
  };
}

function normaliseAeCode(code: string): string {
  const c = code.trim().toUpperCase();
  return /^\d+$/.test(c) ? String(Number(c)).padStart(3, '0') : c;
}

export const CODE_PLACES = ['entry_summary', 'cargo_release', 'isf', 'in_bond', 'not_sure'] as const;
export type CodePlace = (typeof CODE_PLACES)[number];
export interface CodeMeaning { place: Exclude<CodePlace, 'not_sure'>; appearsOn: string; cbpText?: string; explanation?: string; whatToDo?: string }

/**
 * What a code means on each of CBP's lists that has it, for the message it came on. Never a guess: we do not hold the
 * error numbers of ISF, cargo release (a few aside) and in-bond, and they reuse the entry summary's for other things.
 */
export function lookUpCode(code: string, seenOn: CodePlace): CodeMeaning[] {
  const c = code.trim().toUpperCase();
  const on = <T>(list: Record<string, T>, key: string): T | undefined => (Object.prototype.hasOwnProperty.call(list, key) ? list[key] : undefined);
  const two = /^\d$/.test(c) ? `0${c}` : c;
  const summary = on(AE_ERROR_DICTIONARY, normaliseAeCode(c));
  const all: CodeMeaning[] = [
    { place: 'entry_summary', appearsOn: 'Entry summary (7501) error', cbpText: summary?.narrative, explanation: summary?.explanation || undefined },
    { place: 'cargo_release', appearsOn: 'Cargo release (3461) error', whatToDo: on(CARGO_RELEASE_GUIDANCE, c) },
    { place: 'cargo_release', appearsOn: 'Cargo release (3461) status', cbpText: on(SO60_DISPOSITION_CODES, two), whatToDo: on(RELEASE_STATUS_GUIDANCE, two) },
    { place: 'isf', appearsOn: 'ISF answer', cbpText: on(SF90_MESSAGE_TYPES, two) },
    { place: 'isf', appearsOn: 'ISF bill status', cbpText: on(SA_DISPOSITION_CODES, c), whatToDo: on(ADVISORY_GUIDANCE, c) },
    { place: 'in_bond', appearsOn: 'In-bond answer', cbpText: on(NARRATIVE_MESSAGE_TYPES, two) },
  ];
  return all.filter((m) => (m.cbpText || m.whatToDo) && (seenOn === 'not_sure' || m.place === seenOn));
}

export function describeCondition(input: {
  source: Exclude<ConditionSource, 'entry-summary-status'>; // summaryStatus.ts
  code: string;
  severity?: string;
  narrative?: string;
}): CbpConditionView {
  const given = input.narrative?.trim();
  switch (input.source) {
    case 'entry-summary': {
      const code = normaliseAeCode(input.code);
      const entry = AE_ERROR_DICTIONARY[code];
      return {
        source: input.source,
        code,
        severity: input.severity,
        narrative: entry?.narrative || given || `Condition ${code}`,
        explanation: entry?.explanation || undefined,
        blocking: input.severity === undefined ? true : input.severity === 'F',
        audience: 'filer',
        reference: `CBP ACE CATAIR Error Dictionary ${AE_ERROR_DICTIONARY_VERSION}`,
      };
    }
    case 'batch': {
      const code = input.code.trim().toUpperCase();
      return {
        source: input.source,
        code,
        narrative: CONDITION_CODES[code] ?? given ?? `Condition ${code}`,
        blocking: true,
        audience: 'operations',
        reference: 'CBP CATAIR Batch & Block Control, X1 condition codes',
      };
    }
    case 'cargo-release': {
      const code = input.code.trim().toUpperCase();
      return {
        source: input.source,
        code,
        severity: input.severity,
        narrative: given || `Condition ${code}`,
        guidance: CARGO_RELEASE_GUIDANCE[code],
        blocking: input.severity !== 'W',
        audience: 'filer',
        reference: 'CBP ACE Cargo Release Condition Codes',
      };
    }
    case 'isf': {
      const code = input.code.trim();
      return {
        source: input.source,
        code,
        narrative: SF90_MESSAGE_TYPES[code] ?? given ?? `Message type ${code}`,
        explanation: given && SF90_MESSAGE_TYPES[code] ? given : undefined,
        blocking: code === '01' || code === '11',
        audience: 'filer',
        reference: 'CBP CATAIR ISF chapter, SF90 message types',
      };
    }
    case 'isf-advisory': {
      const code = input.code.trim().toUpperCase();
      return {
        source: input.source,
        code,
        narrative: SA_DISPOSITION_CODES[code] ?? given ?? `Disposition ${code}`,
        explanation: given,
        guidance: ADVISORY_GUIDANCE[code],
        blocking: false,
        audience: 'filer',
        reference: 'CBP ISF Status Advisory (SA) dispositions',
      };
    }
    case 'inbond': {
      // QT95/WT95: severity carries the narrative message type (01 reject,
      // 02 accept, 03 accept with warning, INB-53); EA/EB/EY/EZ are
      // structure rejects about our transmission, not the filer's data.
      const code = input.code.trim().toUpperCase();
      const structure = /^E[ABYZ]$/.test(code);
      return {
        source: input.source,
        code,
        severity: input.severity,
        narrative: given || `Message ${code}`,
        explanation: input.severity ? NARRATIVE_MESSAGE_TYPES[input.severity] : undefined,
        blocking: structure || input.severity === '01',
        audience: structure ? 'operations' : 'filer',
        reference: 'CBP CATAIR In-Bond chapter, QT95/WT95 messages',
      };
    }
    case 'cargo-release-status': {
      const code = input.code.trim().toUpperCase();
      return {
        source: input.source,
        code,
        narrative: SO60_DISPOSITION_CODES[code] ?? given ?? `Status ${code}`,
        explanation: given && SO60_DISPOSITION_CODES[code] && given !== SO60_DISPOSITION_CODES[code] ? given : undefined,
        guidance: RELEASE_STATUS_GUIDANCE[code],
        // Shown as needing attention: the entry is, or is about to be, cancelled.
        blocking: code === '23' || code === '25',
        audience: 'filer',
        reference: 'CBP CATAIR Cargo Release Status Notification (SO60) disposition codes',
      };
    }
    case 'inbond-status': {
      const code = input.code.trim().toUpperCase();
      return {
        source: input.source,
        code,
        narrative: `Status notification, disposition ${code}`,
        explanation: given,
        blocking: false,
        audience: 'filer',
        reference: 'CBP CATAIR In-Bond chapter, NS30 disposition (ACE Appendix D / Air Appendix A)',
      };
    }
  }
}
