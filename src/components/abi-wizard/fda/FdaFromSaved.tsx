/** Products this organization described to FDA before, under the same tariff number. Choosing one fills an empty form. */
import { useQuery } from '@tanstack/react-query';
import { pgaApi } from '@/api/client';
import type { PgaDeclaration } from '@/types/pga';
import { fromProduct, type DraftItem, type Trip } from './lineData';

export function FdaFromSaved({ item, trip, onFill }: { item: DraftItem; trip: Trip; onFill: (change: (now: PgaDeclaration) => PgaDeclaration) => void }) {
  const hts = item.htsNumber ?? '';
  const { data = [] } = useQuery({ queryKey: ['pga', 'products', hts], queryFn: () => pgaApi.products.search({ htsNumber: hts }), enabled: hts.length === 10 });
  if (data.length === 0) return null;
  // The same part comes first.
  const products = [...data].sort((a, b) => Number(b.sku === item.sku) - Number(a.sku === item.sku)).slice(0, 5);
  return (
    <div className="space-y-1.5">
      <p className="text-[13px] font-medium">You described goods with this HTS number before</p>
      <ul className="flex flex-wrap gap-1.5">
        {products.map((p) => (
          <li key={p.id} className="min-w-0 max-w-full">
            <button
              type="button" onClick={() => onFill((now) => fromProduct(p, now, trip))}
              className="flex max-w-full flex-col items-start rounded-md border bg-background px-2.5 py-1.5 text-left hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="max-w-full truncate text-[13px]">{p.description}</span>
              <span className="max-w-full truncate text-[11px] text-muted-foreground">{[p.sku, p.productCode, p.parties.find((x) => x.role === 'MF')?.party.name].filter(Boolean).join(', ')}</span>
            </button>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">Choosing one fills in the form. Check that it is the same product.</p>
    </div>
  );
}
