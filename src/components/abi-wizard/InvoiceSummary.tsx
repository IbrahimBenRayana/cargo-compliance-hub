/**
 * Review: what each invoice declares, before it goes to CBP. Dollars for a
 * foreign invoice come from the server's estimate, which converts the way the
 * CBP message does; without it the amount stays in its own currency.
 */
import type { ABIDocumentDraft, DutyEstimateResult } from '@/api/client';
import { Card, CardContent } from '@/components/ui/card';

const RELATED = { Y: 'Yes, related', N: 'No' } as const;

type Invoice = NonNullable<NonNullable<ABIDocumentDraft['manifest']>[number]['invoices']>[number];
const invoicesOf = (draft: ABIDocumentDraft): Invoice[] => (draft.manifest?.[0]?.invoices ?? []) as Invoice[];
const currencyOf = (item: NonNullable<Invoice['items']>[number]) => item?.values?.currency || 'USD';
const dollars = (n: number) => `$${n.toLocaleString('en-US')}`;
const amount = (currency: string, n: number) => `${currency} ${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;

function byCurrency(invoices: Invoice[]): Map<string, number> {
  const sums = new Map<string, number>();
  for (const item of invoices.flatMap((inv) => inv?.items ?? [])) {
    sums.set(currencyOf(item), (sums.get(currencyOf(item)) ?? 0) + (item?.values?.totalValueOfGoods ?? 0));
  }
  return sums;
}
/** Whole dollars line by line, as the 50-record carries them; null when a line is in another currency. */
function plainDollars(invoices: Invoice[]): number | null {
  const items = invoices.flatMap((inv) => inv?.items ?? []);
  if (items.some((it) => currencyOf(it) !== 'USD')) return null;
  return items.reduce((sum, it) => sum + Math.round(it?.values?.totalValueOfGoods ?? 0), 0);
}
const inOwnCurrency = (invoices: Invoice[]) => [...byCurrency(invoices)].map(([c, n]) => amount(c, n)).join(' + ');
// Explicit comparison: the app tsconfig runs non-strict (see DutyEstimateBody).
const priced = (estimate: DutyEstimateResult | undefined) => (estimate?.estimable === true ? estimate : undefined);

/** The entry's declared value: dollars when they are known, else each currency's own total. */
export function declaredTotal(draft: ABIDocumentDraft, estimate: DutyEstimateResult | undefined): string {
  const invoices = invoicesOf(draft);
  const usd = plainDollars(invoices) ?? priced(estimate)?.totals.valueDollars;
  return usd !== undefined ? dollars(usd) : inOwnCurrency(invoices);
}

export function InvoiceSummary({ draft, estimate }: { draft: ABIDocumentDraft; estimate?: DutyEstimateResult }) {
  const invoices = invoicesOf(draft);
  if (invoices.length === 0) return null;
  const lines = priced(estimate)?.lines;
  const rates = priced(estimate)?.conversions ?? [];
  let line = 0;
  return (
    <Card>
      <CardContent className="overflow-x-auto p-4">
        <h4 className="text-sm font-semibold">Invoices</h4>
        <table className="mt-3 w-full text-left text-xs">
          <thead className="text-muted-foreground">
            <tr>
              <th scope="col" className="pb-1.5 pr-4 font-normal">Invoice</th>
              <th scope="col" className="pb-1.5 pr-4 font-normal">Value</th>
              <th scope="col" className="pb-1.5 pr-4 font-normal">Value for CBP</th>
              <th scope="col" className="pb-1.5 font-normal">Buyer and seller related</th>
            </tr>
          </thead>
          <tbody>
            {invoices.map((inv, i) => {
              const items = inv?.items ?? [];
              const own = lines?.slice(line, line + items.length);
              line += items.length;
              const missing = items.length === 0 || items.some((it) => it?.values?.totalValueOfGoods === undefined);
              const usd = plainDollars([inv]) ?? own?.reduce((sum, l) => sum + l.valueDollars, 0);
              return (
                <tr key={i} className="border-t border-border/70 align-top">
                  <th scope="row" className="py-2 pr-4 font-medium">{inv?.invoiceNumber || `Invoice ${i + 1}`}</th>
                  <td className="py-2 pr-4 tabular-nums">
                    {missing ? <span className="text-urgent">Value missing</span> : inOwnCurrency([inv])}
                  </td>
                  <td className="py-2 pr-4 font-medium tabular-nums">
                    {missing ? '—' : usd !== undefined ? dollars(usd) : <span className="text-urgent">Not converted yet</span>}
                  </td>
                  <td className="py-2 font-medium">
                    {inv?.relatedParties ? RELATED[inv.relatedParties] : <span className="text-urgent">Not answered</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {rates.length > 0 && (
          <p className="mt-2 text-xs text-muted-foreground">
            CBP&apos;s certified rate: {[...new Set(rates.map((r) => `${r.currency} ${r.rate} on ${r.rateDate}`))].join(', ')}.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
