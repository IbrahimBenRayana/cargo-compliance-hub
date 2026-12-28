/**
 * Some codes cover both auto parts, which pay a Section 232 tariff, and other
 * goods, which do not. The answer changes the total, so it comes first.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import type { DutyCalcResponse } from '@/api/client';

/** Lines priced as auto parts although nobody has said they are. */
export function linesToAsk(result: Pick<DutyCalcResponse, 'items'>, confirmed: ReadonlySet<number>): number[] {
  return (result.items ?? []).flatMap((r, i) =>
    !confirmed.has(i) && r.tariffAdjustments?.some((a) => a.type === 'CLAIMABLE' && a.flag === 'isAutoPartExempt') ? [i] : []);
}

export function AutoPartsQuestion({ result, lines, busy, onAnswer, title = 'One question before the estimate', submitLabel = 'Show the estimate' }: {
  result: Pick<DutyCalcResponse, 'items'>;
  lines: number[];
  busy: boolean;
  onAnswer: (answers: Record<number, boolean>) => void;
  title?: string;
  submitLabel?: string;
}) {
  const [answers, setAnswers] = useState<Record<number, boolean>>({});
  return (
    <section aria-labelledby="auto-parts-title" className="rounded-xl border border-border/70 bg-card px-5 py-5 shadow-card">
      <h2 id="auto-parts-title" className="text-[15px] font-semibold">{title}</h2>
      <p className="mt-1 text-[13px] text-muted-foreground">
        {lines.length === 1 ? 'This code covers' : 'These codes cover'} auto parts and other goods. Auto parts pay an added Section 232 tariff, so the answer changes the total.
      </p>
      {lines.map((i) => (
        <fieldset key={i} className="mt-4 border-t border-border/70 pt-4">
          <legend className="sr-only">Are the goods on line {i + 1} auto parts?</legend>
          <p aria-hidden className="text-[13px] font-medium">
            Are the goods on line {i + 1} auto parts? <span className="font-mono font-normal text-muted-foreground">{result.items[i].classification?.hts}</span>
          </p>
          <div className="mt-2 flex gap-5">
            {[true, false].map((yes) => (
              <label key={String(yes)} className="flex cursor-pointer items-center gap-2 text-[13px]">
                <input
                  type="radio" name={`auto-part-${i}`} className="h-4 w-4 accent-[hsl(var(--primary))]"
                  checked={answers[i] === yes} onChange={() => setAnswers((prev) => ({ ...prev, [i]: yes }))}
                />
                {yes ? 'Yes' : 'No'}
              </label>
            ))}
          </div>
        </fieldset>
      ))}
      <Button type="button" className="mt-5" disabled={busy || lines.some((i) => answers[i] === undefined)} onClick={() => onAnswer(answers)}>
        {busy ? 'Calculating' : submitLabel}
      </Button>
    </section>
  );
}
