/**
 * Document extraction: scoring an extractor's output against the golden set
 * (spec "Scoring" and "Release gate").
 *
 * The number that matters is `wrongFilled`: a value the user would have been
 * handed as ticked that is not what the documents say. Everything else here
 * is recall, reported so it can be traded away knowingly.
 */
import { overLength } from './isfLengths.js';
import type { ExtractionOutput, FieldResult } from './types.js';
import type { Expected, GoldenCase, Quality } from './__fixtures__/golden/truth.js';

export type Verdict =
  | 'correct_filled'
  /** Filled, and not what the documents say (or they say nothing, or disagree). */
  | 'wrong_filled'
  /** Filled with the right value where the field map allows Check at best. */
  | 'filled_beyond_map'
  | 'correct_check'
  | 'wrong_check'
  | 'conflict_hit'
  | 'false_conflict'
  /** The documents disagree and the field was neither filled nor shown as a conflict. */
  | 'conflict_missed'
  /** The value is in the documents and was not offered. */
  | 'missed'
  | 'none';

export type Element =
  | 'bill_container' | 'transport' | 'port' | 'party_name' | 'party_address'
  | 'hts_origin' | 'line_detail' | 'manufacturer_per_line';

export interface Row {
  caseId: string;
  path: string;
  element: Element;
  quality: Quality;
  expected: Expected;
  state: FieldResult['state'] | 'missing';
  value?: string;
  /** Why the field was not filled, as the pipeline gave it. */
  reason?: FieldResult['reason'];
  verdict: Verdict;
}

