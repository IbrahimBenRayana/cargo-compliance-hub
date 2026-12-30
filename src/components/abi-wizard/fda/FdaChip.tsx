/** How far a line's FDA data is, in words. "Ready" means our checks found nothing missing, not that FDA said anything. */
import { AlertTriangle, CheckCircle2 } from '@/components/icons';
import { TINT, type Tone } from '@/components/dashboard/tones';
import { cn } from '@/lib/utils';
import type { PgaDeclaration, PgaDraftIssue } from '@/types/pga';
import { leftToDo } from './lineData';
import type { CheckState } from './useFda';

export function FdaChip({ declarations, issues, state, held }: {
  declarations: PgaDeclaration[]; issues: PgaDraftIssue[]; state: CheckState;
  /** The entry itself lacks something FDA needs. */
  held: boolean;
}) {
  const left = leftToDo(issues);
  const [text, tone, Icon]: [string, Tone, typeof CheckCircle2 | null] =
    declarations.some((d) => d.data && !d.program) ? ['Not filled in', 'soon', AlertTriangle]
      : state === 'failed' ? ['Not checked', 'soon', AlertTriangle]
      : left > 0 ? [`Needs ${left} ${left === 1 ? 'field' : 'fields'}`, 'soon', AlertTriangle]
        : state === 'checking' ? ['Checking', 'calm', null]
          : declarations.every((d) => d.disclaimer) ? ['Disclaimed', 'calm', null]
            : held ? ['Entry not complete', 'soon', AlertTriangle]
              : ['Ready', 'done', CheckCircle2];
  return (
    <span className={cn('inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-0.5 text-[12px] font-medium', TINT[tone])}>
      {Icon && <Icon className="h-3 w-3" aria-hidden />}
      {text}
    </span>
  );
}
