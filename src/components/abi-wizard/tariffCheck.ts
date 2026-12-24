/**
 * "Check additional tariffs" on an entry's Review step: asks the duty
 * calculator's rate lookup about the entry's lines and compares the chapter
 * 99 numbers it returns with the ones on each line. It decides nothing: the
 * filer adds a number, and the server puts the numbers in CBP's order
 * (server/src/abi-engine/payload/ch99.ts).
 */
import type { ABIDocumentDraft, ABIItem, DutyCalcItem, DutyCalcItemResult, DutyCalcRequest, DutyCalcResponse } from '@/api/client';

/** "a", "a and b", "a, b, and c" */
export const list = (words: Array<string | number>) =>
  words.length < 3 ? words.join(' and ') : `${words.slice(0, -1).join(', ')}, and ${words[words.length - 1]}`;

/** 99038803 -> 9903.88.03 */
export const dotted = (n: string) => `${n.slice(0, 4)}.${n.slice(4, 6)}.${n.slice(6)}`;

/** One entry line, numbered the way the entry estimate numbers them. */
export interface RateLine {
  index: number;
  hts: string;
  description: string;
  origin: string;
  currency: string;
  /** Chapter 99 numbers on the line now. */
  numbers: string[];
  /** What is missing before a rate can be looked up. */
  needs: string[];
  shipment?: Pick<DutyCalcRequest, 'entryType' | 'modeOfTransportation' | 'estimatedEntryDate'>;
  goods: DutyCalcItem;
}

export type FailReason = 'unreachable' | 'busy' | 'plan' | 'refused' | 'unreadable' | 'hts' | 'spi' | 'quantity';
export type Outcome = { state: 'answered'; answer: DutyCalcItemResult } | { state: 'failed'; reason: FailReason };

const MAX_LINES = 50; // per request, server/src/schemas/dutyCalculation.ts

const ENTRY_TYPES: Record<string, DutyCalcRequest['entryType']> = { '01': 'formal', '03': 'formal', '11': 'informal' };
/** CATAIR AE Table 3. Mail, hand carried and pipeline have no counterpart in the lookup. */
const MODES: Record<string, DutyCalcRequest['modeOfTransportation']> = {
  '10': 'ocean', '11': 'ocean', '12': 'ocean', '20': 'rail', '21': 'rail', '30': 'truck', '31': 'truck', '40': 'air', '41': 'air',
};

/** Digits only; a padded '9903880300' is the 8-digit heading. */
const digits = (hts: unknown) => {
  const d = String(hts ?? '').replace(/\D/g, '');
  return /^99\d{6}00$/.test(d) ? d.slice(0, 8) : d;
};

/** "1,000.5 KG" -> 1000.5 */
const quantity = (text?: string) => {
  const m = /^\d[\d,]*(?:\.\d+)?/.exec((text ?? '').trim());
  return m ? Number(m[0].replace(/,/g, '')) : undefined;
};

type DraftItem = { [K in keyof ABIItem]?: Partial<ABIItem[K]> | ABIItem[K] };

/** Only what a rate depends on. No description either: the rate goes by HTS number. */
function goodsOf(it: DraftItem): DutyCalcItem {
  const item = it as Partial<ABIItem>;
  const q1 = quantity(item.quantity1);
  const q2 = quantity(item.quantity2);
  return {
    hts: digits(item.htsNumber),
    description: 'Goods',
    totalValue: item.values?.totalValueOfGoods ?? 0,
    ...(q1 !== undefined && { quantity1: q1 }),
    ...(q2 !== undefined && { quantity2: q2 }),
    ...(item.spiClaimCode && { spi: item.spiClaimCode }),
    ...(item.aluminumPercentage && { aluminumPercentage: item.aluminumPercentage }),
    ...(item.steelPercentage && { steelPercentage: item.steelPercentage }),
    ...(item.copperPercentage && { copperPercentage: item.copperPercentage }),
    ...(item.cottonFeeExemption === 'Y' && { isCottonExempt: true }),
    ...(item.autoPartsExemption === 'Y' && { isAutoPartExempt: true }),
    ...(item.otherThanCompletedKitchenParts === 'Y' && { kitchenPartNotComplete: true }),
    ...(item.informationalMaterialsExemption === 'Y' && { isInformationalMaterialExempt: true }),
  };
}

