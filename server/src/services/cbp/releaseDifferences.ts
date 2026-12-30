/** How an entry's data compares with the release CBP accepted for it (docs/specs/release-first.md). Pure. */
import type { AbiDocumentBody, AbiItem } from '../abi/types.js';
import { wireText } from '../../abi-engine/payload/wireText.js';
import { billGrouping } from './releaseInput.js';

type Body = Partial<AbiDocumentBody> | null | undefined;

const flat = (v: unknown) => String(v ?? '').trim().toUpperCase();
const bare = (v: unknown) => flat(v).replace(/[^A-Z0-9]/g, '');

export const numberOf = (b: Body): string => bare(b?.entryNumber);
/** CBP finds the summary's release by these; there is no other link. */
const keyOf = (b: Body) => [numberOf(b), flat(b?.entryType), flat(b?.location?.portOfEntry)];
export const changesReleaseKey = (was: Body, now: Body): boolean => keyOf(was).some((v, i) => v !== keyOf(now)[i]);
/** Whether a change of these leads anywhere but to what the release says. */
export const leavesReleaseKey = (release: Body, was: Body, now: Body): boolean =>
  keyOf(now).some((v, i) => v !== keyOf(was)[i] && v !== keyOf(release)[i]);

const itemsOf = (b: Body): Array<Partial<AbiItem>> => (b?.manifest ?? []).flatMap((m) => m?.invoices ?? []).flatMap((inv) => inv?.items ?? []);
const tariffsOf = (i: Partial<AbiItem>) => [i.htsNumber, ...(i.additionalHtsNumbers ?? [])].map(bare).filter(Boolean);
const makerOf = (i: Partial<AbiItem>) => {
  const p = i.parties?.find((x) => x.type === 'manufacturer');
  return [p?.name, p?.address, p?.city, p?.country].map(wireText).filter(Boolean).join(', ');
};
const currencyOf = (i: Partial<AbiItem>) => flat(i.values?.currency) || 'USD';

/** Totals per key, in cents, so that adding does not leave crumbs. */
function valueBy(items: Array<Partial<AbiItem>>, key: (i: Partial<AbiItem>) => string): Map<string, number> {
  const sums = new Map<string, number>();
  for (const i of items) sums.set(key(i), (sums.get(key(i)) ?? 0) + Math.round((Number(i.values?.totalValueOfGoods) || 0) * 100));
  return sums;
}
const same = (a: Map<string, number>, b: Map<string, number>) => a.size === b.size && [...a].every(([k, v]) => b.get(k) === v);
const money = (sums: Map<string, number>) => [...sums].map(([currency, cents]) => `${(cents / 100).toLocaleString('en-US')} ${currency}`).join(' + ') || 'none';

const SHOWN = 5;
const list = (values: string[]) => values.slice(0, SHOWN).join('; ') + (values.length > SHOWN ? ` and ${values.length - SHOWN} more` : '');

function changedSet(what: string, was: string[], now: string[]): string[] {
  const [a, b] = [new Set(was.filter(Boolean)), new Set(now.filter(Boolean))];
  const added = [...b].filter((v) => !a.has(v));
  const gone = [...a].filter((v) => !b.has(v));
  if (added.length + gone.length === 0) return [];
  return [`${what} (${[added.length > 0 && `new: ${list(added)}`, gone.length > 0 && `no longer there: ${list(gone)}`].filter(Boolean).join('; ')})`];
}
const changedOne = (what: string, was: unknown, now: unknown) =>
  bare(was) === bare(now) ? [] : [`${what} (release: ${flat(was) || 'none'}; now: ${flat(now) || 'none'})`];

/** Each shipment's bills as a release names them, the master over its house. */
const billsOf = (b: Body) => (b?.manifest ?? []).filter((m) => m?.bill?.mBOL || m?.bill?.hBOL)
  .map((m) => billGrouping(m, b?.modeOfTransport ?? '', '', []).bills.map((x) => (x.issuerCode ?? '') + x.billNumber).join(' / '));

/** What the release said that the entry now says differently, in words. Empty: nothing CBP would compare. */
export function releaseDifferences(was: Body, now: Body): string[] {
  const [before, after] = [itemsOf(was), itemsOf(now)];
  const [total, totalNow] = [valueBy(before, currencyOf), valueBy(after, currencyOf)];
  const found = [
    ...changedOne('importer', was?.ior?.number, now?.ior?.number),
    ...changedOne('consignee', was?.entryConsignee?.taxId, now?.entryConsignee?.taxId),
    ...changedSet('bills', billsOf(was), billsOf(now)),
    ...(same(total, totalNow) ? [] : [`value (release: ${money(total)}; now: ${money(totalNow)})`]),
    ...changedSet('countries of origin', before.map((i) => flat(i.origin?.country)), after.map((i) => flat(i.origin?.country))),
    ...changedSet('tariff numbers', before.flatMap(tariffsOf), after.flatMap(tariffsOf)),
    ...changedSet('manufacturers', before.map(makerOf), after.map(makerOf)),
  ];
  if (found.length > 0) return found;
  // All the same things, put together differently.
  const product = (i: Partial<AbiItem>) => [tariffsOf(i).sort().join('+'), flat(i.origin?.country), makerOf(i), currencyOf(i)].join('|');
  return same(valueBy(before, product), valueBy(after, product)) ? [] : ['value per product (the total is the same)'];
}
