import { TINT } from '@/components/dashboard/tones';
import { cn } from '@/lib/utils';
import { stageTone } from './words';

/** Preliminary or Paid, and Changed when CBP sent it again different. Words, not only colour. */
export function StatusTag({ stage, status, changed }: { stage: string; status: string; changed?: boolean }) {
  return (
    <span className="inline-flex flex-wrap gap-1">
      <span className={cn('rounded-md px-1.5 py-px text-[12px] font-medium', TINT[stageTone(stage)])}>{status}</span>
      {changed && <span className={cn('rounded-md px-1.5 py-px text-[12px] font-medium', TINT.info)} title="CBP sent this statement again with a different amount or entries">Changed</span>}
    </span>
  );
}