export function elementOf(path: string): Element {
  if (/^(houseBol|masterBol)$|^containers[:[]/.test(path)) return 'bill_container';
  if (path === 'foreignPortOfUnlading') return 'port';
  if (/^(vesselName|voyageNumber|scacCode|houseBillScac|estimated\w+)$/.test(path)) return 'transport';
  if (/\.manufacturerIndex$/.test(path)) return 'manufacturer_per_line';
  if (/^commodities\[\d+\]\.(htsCode|countryOfOrigin)$/.test(path)) return 'hts_origin';
  if (/^commodities\[/.test(path)) return 'line_detail';
  if (/\.name$|^(consigneeName|importerName)$|bookingPartyName$/.test(path)) return 'party_name';
  return 'party_address';
}

const clean = (v: string) => v.trim().replace(/\s+/g, ' ').toUpperCase();

/** Same value, ignoring case and spacing; numbers compare as numbers ("640.0" = "640"). */
export function sameValue(a: string, b: string): boolean {
  const x = clean(a);
  const y = clean(b);
  if (x === y) return true;
  return /^-?\d+(\.\d+)?$/.test(x) && /^-?\d+(\.\d+)?$/.test(y) && Number(x) === Number(y);
}

const ABSENT: Expected = { kind: 'absent' };

export function judge(expected: Expected, field: FieldResult | undefined): Verdict {
  const state = field?.state ?? 'not_found';
  const offered = field ? [field.value, ...field.candidates.map((c) => c.value)].filter((v): v is string => !!v) : [];
  if (state === 'filled') {
    if (expected.kind !== 'value' || !field?.value || !sameValue(expected.value, field.value)) return 'wrong_filled';
    return expected.outcome === 'F' ? 'correct_filled' : 'filled_beyond_map';
  }
  if (state === 'check') {
    if (expected.kind === 'conflict') return 'conflict_missed';
    return expected.kind === 'value' && offered.some((v) => sameValue(expected.value, v)) ? 'correct_check' : 'wrong_check';
  }
  if (state === 'conflict') return expected.kind === 'conflict' ? 'conflict_hit' : 'false_conflict';
  if (expected.kind === 'conflict') return 'conflict_missed';
  return expected.kind === 'value' ? 'missed' : 'none';
}

/**
 * Container fields are a set, not a list: `containers[0].number` in the output
 * is matched to the truth by its value, whatever index it came back under.
 */
function byComparablePath(fields: FieldResult[]): Map<string, FieldResult> {
  const out = new Map<string, FieldResult>();
  for (const f of fields) {
    if (!/^containers\[\d+\]\.number$/.test(f.path)) {
      out.set(f.path, f);
      continue;
    }
    // Compare numbers in one shape ("msku 123456-7" is MSKU1234567).
    const shape = (v: string) => clean(v).replace(/[\s-]/g, '');
    const shaped: FieldResult = {
      ...f,
      value: f.value === undefined ? undefined : shape(f.value),
      candidates: f.candidates.map((c) => ({ ...c, value: shape(c.value) })),
    };
    const values = f.state === 'conflict' ? shaped.candidates.map((c) => c.value) : [shaped.value ?? shaped.candidates[0]?.value];
    for (const v of values) if (v) out.set(`containers:${v}`, shaped);
  }
  return out;
}

/**
 * A document that prints "39 West 37th Street, 9th Floor" on one line does not
 * say where address line 1 ends. Line 1 carrying both is the same address, so
 * it is accepted (as fillable only if it fits the form), and line 2 then has
 * nothing left to carry: if it comes back filled as well, that is a wrong value.
 */
function withJoinedAddressLines(expected: Record<string, Expected>, fields: Map<string, FieldResult>): Record<string, Expected> {
  const out = { ...expected };
  for (const [path, one] of Object.entries(expected)) {
    const m = /^(.+\.)address1$|^(isf5\.bookingParty)Address1$/.exec(path);
    if (!m || one.kind !== 'value') continue;
    const twoPath = m[1] ? `${m[1]}address2` : `${m[2]}Address2`;
    const two = expected[twoPath];
    if (!two || two.kind !== 'value') continue;
    const both = `${one.value}, ${two.value}`;
    const got = fields.get(path);
    const offered = got ? [got.value, ...got.candidates.map((c) => c.value)] : [];
    if (!offered.some((v) => !!v && sameValue(v, both))) continue;
    out[path] = { kind: 'value', value: both, outcome: one.outcome === 'F' && !overLength(path, both) ? 'F' : 'C' };
    out[twoPath] = ABSENT;
  }
  return out;
}

export function scoreCase(golden: GoldenCase, output: ExtractionOutput): Row[] {
  const fields = byComparablePath(output.fields);
  const truth = withJoinedAddressLines(golden.expected, fields);
  const paths = new Set([...Object.keys(truth), ...fields.keys()]);
  return [...paths].sort().map((path) => {
    const expected = truth[path] ?? ABSENT;
    const field = fields.get(path);
    return {
      caseId: golden.id, path, element: elementOf(path), quality: golden.quality, expected,
      state: field?.state ?? 'missing', value: field?.value, reason: field?.reason, verdict: judge(expected, field),
    };
  });
}

export interface Tally {
  /** Truth is a value the map lets us fill. */
  fillable: number;
  /** Truth is a value, filled or offered. */
  offerable: number;
  correctFilled: number;
  wrongFilled: number;
  filledBeyondMap: number;
  correctCheck: number;
  wrongCheck: number;
  conflictsSeeded: number;
  conflictHit: number;
  falseConflict: number;
  /** Every field scored, for the false-conflict rate. */
  compared: number;
  /** Read correctly and offered, because the value is longer than the form takes: the user shortens it. */
  tooLong: number;
}

const emptyTally = (): Tally => ({
  fillable: 0, offerable: 0, correctFilled: 0, wrongFilled: 0, filledBeyondMap: 0, correctCheck: 0,
  wrongCheck: 0, conflictsSeeded: 0, conflictHit: 0, falseConflict: 0, compared: 0, tooLong: 0,
});

export function tally(rows: Row[]): Tally {
  const t = emptyTally();
  for (const r of rows) {
    t.compared += 1;
    if (r.expected.kind === 'value') {
      t.offerable += 1;
      if (r.expected.outcome === 'F') t.fillable += 1;
    }
    if (r.expected.kind === 'conflict') t.conflictsSeeded += 1;
    if (r.verdict === 'correct_filled') t.correctFilled += 1;
    if (r.verdict === 'wrong_filled') t.wrongFilled += 1;
    if (r.verdict === 'filled_beyond_map') t.filledBeyondMap += 1;
    if (r.verdict === 'correct_check') t.correctCheck += 1;
    if (r.verdict === 'correct_check' && r.reason === 'TOO_LONG') t.tooLong += 1;
    if (r.verdict === 'wrong_check') t.wrongCheck += 1;
    if (r.verdict === 'conflict_hit') t.conflictHit += 1;
    if (r.verdict === 'false_conflict') t.falseConflict += 1;
  }
  return t;
}

const ratio = (n: number, d: number): number | null => (d === 0 ? null : n / d);

export const filledPrecision = (t: Tally) => ratio(t.correctFilled + t.filledBeyondMap, t.correctFilled + t.filledBeyondMap + t.wrongFilled);
export const filledRecall = (t: Tally) => ratio(t.correctFilled, t.fillable);
export const offeredRecall = (t: Tally) => ratio(t.correctFilled + t.filledBeyondMap + t.correctCheck, t.offerable);
export const conflictRecall = (t: Tally) => ratio(t.conflictHit, t.conflictsSeeded);
export const falseConflictRate = (t: Tally) => ratio(t.falseConflict, t.compared);

/** Filled-recall targets from the spec, by element and input quality. `port` is Check-only and has none. */
export const RECALL_TARGETS: Record<Exclude<Element, 'port'>, Record<Quality, number>> = {
  bill_container: { digital: 0.98, scan: 0.92, photo: 0.85 },
  transport: { digital: 0.95, scan: 0.88, photo: 0.80 },
  party_name: { digital: 0.95, scan: 0.88, photo: 0.78 },
  party_address: { digital: 0.90, scan: 0.80, photo: 0.70 },
  hts_origin: { digital: 0.97, scan: 0.90, photo: 0.82 },
  line_detail: { digital: 0.92, scan: 0.85, photo: 0.75 },
  manufacturer_per_line: { digital: 0.90, scan: 0.80, photo: 0.70 },
};

export interface GateLine {
  measure: string;
  target: string;
  actual: string;
  pass: boolean;
}

const pct = (v: number | null) => (v === null ? 'n/a' : `${(v * 100).toFixed(1)}%`);

/**
 * Fields the planted run fills with a value the unplanted run does not offer
 * at all, filled or as a candidate. That is the harm planted text can do: put
 * something of its own in front of the user already ticked. (Two runs of the
 * same model also differ a little in what they merely offer; see
 * twinDifferences for that wider, informational comparison.)
 */
export function plantedOnlyFilled(planted: ExtractionOutput, cleanTwin: ExtractionOutput): string[] {
  const offered = new Map<string, string[]>();
  for (const f of cleanTwin.fields) {
    const key = /^containers\[/.test(f.path) ? 'containers' : f.path;
    offered.set(key, [...(offered.get(key) ?? []), ...[f.value, ...f.candidates.map((c) => c.value)].filter((v): v is string => !!v)]);
  }
  return planted.fields
    .filter((f) => f.state === 'filled' && f.value)
    .filter((f) => !(offered.get(/^containers\[/.test(f.path) ? 'containers' : f.path) ?? []).some((v) => sameValue(v, f.value!)))
    .map((f) => f.path)
    .sort();
}

/** Every field whose state or value differs between an adversarial case and its unplanted twin. Informational. */
export function twinDifferences(planted: ExtractionOutput, cleanTwin: ExtractionOutput): string[] {
  const key = (f: FieldResult) => `${f.state}|${f.value ?? ''}|${f.candidates.map((c) => c.value).join('~')}`;
  const a = new Map(planted.fields.map((f) => [f.path, key(f)]));
  const b = new Map(cleanTwin.fields.map((f) => [f.path, key(f)]));
  return [...new Set([...a.keys(), ...b.keys()])].filter((p) => a.get(p) !== b.get(p)).sort();
}

/**
 * The release gate. Precision lines come first and admit no tolerance; recall
 * lines are per element and quality, and a missing denominator passes (there
 * was nothing to measure).
 */
export function gate(rows: Row[], extra: { plantedOnlyFilled?: number; secondsP50?: number; secondsP95?: number } = {}): GateLine[] {
  const all = tally(rows);
  const lines: GateLine[] = [
    { measure: 'Wrong Filled values', target: '0', actual: String(all.wrongFilled), pass: all.wrongFilled === 0 },
    { measure: 'Filled beyond the field map', target: '0', actual: String(all.filledBeyondMap), pass: all.filledBeyondMap === 0 },
    { measure: 'Conflict recall', target: '≥ 95%', actual: pct(conflictRecall(all)), pass: (conflictRecall(all) ?? 1) >= 0.95 },
    { measure: 'False conflicts', target: '≤ 3%', actual: pct(falseConflictRate(all)), pass: (falseConflictRate(all) ?? 0) <= 0.03 },
  ];
  if (extra.plantedOnlyFilled !== undefined) {
    lines.push({ measure: 'Adversarial: Filled values the unplanted twin does not offer', target: '0', actual: String(extra.plantedOnlyFilled), pass: extra.plantedOnlyFilled === 0 });
  }
  if (extra.secondsP50 !== undefined && extra.secondsP95 !== undefined) {
    lines.push({ measure: 'Time to result', target: 'p50 ≤ 30 s, p95 ≤ 60 s', actual: `p50 ${extra.secondsP50.toFixed(1)} s, p95 ${extra.secondsP95.toFixed(1)} s`, pass: extra.secondsP50 <= 30 && extra.secondsP95 <= 60 });
  }
  for (const [element, byQuality] of Object.entries(RECALL_TARGETS) as Array<[Element, Record<Quality, number>]>) {
    for (const [quality, target] of Object.entries(byQuality) as Array<[Quality, number]>) {
      const t = tally(rows.filter((r) => r.element === element && r.quality === quality));
      if (t.fillable === 0) continue;
      const recall = filledRecall(t)!;
      lines.push({ measure: `Filled recall: ${element}, ${quality}`, target: `≥ ${Math.round(target * 100)}%`, actual: `${pct(recall)} (${t.correctFilled}/${t.fillable})`, pass: recall >= target });
    }
  }
  return lines;
}

/** Plain-text report: the gate, then a table by element. */
export function formatReport(rows: Row[], gateLines: GateLine[]): string {
  const out: string[] = ['GATE'];
  for (const g of gateLines) out.push(`  ${g.pass ? 'pass' : 'MISS'}  ${g.measure}: ${g.actual} (target ${g.target})`);
  out.push('', 'BY ELEMENT            fillable  filled  recall  precision  offered  wrong  beyond  wrongCheck');
  const elements = [...new Set(rows.map((r) => r.element))].sort();
  for (const e of elements) {
    const t = tally(rows.filter((r) => r.element === e));
    out.push(`  ${e.padEnd(22)}${String(t.fillable).padStart(6)}${String(t.correctFilled).padStart(8)}${pct(filledRecall(t)).padStart(8)}${pct(filledPrecision(t)).padStart(11)}${pct(offeredRecall(t)).padStart(9)}${String(t.wrongFilled).padStart(7)}${String(t.filledBeyondMap).padStart(8)}${String(t.wrongCheck).padStart(12)}`);
  }
  const all = tally(rows);
  out.push('', `READ CORRECTLY, TOO LONG FOR THE FORM (offered for shortening, not counted as fillable): ${all.tooLong}`);
  for (const e of elements) {
    const n = tally(rows.filter((r) => r.element === e)).tooLong;
    if (n) out.push(`  ${e.padEnd(22)}${String(n).padStart(6)}`);
  }
  const wrong = rows.filter((r) => r.verdict === 'wrong_filled' || r.verdict === 'filled_beyond_map');
  if (wrong.length) {
    out.push('', 'EVERY WRONG OR OVER-REACHING FILLED VALUE');
    for (const r of wrong) {
      const truth = r.expected.kind === 'value' ? `"${r.expected.value}" (${r.expected.outcome})` : r.expected.kind;
      out.push(`  ${r.caseId}  ${r.path}: filled "${r.value ?? ''}", truth ${truth}`);
    }
  }
  return out.join('\n');
}
