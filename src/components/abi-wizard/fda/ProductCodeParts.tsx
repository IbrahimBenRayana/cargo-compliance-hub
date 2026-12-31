import { useEffect, useRef, useState } from 'react';
import { Loader2 } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { SelectField } from '../shared';
import { useProductCode } from './productCode';

/**
 * The second step of the product code picker: the two middle letters, chosen
 * by FDA's names for them. What they say (packaging, a form, a material) and
 * what is allowed come from the server's copy of FDA's list.
 */
export function ProductCodeParts({ code, onUse, onBack }: { code: string; onUse: (code: string) => void; onBack: () => void }) {
  const { data, isError, refetch } = useProductCode(code);
  const [picked, setPicked] = useState<{ subclass?: string; process?: string }>({});
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => box.current?.focus(), []);

  const detail = data?.detail;
  /** What the user picked, else what the code already says, else the only choice there is. */
  const letter = (choices: Array<{ code: string }>, mine: string | undefined, now: string) =>
    !choices.length ? '-' : mine ?? (choices.some((c) => c.code === now) ? now : choices.length === 1 ? choices[0].code : '');
  const subclass = detail ? letter(detail.subclasses, picked.subclass, code[3]) : '';
  const process = detail ? letter(detail.processes, picked.process, code[4]) : '';
  const whole = subclass && process ? `${code.slice(0, 3)}${subclass}${process}${code.slice(5)}` : null;
  const options = (choices: Array<{ code: string; name: string }>) => choices.map((c) => ({ value: c.code, label: `${c.code} — ${c.name}` }));

  return (
    <div ref={box} tabIndex={-1} className="space-y-4 p-4 outline-none">
      {!data && !isError && (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden /> Loading
        </p>
      )}
      {!data && isError && (
        <div className="flex items-center gap-3 text-xs text-urgent">
          The choices for this product could not be loaded.
          <Button type="button" variant="outline" size="sm" onClick={() => void refetch()}>Try again</Button>
        </div>
      )}
      {detail && (
        <>
          <div>
            <p className="text-sm font-medium">{detail.names[0]}</p>
            <p className="text-xs text-muted-foreground">{[detail.industryName, detail.className].filter(Boolean).join(' · ')}</p>
            {detail.names.length > 1 && <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">Also: {detail.names.slice(1).join(', ')}</p>}
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {detail.subclasses.length > 0 && (
              <SelectField label={detail.subclassLabel} required value={subclass} options={options(detail.subclasses)} placeholder="Choose" onChange={(v) => setPicked((p) => ({ ...p, subclass: v }))} />
            )}
            {detail.processes.length > 0 && (
              <SelectField label={detail.processLabel} required value={process} options={options(detail.processes)} placeholder="Choose" onChange={(v) => setPicked((p) => ({ ...p, process: v }))} />
            )}
          </div>
        </>
      )}
      <div className="flex flex-wrap items-center gap-2 border-t pt-3">
        <Button type="button" variant="ghost" size="sm" onClick={onBack}>Search for another product</Button>
        <div className="ml-auto flex items-center gap-3">
          <span className="font-mono text-sm" aria-live="polite">{whole}</span>
          <Button type="button" size="sm" disabled={!whole} onClick={() => whole && onUse(whole)}>Use this code</Button>
        </div>
      </div>
    </div>
  );
}
