import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { filingsApi } from '@/api/client';
import { AlertCircle } from '@/components/icons';

const STATUS_LABEL: Record<string, string> = {
  draft: 'draft',
  submitted: 'submitted',
  pending_cbp: 'with CBP',
  accepted: 'accepted',
  rejected: 'rejected',
  on_hold: 'on hold',
  amended: 'amended',
};

/**
 * Warns (never blocks) when another ISF in the account already uses this
 * bill. Two ISFs for one shipment mean two filings and two sets of reminders.
 */
export function SameBillNotice({ masterBol, houseBol, excludeId }: { masterBol: string; houseBol: string; excludeId?: string }) {
  const [bill, setBill] = useState({ masterBol: '', houseBol: '' });
  useEffect(() => {
    const t = setTimeout(() => setBill({ masterBol: masterBol.trim(), houseBol: houseBol.trim() }), 400);
    return () => clearTimeout(t);
  }, [masterBol, houseBol]);

  const ready = bill.houseBol.length >= 4 || (!bill.houseBol && bill.masterBol.length >= 4);
  const { data } = useQuery({
    queryKey: ['filings', 'same-bill', bill.masterBol, bill.houseBol, excludeId],
    queryFn: () => filingsApi.sameBill({ ...bill, excludeId }),
    enabled: ready,
    staleTime: 30_000,
  });
  const matches = ready ? data?.data ?? [] : [];
  if (matches.length === 0) return null;
  const total = Math.max(data?.total ?? 0, matches.length);

  const number = bill.houseBol || bill.masterBol;
  return (
    <div role="status" className="mt-4 flex gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <div className="space-y-1">
        <p className="font-medium">
          {total === 1 ? 'Another ISF already uses' : `${total} other ISFs already use`} bill {number}.
        </p>
        <p>
          Open the existing one instead of starting a second, unless you mean to file this bill twice.{' '}
          {total > matches.length && `The ${matches.length} newest: `}
          {matches.map((m, i) => (
            <span key={m.id}>
              {i > 0 && ', '}
              <Link to={`/shipments/${m.id}`} target="_blank" rel="noreferrer" className="font-medium underline underline-offset-2">
                {STATUS_LABEL[m.status] ?? m.status} ISF from {new Date(m.createdAt).toLocaleDateString()}
              </Link>
            </span>
          ))}
        </p>
      </div>
    </div>
  );
}
