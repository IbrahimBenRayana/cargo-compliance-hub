import { useId } from 'react';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { cn } from '@/lib/utils';
import type { Filing } from './release';

const OPTIONS: { value: Filing; label: string; text: string }[] = [
  { value: 'together', label: 'Release and summary together', text: 'CBP gets the whole entry at once.' },
  { value: 'release', label: 'Release first, summary later', text: 'CBP can release the goods first. The summary is due within 10 working days after that. Not for goods under quota: CBP needs their summary first.' },
];

/** Whether the cargo release goes to CBP with the entry summary or before it. */
export function SendChoice({ value, onChange, disabled }: { value: Filing; onChange: (v: Filing) => void; disabled?: boolean }) {
  const id = useId();
  return (
    <fieldset className="text-left">
      <legend className="text-[13.5px] font-semibold">How do you want to file?</legend>
      <RadioGroup value={value} onValueChange={(v) => onChange(v as Filing)} disabled={disabled} className="mt-2 gap-0 overflow-hidden rounded-lg border">
        {OPTIONS.map((o) => (
          <div key={o.value} className={cn('flex items-start gap-3 border-t px-3 py-3 first:border-t-0', value === o.value && 'bg-muted/50')}>
            <RadioGroupItem id={`${id}-${o.value}`} value={o.value} aria-describedby={`${id}-${o.value}-text`} className="mt-0.5 shrink-0" />
            <div className="min-w-0">
              <Label htmlFor={`${id}-${o.value}`} className="cursor-pointer text-[13.5px] font-medium leading-5">{o.label}</Label>
              <p id={`${id}-${o.value}-text`} className="mt-0.5 text-[12.5px] text-muted-foreground">{o.text}</p>
            </div>
          </div>
        ))}
      </RadioGroup>
    </fieldset>
  );
}
