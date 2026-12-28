/**
 * CBP's own messages on a rejected in-bond or in-bond event.
 *
 * The server stores rejectionReason as JSON text:
 *   { summary, errors: [{ code, narrative, explanation, blocking }] }
 * where code and narrative are CBP's words (QT95 / WT95 conditions) and
 * explanation is our plain reading of them. Blocking messages come first.
 * Anything that is not that shape is shown verbatim.
 */
import { cn } from '@/lib/utils';

export interface InbondCbpMessage {
  code?: string;
  narrative: string;
  explanation?: string;
  blocking: boolean;
}

export interface ParsedInbondRejection {
  summary?: string;
  messages: InbondCbpMessage[];
  /** Set when the stored text was not the JSON shape. */
  raw?: string;
}

const str = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim() : undefined;

export function parseInbondRejection(raw: string | null | undefined): ParsedInbondRejection {
  if (!raw || !raw.trim()) return { messages: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { messages: [], raw: raw.trim() };
  }
  if (!parsed || typeof parsed !== 'object') return { messages: [], raw: raw.trim() };
  const obj = parsed as { summary?: unknown; errors?: unknown };
  const errors = Array.isArray(obj.errors) ? obj.errors : [];
  const messages: InbondCbpMessage[] = errors
    .filter((e): e is Record<string, unknown> => !!e && typeof e === 'object')
    .map((e) => ({
      code: str(e.code),
      narrative: str(e.narrative) ?? str(e.message) ?? 'CBP did not give a reason.',
      explanation: str(e.explanation),
      // Treat a missing flag as blocking: CBP rejected the transaction.
      blocking: e.blocking !== false,
    }));
  // Stable sort: blocking first, CBP's order kept within each group.
  const ordered = [
    ...messages.filter((m) => m.blocking),
    ...messages.filter((m) => !m.blocking),
  ];
  return { summary: str(obj.summary), messages: ordered };
}

export function InbondCbpMessages({
  rejectionReason,
  compact,
  className,
}: {
  rejectionReason: string | null | undefined;
  /** Smaller type for use inside an event row. */
  compact?: boolean;
  className?: string;
}) {
  const parsed = parseInbondRejection(rejectionReason);
  if (!parsed.summary && parsed.messages.length === 0 && !parsed.raw) return null;

  return (
    <div className={cn('space-y-2', className)}>
      {parsed.summary && (
        <p className={cn(compact ? 'text-xs' : 'text-sm')}>{parsed.summary}</p>
      )}
      {parsed.raw && (
        <p className={cn('font-mono', compact ? 'text-[11px]' : 'text-xs')}>{parsed.raw}</p>
      )}
      {parsed.messages.length > 0 && (
        <ul className="space-y-1.5" aria-label="CBP messages">
          {parsed.messages.map((m, i) => (
            <li key={i} className={cn('flex gap-2', compact ? 'text-[11px]' : 'text-xs')}>
              {m.code && (
                <code className="font-mono shrink-0 h-fit bg-destructive/10 text-destructive px-1 py-0.5 rounded">
                  {m.code}
                </code>
              )}
              <span className="min-w-0">
                <span className="font-mono">{m.narrative}</span>
                {!m.blocking && (
                  <span className="ml-1.5 text-muted-foreground">(warning)</span>
                )}
                {m.explanation && (
                  <span className="block text-muted-foreground mt-0.5">{m.explanation}</span>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