export function rateLines(draft: ABIDocumentDraft): RateLine[] {
  const entryType = ENTRY_TYPES[draft.entryType ?? ''];
  const mode = MODES[draft.modeOfTransport ?? ''];
  const date = /^(\d{4})(\d{2})(\d{2})$/.exec(draft.dates?.entryDate ?? '');
  const items = (draft.manifest ?? []).flatMap((m) => (m?.invoices ?? []).flatMap((inv) => inv?.items ?? []));
  return items.map((it, index) => {
    const goods = goodsOf(it as DraftItem);
    const origin = (it?.origin?.country ?? '').toUpperCase();
    return {
      index,
      hts: goods.hts ?? '',
      description: it?.description ?? '',
      origin,
      currency: (it?.values?.currency || 'USD').toUpperCase(),
      numbers: [...new Set((it?.additionalHtsNumbers ?? []).map(digits))].filter(Boolean),
      needs: [
        !/^\d{10}$/.test(goods.hts ?? '') && 'a 10-digit HTS number',
        !(goods.totalValue > 0) && 'a value',
        !/^[A-Z]{2}$/.test(origin) && 'a country of origin',
        !date && 'an entry date',
        !mode && 'transport by vessel, rail, truck or air',
        !entryType && 'entry type 01, 03 or 11',
      ].filter((n): n is string => !!n),
      ...(entryType && mode && date && {
        shipment: { entryType, modeOfTransportation: mode, estimatedEntryDate: `${date[2]}/${date[3]}/${date[1]}` },
      }),
      goods,
    };
  });
}

/** Changes whenever anything a rate depends on does; adding a chapter 99 number does not. */
export const rateKey = (lines: RateLine[]) =>
  JSON.stringify(lines.map((l) => [l.goods, l.origin, l.currency, l.shipment, l.needs]));

type Calculate = (body: DutyCalcRequest) => Promise<{ data: DutyCalcResponse }>;
interface LookupError { status?: number; body?: { issues?: Array<{ path?: Array<string | number>; message?: string }> } }

function reasonOf(err: unknown): FailReason {
  const status = (err as LookupError | undefined)?.status;
  if (status === 429) return 'busy';
  if (status === 402 || status === 403) return 'plan';
  return status === 400 ? 'refused' : 'unreachable';
}

/** The lines a refusal names, by position in the request. */
function refusedItems(err: unknown): Map<number, FailReason> {
  const out = new Map<number, FailReason>();
  for (const { path, message } of (err as LookupError | undefined)?.body?.issues ?? []) {
    if (!Array.isArray(path) || path[0] !== 'items' || typeof path[1] !== 'number' || out.has(path[1])) continue;
    const field = /special program/i.test(message ?? '') ? 'spi' : String(path[2] ?? '');
    out.set(path[1], field === 'hts' || field === 'spi' ? field : field.startsWith('quantity') ? 'quantity' : 'refused');
  }
  return out;
}

/** Look up the lines that can be; the lookup takes one country and one currency at a time. */
export async function runCheck(lines: RateLine[], notAutoParts: ReadonlySet<number>, calculate: Calculate): Promise<Map<number, Outcome>> {
  const groups = new Map<string, RateLine[]>();
  for (const line of lines) {
    if (line.needs.length > 0 || !line.shipment) continue;
    const key = `${line.origin}|${line.currency}`;
    groups.set(key, [...(groups.get(key) ?? []), line]);
  }
  const out = new Map<number, Outcome>();

  const ask = async (batch: RateLine[], retry: boolean): Promise<void> => {
    if (batch.length === 0) return;
    let answers: DutyCalcItemResult[] | undefined;
    try {
      const res = await calculate({
        ...batch[0].shipment!,
        countryOfOrigin: batch[0].origin,
        currency: batch[0].currency,
        items: batch.map((l) => (notAutoParts.has(l.index) ? { ...l.goods, isAutoPartExempt: true } : l.goods)),
      });
      answers = res?.data?.items;
    } catch (err) {
      // One bad line refuses the whole request: set it aside and ask again.
      const refused = refusedItems(err);
      batch.forEach((l, i) => out.set(l.index, { state: 'failed', reason: refused.get(i) ?? reasonOf(err) }));
      if (retry && refused.size > 0) await ask(batch.filter((_, i) => !refused.has(i)), false);
      return;
    }
    batch.forEach((l, i) => {
      const answer = Array.isArray(answers) && answers.length === batch.length ? answers[i] : undefined;
      const readable = answer && digits(answer.classification?.hts) === l.hts && Array.isArray(answer.subheadings);
      out.set(l.index, readable ? { state: 'answered', answer } : { state: 'failed', reason: 'unreadable' });
    });
  };

  for (const group of groups.values()) {
    for (let i = 0; i < group.length; i += MAX_LINES) await ask(group.slice(i, i + MAX_LINES), true);
  }
  return out;
}

// ─── Reading an answer ──────────────────────────────────────

export interface FoundNumber {
  number: string;
  name: string;
  /** Percent, when the answer gives one. */
  rate?: number;
  /** In the line's currency. */
  duty: number;
  csms?: string;
  /** An exception heading: reported on the line, adds no duty. */
  exemption: boolean;
}

