/** What the client page is made of: a section, and fields with a label, the input, and what is wrong with it. */
import { useId } from 'react';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';

interface Common { label: string; value: string; onChange: (value: string) => void; error?: string; hint?: string; className?: string; required?: boolean }

function Wrap({ id, label, error, hint, className, required, children }: Omit<Common, 'value' | 'onChange'> & { id: string; children: React.ReactNode }) {
  return (
    <div className={cn('min-w-0', className)}>
      <label htmlFor={id} className="mb-1 block text-[13px] font-medium">{label}{required && <span className="font-normal text-muted-foreground"> (required)</span>}</label>
      {children}
      {(error || hint) && <p id={`${id}-note`} className={cn('mt-1 text-[12.5px]', error ? 'text-urgent' : 'text-muted-foreground')}>{error || hint}</p>}
    </div>
  );
}
const about = (id: string, { error, hint }: Pick<Common, 'error' | 'hint'>) => ({ id, 'aria-invalid': !!error, 'aria-describedby': error || hint ? `${id}-note` : undefined });

export function TextField({ type = 'text', mono, disabled, ...p }: Common & { type?: string; mono?: boolean; disabled?: boolean }) {
  const id = useId();
  return (
    <Wrap id={id} {...p}>
      <Input {...about(id, p)} type={type} required={p.required} disabled={disabled} autoComplete="off" value={p.value} onChange={(e) => p.onChange(e.target.value)} className={cn('h-9 md:text-[13px]', mono && 'font-mono', p.error && 'border-urgent')} />
    </Wrap>
  );
}

export function LongField(p: Common) {
  const id = useId();
  return (
    <Wrap id={id} {...p}>
      <Textarea {...about(id, p)} rows={3} value={p.value} onChange={(e) => p.onChange(e.target.value)} className={cn('min-h-0 text-base md:text-[13px]', p.error && 'border-urgent')} />
    </Wrap>
  );
}

/** Any number of the options. */
export function ChooseField({ label, required, options, value, onChange, error, className }: { label: string; required?: boolean; options: Array<{ value: string; label: string }>; value: string[]; onChange: (value: string[]) => void; error?: string; className?: string }) {
  const id = useId();
  return (
    <fieldset className={cn('min-w-0', className)} aria-describedby={error ? `${id}-note` : undefined}>
      <legend className="mb-1 block text-[13px] font-medium">{label}{required && <span className="font-normal text-muted-foreground"> (required)</span>}</legend>
      <div className="grid gap-x-4 sm:grid-cols-2">
        {options.map((o) => (
          <label key={o.value} className="flex items-start gap-2 py-1.5 text-[13px] leading-snug">
            <Checkbox className="mt-px" checked={value.includes(o.value)} onCheckedChange={(on) => onChange(on ? [...value, o.value] : value.filter((v) => v !== o.value))} />
            {o.label}
          </label>
        ))}
      </div>
      {error && <p id={`${id}-note`} className="mt-1 text-[12.5px] text-urgent">{error}</p>}
    </fieldset>
  );
}

export function PickField({ options, empty = 'Not set', ...p }: Common & { options: Array<{ value: string; label: string }>; empty?: string }) {
  const id = useId();
  return (
    <Wrap id={id} {...p}>
      <select {...about(id, p)} value={p.value} onChange={(e) => p.onChange(e.target.value)} className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-base outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 md:text-[13px]">
        <option value="">{empty}</option>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </Wrap>
  );
}

export function Section({ title, about, children }: { title: string; about?: string; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="grid gap-x-8 gap-y-4 border-t border-border/70 px-4 py-6 first:border-t-0 sm:px-6 lg:grid-cols-[220px_minmax(0,1fr)]">
      <div>
        <h2 className="text-[14px] font-semibold">{title}</h2>
        {about && <p className="mt-1 max-w-[46ch] text-[12.5px] text-muted-foreground">{about}</p>}
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  );
}
