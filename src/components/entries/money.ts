/** What the entry page says about duty, from the stored estimate; no maths of its own beyond sums. */
import type { DutyEstimateResult } from '@/api/client';

export type PricedEntry = Extract<DutyEstimateResult, { estimable: true }>;

/** Program of a chapter 99 heading, as listed in server/src/abi-engine/payload/ch99.ts. */
const PROGRAM: Record<string, string> = {
  '990388': 'Section 301 duty', '990391': 'Section 301 duty', '990305': 'Section 301 duty',
  '990380': 'Section 232 duty', '990381': 'Section 232 duty', '990382': 'Section 232 duty', '990385': 'Section 232 duty', '990394': 'Section 232 duty',
  '990345': 'Section 201 duty',
  '990301': 'IEEPA duty',
};
const REGULAR = 'Regular duty';
const OTHER = 'Other chapter 99 duty';
const ORDER = [REGULAR, 'Section 301 duty', 'Section 232 duty', 'Section 201 duty', 'IEEPA duty', OTHER];

export function dutyByKind(estimate: PricedEntry): { label: string; cents: number }[] {
  const sums = new Map<string, number>([[REGULAR, 0]]);
  for (const { htsNumber, dutyCents } of estimate.lines.flatMap((l) => l.tariffs)) {
    const label = htsNumber.startsWith('99') ? PROGRAM[htsNumber.slice(0, 6)] ?? OTHER : REGULAR;
    sums.set(label, (sums.get(label) ?? 0) + dutyCents);
  }
  const total = [...sums.values()].reduce((a, b) => a + b, 0);
  if (total !== estimate.totals.dutyCents) return [{ label: 'Duty', cents: estimate.totals.dutyCents }];
  return ORDER.filter((label) => sums.has(label)).map((label) => ({ label, cents: sums.get(label)! }));
}
