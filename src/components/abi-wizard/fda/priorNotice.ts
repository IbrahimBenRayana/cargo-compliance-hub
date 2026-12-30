/** Prior Notice on a line's FDA data: how it is filed, and what the entry's lines share of the trip. */
import type { ABIDocumentDraft } from '@/api/client';
import type { FdaAffirmation, FdaChoice, FdaPackagingLevel, FdaPartyRef, PgaDeclaration, TripFacts } from '@/types/pga';
import { fitted, linesOf, SAME_ROLE, type DraftItem, type Trip } from './lineData';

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

/** What a line loses when its Prior Notice is filed another way. */
export interface Left { parties: FdaPartyRef[]; codes: { code: FdaAffirmation; firm: string | undefined }[]; confirmationNumber?: string; trip?: Trip }
const firmIn = (parties: FdaPartyRef[], role?: string) => JSON.stringify(parties.find((p) => p.role === role)?.party);

export function leftBehind(was: PgaDeclaration, now: PgaDeclaration): Left {
  const [a, b] = [was.data!, now.data!];
  const { kind, ...said } = a.priorNotice ?? { kind: 'none' as const };
  return {
    parties: a.parties.filter((p) => !b.parties.some((q) => q.role === p.role || q.role === SAME_ROLE[p.role])),
    codes: (a.affirmations ?? []).filter((x) => !b.affirmations?.some((y) => y.code === x.code)).map((code) => ({ code, firm: firmIn(a.parties, code.role) })),
    ...(a.priorNotice?.kind === 'filed' && { confirmationNumber: a.priorNotice.confirmationNumber }),
    ...(kind === 'inEntry' && { trip: { facts: said as TripFacts, countryOfShipment: a.countryOfShipment } }),
  };
}

/**
 * Files the Prior Notice another way. The two ways ask for different firms, so those that no longer fit go.
 * `left` is what went when this way was left before, so a wrong click loses nothing; a firm's number comes back
 * only while that firm is the same.
 */
export function withNotice(d: PgaDeclaration, filing: Filing, choices: FdaChoice[], trip: Trip, left?: Left): PgaDeclaration {
  const { priorNotice: _was, ...rest } = d.data!;
  if (left) {
    rest.parties = [...rest.parties, ...left.parties.filter((p) => !rest.parties.some((q) => q.role === p.role))];
    const codes = left.codes.filter((c) => firmIn(rest.parties, c.code.role) === c.firm && !rest.affirmations?.some((a) => a.code === c.code.code)).map((c) => c.code);
    rest.affirmations = [...(rest.affirmations ?? []), ...codes];
  }
  const data =
    filing === 'inEntry' ? { ...rest, priorNotice: { kind: filing, ...left?.trip?.facts, ...trip.facts }, countryOfShipment: left?.trip?.countryOfShipment ?? trip.countryOfShipment }
      : filing === 'filed' ? { ...rest, priorNotice: { kind: filing, confirmationNumber: left?.confirmationNumber ?? '' } }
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

/**
 * Another mode of transport. The number of a voyage is not that of a flight, so what was said of the trip goes,
 * but for its containers: they may be the same, and are left out for a mode without them.
 */
export function withMode(draft: ABIDocumentDraft, mode: string): Partial<ABIDocumentDraft> {
  const by = (code: string | undefined) => (code === '12' ? 'other vessel' : code?.[0]);
  const said = (d: PgaDeclaration) => d.data?.priorNotice?.kind === 'inEntry';
  if (by(mode) === by(draft.modeOfTransport) || !linesOf(draft).some((l) => l.item.pga?.some(said))) return { modeOfTransport: mode };
  const left = (d: PgaDeclaration): PgaDeclaration => {
    if (d.data?.priorNotice?.kind !== 'inEntry') return d;
    const { vesselName: _vessel, voyageNumber: _voyage, railCars: _cars, carrierName: _carrier, ...priorNotice } = d.data.priorNotice;
    return { ...d, data: { ...d.data, priorNotice } };
  };
  const manifest = draft.manifest!.map((m) => ({ ...m, invoices: m?.invoices?.map((inv) => ({ ...inv, items: inv?.items?.map((it) => ((it as DraftItem)?.pga ? { ...it, pga: (it as DraftItem).pga!.map(left) } : it)) })) }));
  return { modeOfTransport: mode, manifest: manifest as ABIDocumentDraft['manifest'] };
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
