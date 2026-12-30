/** Prior Notice on a line's FDA data: how it is filed, and what the entry's lines share of the trip. */
import type { ABIDocumentDraft } from '@/api/client';
import type { FdaChoice, FdaPackagingLevel, PgaDeclaration, TripFacts } from '@/types/pga';
import { fitted, linesOf, type DraftItem, type Trip } from './lineData';

/** What another line already says of the trip; else the country its invoice was exported from. */
export function tripOf(draft: ABIDocumentDraft, line: number): Trip {
  const lines = linesOf(draft);
  const said = lines.flatMap((l) => l.item.pga ?? []).find((d) => d.data?.priorNotice?.kind === 'inEntry')?.data;
  const { kind: _kind, ...facts } = said?.priorNotice?.kind === 'inEntry' ? said.priorNotice : { kind: 'inEntry' as const };
  const exported = draft.manifest?.[0]?.invoices?.[lines[line]?.invoice ?? 0]?.countryOfExport;
  const countryOfShipment = said?.countryOfShipment || exported || undefined;
  return { facts, ...(countryOfShipment && { countryOfShipment }) };
}

export type Filing = 'inEntry' | 'filed' | 'none';

/** Files the Prior Notice another way. The two ways ask for different firms, so those that no longer fit go. */
export function withNotice(d: PgaDeclaration, filing: Filing, choices: FdaChoice[], trip: Trip): PgaDeclaration {
  const { priorNotice: _was, ...rest } = d.data!;
  const data =
    filing === 'inEntry' ? { ...rest, priorNotice: { kind: filing, ...trip.facts }, countryOfShipment: rest.countryOfShipment ?? trip.countryOfShipment }
      : filing === 'filed' ? { ...rest, priorNotice: { kind: filing, confirmationNumber: '' } }
        : rest;
  return fitted({ ...d, data }, choices);
}

/** One shipment, one trip: what is said of it on one line holds for every Prior Notice that goes with the entry. */
export function onEveryNotice(item: DraftItem, facts: TripFacts): DraftItem {
  if (!item.pga?.some((d) => d.data?.priorNotice?.kind === 'inEntry')) return item;
  return {
    ...item,
    pga: item.pga.map((d) => {
      if (d.data?.priorNotice?.kind !== 'inEntry') return d;
      const all = Object.entries({ ...d.data.priorNotice, ...facts }).filter(([, v]) => v !== undefined);
      return { ...d, data: { ...d.data, priorNotice: { kind: 'inEntry', ...Object.fromEntries(all) } } };
    }),
  };
}

/** Hundredths of what was typed, or nothing while it is no number of at most two decimals. */
export function hundredths(typed: string): number | undefined {
  const plain = typed.replace(/[,\s]/g, '');
  return /^(\d{1,10})?(\.\d{0,2})?$/.test(plain) && /\d/.test(plain) ? Math.round(Number(plain) * 100) : undefined;
}

/** The line's own amount ("500 KG"), when FDA takes its unit. */
export function unitsOn(quantity: string | undefined, units: FdaChoice['units']): FdaPackagingLevel | undefined {
  const [, amount, uom] = /^\s*([\d.,]+)\s+([A-Z0-9]+)\s*$/.exec(quantity ?? '') ?? [];
  const quantityHundredths = amount && hundredths(amount);
  return quantityHundredths && units?.base.some((u) => u.code === uom) ? { quantityHundredths, uom } : undefined;
}

/** A list typed with commas between, each once. */
export function listOf(typed: string, clean: (v: string) => string = (v) => v): string[] | undefined {
  const list = [...new Set(typed.split(/[,;\n]/).map((v) => clean(v.trim())).filter(Boolean))];
  return list.length > 0 ? list : undefined;
}
