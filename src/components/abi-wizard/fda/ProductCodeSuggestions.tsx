import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Loader2, Sparkles } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { fdaApi, type FdaSuggestion, type FdaSuggestionChip } from '@/api/client';
import { cn } from '@/lib/utils';
import { openProductCode } from './productCode';

/**
 * AI product code suggestions above the product code picker (FDA PGA spec,
 * "How a suggestion is shown and confirmed"). Nothing is pre-ticked: a chip
 * is a product: picking it opens the picker on its packaging and process,
 * and only a whole code reaches the line. The log records what was picked,
 * with the model and version. Every sentence here is ours; the
 * model supplies codes and the user's own words it read them from.
 * Staff only until the evaluation gate passes (features.fdaSuggest).
 */

export interface AiPick {
  code: string;
  /** False while the packaging and process letters are still to be chosen. */
  complete: boolean;
  source: 'ai';
  model: string;
  version: string;
  shown: string[];
}

export function ProductCodeSuggestions({
  description,
  program,
  processing,
  hts,
  onPick,
}: {
  description: string;
  program?: string;
  processing?: string;
  hts?: string;
  onPick: (pick: AiPick) => void;
}) {
  const [result, setResult] = useState<FdaSuggestion | null>(null);
  const ask = useMutation({
    mutationFn: () => fdaApi.suggestProductCode({ description: description.trim(), program: program!, processing, hts }),
    onSuccess: setResult,
  });
  const ready = !!program && description.trim().length >= 2;

  const pick = (chip: FdaSuggestionChip) => {
    if (!result) return;
    const shown = result.chips.map((c) => c.code);
    void fdaApi.recordSuggestionChoice({ chosen: chip.code, shown, model: result.model, version: result.version }).catch(() => undefined);
    onPick({ code: chip.code, complete: chip.complete, source: 'ai', model: result.model, version: result.version, shown });
  };

  return (
    <div className="space-y-2" aria-live="polite">
      {!result && (
        <Button type="button" variant="ghost" size="sm" disabled={!ready || ask.isPending} onClick={() => ask.mutate()}>
          {ask.isPending ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden /> : <Sparkles className="mr-1 h-3.5 w-3.5" aria-hidden />}
          Suggest a code
        </Button>
      )}
      {ask.isError && <p className="text-xs text-muted-foreground">Suggestions are not available right now. Search or type the code.</p>}
      {result?.status === 'suggested' && (
        <div className="space-y-1.5">
          <p className="text-[11px] text-muted-foreground">Suggestions. Check each one against the product before you pick it.</p>
          <div className="flex flex-wrap gap-1.5">
            {result.chips.map((c) => (
              <button
                key={c.code}
                type="button"
                onClick={() => pick(c)}
                className="flex max-w-full flex-col items-start rounded-md border px-2.5 py-1.5 text-left hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="flex items-baseline gap-2">
                  <span className="font-mono text-xs">{c.complete ? c.code : openProductCode(c.code)}</span>
                  {c.confidence === 'check' && <span className="text-[10px] font-medium uppercase tracking-wide text-amber-700">Check</span>}
                </span>
                <span className="line-clamp-1 text-[11px] text-muted-foreground">{c.description}</span>
                {c.evidence.length > 0 && <span className="line-clamp-1 text-[11px] text-muted-foreground">from: &lsquo;{c.evidence.join(' … ')}&rsquo;</span>}
              </button>
            ))}
          </div>
        </div>
      )}
      {result?.status === 'needs_detail' && (
        <div className="rounded-md border border-dashed px-3 py-2 text-xs">
          <p className="font-medium">Not enough to suggest a code.</p>
          <ul className={cn('mt-1 list-disc pl-4 text-muted-foreground')}>
            {result.questions.map((q) => <li key={q.code}>{q.text}</li>)}
          </ul>
        </div>
      )}
      {result?.status === 'no_match' && <p className="text-xs text-muted-foreground">Nothing in FDA&apos;s list clearly fits this description. Search for the product instead.</p>}
    </div>
  );
}
