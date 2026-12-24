/** Review: what each invoice declares, before it goes to CBP. */
import type { ABIDocumentDraft } from '@/api/client';
import { Card, CardContent } from '@/components/ui/card';

const RELATED = { Y: 'Yes, related', N: 'No' } as const;

export function InvoiceSummary({ draft }: { draft: ABIDocumentDraft }) {
  const invoices = draft.manifest?.[0]?.invoices ?? [];
  if (invoices.length === 0) return null;
  return (
    <Card>
      <CardContent className="overflow-x-auto p-4">
        <h4 className="text-sm font-semibold">Invoices</h4>
        <table className="mt-3 w-full text-left text-xs">
          <thead className="text-muted-foreground">
            <tr>
              <th scope="col" className="pb-1.5 pr-4 font-normal">Invoice</th>
              <th scope="col" className="pb-1.5 font-normal">Buyer and seller related</th>
            </tr>
          </thead>
          <tbody>
            {invoices.map((inv, i) => (
              <tr key={i} className="border-t border-border/70 align-top">
                <th scope="row" className="py-2 pr-4 font-medium">{inv?.invoiceNumber || `Invoice ${i + 1}`}</th>
                <td className="py-2 font-medium">
                  {inv?.relatedParties ? RELATED[inv.relatedParties] : <span className="text-urgent">Not answered</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}
