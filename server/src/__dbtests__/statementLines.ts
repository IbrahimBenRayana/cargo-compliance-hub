/**
 * CBP statement messages (PF, MS) for database tests, built at the positions
 * printed in CBP's chapters. All values are made up.
 */
import { randomUUID } from 'node:crypto';
import { prisma } from '../config/database.js';
import { makeEntry } from './fixtures.js';

export function rec(parts: [number, string][]): string {
  const chars = Array(80).fill(' ');
  for (const [start, text] of parts) for (let i = 0; i < text.length; i++) chars[start - 1 + i] = text[i];
  return chars.join('');
}
export const n11 = (cents: number) => String(cents).padStart(11, '0');
export const envelope = (app: string, body: string[]) => [
  rec([[1, 'A'], [2, '1303S7P'], [14, '011427']]), rec([[1, 'B'], [4, '1303S7P'], [11, app]]), ...body, rec([[1, 'Y'], [4, '1303S7P']]), rec([[1, 'Z'], [2, '1303S7P']]),
];

/** An entry on a statement: its filer code, 7 digits and check digit, duty, and the MPF and HMF CBP lists for it. */
export type Line = { filer: string; entry: string; cents: number; type?: string; mpf?: number; hmf?: number };
const lineTotal = (l: Line) => l.cents + (l.mpf ?? 0) + (l.hmf ?? 0);
const q1 = (l: Line) => rec([[1, 'Q1'], [3, '1303'], [7, l.filer], [12, l.entry], [22, '12-3456789AB'], [34, '011427'], [40, n11(l.cents)], [51, n11(0)], [62, 'N'], [78, '01']]);
const q2 = (l: Line) => rec([[1, 'Q2'], [3, '1303'], [7, l.filer], [12, l.entry], [21, n11(0)], [32, n11(0)], [54, l.type ?? '2'], [55, 'Y']]);
const qa = (l: Line) => (l.mpf || l.hmf ? [rec([[1, 'QA'], [3, '01'], [5, '499'], [8, n11(l.mpf ?? 0)], [19, '501'], [22, n11(l.hmf ?? 0)]])] : []);
const totals = (id: 'Q3' | 'Q5', number: string, filer: string, cents: number) =>
  rec([[1, id], [3, number], [15, '011427'], [21, filer], [38, n11(cents)], [49, n11(0)], [60, n11(0)], [71, '1303']]);
const amount = (id: 'Q4' | 'Q6', cents: number, count: number) => rec([[1, id], [3, n11(0)], [14, n11(0)], [25, n11(cents)], [47, String(count).padStart(5, '0')], [52, '00000']]);

/** A daily or periodic daily statement; `total` overrides CBP's amount due. */
export function pf(number: string, filer: string, lines: Line[], opts: { final?: boolean; deleted?: Line[]; total?: number } = {}) {
  const sum = opts.total ?? lines.reduce((s, l) => s + lineTotal(l), 0);
  return envelope('PF', [
    ...lines.flatMap((l) => [q1(l), q2(l), ...qa(l)]),
    totals('Q3', number, filer, lines.reduce((s, l) => s + l.cents, 0)), amount('Q4', sum, lines.length),
    ...(opts.final ? [totals('Q5', number, filer, sum), amount('Q6', sum, lines.length)] : []),
    ...(opts.deleted ?? []).map((d) => rec([[1, 'Q7'], [3, number], [13, d.filer], [18, d.entry], [26, 'ABI']])),
  ]);
}

const msQ1 = (pds: string, filer: string, cents: number) =>
  rec([[1, 'Q1'], [3, pds], [13, '1303'], [17, filer], [20, '12-3456789AB'], [32, '011427'], [38, '011527'], [44, n11(cents)], [55, n11(0)]]);
const msAmounts = (id: 'Q2' | 'Q4', cents: number) => rec([[1, id], [3, n11(0)], [14, n11(0)], [25, n11(cents)]]);
/** A periodic monthly statement listing these periodic daily statements, due Feb 22 2027. */
export const ms = (number: string, filer: string, pds: [string, number][]) => envelope('MS', [
  ...pds.flatMap(([p, c]) => [msQ1(p, filer, c), msAmounts('Q2', c)]),
  rec([[1, 'Q3'], [3, number], [13, '021727'], [19, '022227'], [25, filer], [28, '12-3456789AB'], [40, n11(pds.reduce((s, [, c]) => s + c, 0))], [51, n11(0)]]),
  msAmounts('Q4', pds.reduce((s, [, c]) => s + c, 0)),
]);

/** A statement number nobody else in this run uses. */
export const numberOf = (letter: string) => `33${String(Math.floor(Math.random() * 1e5)).padStart(5, '0')}${letter}01`;

export function statementMessage(lines: string[], application = 'PF', over: Record<string, unknown> = {}) {
  return prisma.cbpInboundMessage.create({ data: { environment: 'MOCK', mqMessageId: randomUUID().replaceAll('-', ''), rawText: lines.join('\n'), application, ...over } });
}

/** One of the org's entries as it appears on a statement. */
export async function entryOf(orgId: string, userId: string, filer: string, cents: number, fees: { mpf?: number; hmf?: number } = {}): Promise<Line & { docId: string; entryNumber: string }> {
  const doc = await makeEntry(orgId, userId, filer);
  return { filer, entry: doc.entryNumber!.replace(/-/g, '').slice(3), cents, ...fees, docId: doc.id, entryNumber: doc.entryNumber! };
}