function foundNumbers(answer: DutyCalcItemResult): FoundNumber[] {
  const seen = new Map<string, FoundNumber>();
  for (const s of answer.subheadings) {
    const number = digits(s.hts);
    if (!/^99\d{6}$/.test(number) || seen.has(number)) continue;
    const csms = (s as { csms?: unknown }).csms;
    seen.set(number, {
      number,
      name: s.program || s.name || 'Chapter 99 number',
      rate: s.dutyPercentage,
      duty: s.duty || 0,
      csms: csms ? String(csms) : undefined,
      exemption: s.kind === 'EXCEPTION',
    });
  }
  return [...seen.values()];
}

export function compareLine(onLine: string[], answer: DutyCalcItemResult): { missing: FoundNumber[]; notReturned: string[] } {
  const found = foundNumbers(answer);
  return {
    missing: found.filter((f) => !onLine.includes(f.number)),
    notReturned: onLine.filter((n) => !found.some((f) => f.number === n)),
  };
}

/** The cotton fee (class 056) the lookup charges and the entry's estimate does not. */
export function cottonFee(answer: DutyCalcItemResult): number {
  return typeof answer.userFee === 'object' && answer.userFee ? answer.userFee['056'] ?? 0 : 0;
}

/** The code can be a steel, aluminum or copper article, and the line does not say how much metal is in it. */
export function metalContentUnknown(line: RateLine, answer: DutyCalcItemResult): boolean {
  const { aluminumPercentage, steelPercentage, copperPercentage } = line.goods;
  if (aluminumPercentage || steelPercentage || copperPercentage) return false;
  const attributes = (answer as { attributes?: unknown }).attributes;
  return !!attributes && typeof attributes === 'object'
    && Object.entries(attributes).some(([k, v]) => v === true && /steel|alumi|copper/i.test(k));
}

/**
 * Agencies by the first two letters of CBP's tariff flag codes. FD1-FD4 are
 * defined in docs/specs/fda-pga.md (R-7), EP2-EP4 and FS3-FS4 in the CATAIR
 * HTS chapter, record VL note 1; only those are called required.
 */
const FLAG_AGENCY: Record<string, string> = {
  AL: 'USDA-APHIS', AM: 'USDA-AMS', AQ: 'USDA-APHIS', CP: 'CPSC', DE: 'DEA', DT: 'DOT-NHTSA', EP: 'EPA', FD: 'FDA', FS: 'USDA-FSIS',
  FW: 'FWS', NM: 'NOAA-NMFS', TB: 'TTB',
};
const REQUIRED_FLAGS = new Set(['FD2', 'FD4', 'EP2', 'EP4', 'FS4']);

export interface AgencyFlag { agency: string; code: string; required: boolean }

export function agenciesFromCodes(codes: unknown): AgencyFlag[] {
  if (!Array.isArray(codes)) return [];
  return [...new Set(codes)].filter((c): c is string => typeof c === 'string' && c.trim() !== '')
    .map((code) => ({ agency: FLAG_AGENCY[code.slice(0, 2)] ?? 'Another agency', code, required: REQUIRED_FLAGS.has(code) }));
}

/**
 * Section 232 steel, aluminum and copper numbers on a line or in its answer.
 *
 * CBP asks for the countries of melt and pour (steel), smelt and cast
 * (aluminum, copper) on articles subject to these measures "regardless of
 * whether the Section 232 duty treatment or exception treatment applies":
 * CATAIR AE v114 (Dec 2026), ESF-118 on, declaration types 07, 08 and 12;
 * CBP Form 7501 (11/26) blocks 21-24. It lists no chapter 99 numbers, and one
 * 9903.82 heading covers all three metals, so every metals heading counts,
 * the 0% ones included. ACE does not accept the declarations when the origin
 * is the US or a US territory (same pages).
 */
const METALS_232 = /^9903(80|81|82|85)/;
const US_ORIGINS = new Set(['US', 'VI', 'GU', 'AS', 'UM', 'PR', 'MP']);

export function metalNumbers(line: RateLine, answer?: DutyCalcItemResult): string[] {
  if (US_ORIGINS.has(line.origin)) return [];
  const all = [...line.numbers, ...(answer ? foundNumbers(answer).map((f) => f.number) : [])];
  return [...new Set(all)].filter((n) => METALS_232.test(n));
}

// ─── Adding a number ────────────────────────────────────────

/** The patch that puts one number after those already on one line. */
export function addNumber(draft: ABIDocumentDraft, lineIndex: number, number: string): ABIDocumentDraft {
  let at = -1;
  return {
    manifest: (draft.manifest ?? []).map((m) => ({
      ...m,
      ...(m?.invoices && {
        invoices: m.invoices.map((inv) => ({
          ...inv,
          ...(inv?.items && {
            items: inv.items.map((it) => {
              at += 1;
              const on = it?.additionalHtsNumbers ?? [];
              return at !== lineIndex || on.map(digits).includes(number) ? it : { ...it, additionalHtsNumbers: [...on, number] };
            }),
          }),
        })),
      }),
    })),
  };
}
