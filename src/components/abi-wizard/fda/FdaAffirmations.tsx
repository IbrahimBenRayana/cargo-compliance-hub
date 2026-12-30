/** What the filer affirms to FDA about the goods: a code, and for most codes a number. */
import { X } from '@/components/icons';
import { Button } from '@/components/ui/button';
import type { FdaAffirmation, FdaChoice, PgaDraftIssue } from '@/types/pga';
import { ComboboxField, TextField } from '../shared';

export function FdaAffirmations({ choices, value, issues, onChange }: {
  choices: FdaChoice['affirmations']; value: FdaAffirmation[]; issues: PgaDraftIssue[]; onChange: (value: FdaAffirmation[]) => void;
}) {
  const nameOf = (code: string) => choices.find((c) => c.code === code)?.description ?? code;
  const left = choices.filter((c) => !value.some((a) => a.code === c.code));
  // About the ones not there, or about all of them: 'data.affirmations.FCE', 'data.affirmations'.
  const missing = [...new Set(issues.filter((i) => /^data\.affirmations(\.|$)/.test(i.field)).map((i) => i.message))];
  return (
    <div className="space-y-3">
      <div>
        <h6 className="text-[13px] font-semibold">Affirmations of compliance</h6>
        <p className="text-xs text-muted-foreground">Registration and listing numbers, and other statements FDA takes for these goods. The more you give, the fewer questions FDA has.</p>
      </div>
      {missing.length > 0 && <ul className="space-y-0.5 text-xs text-urgent">{missing.map((m) => <li key={m}>{m}</li>)}</ul>}
      {value.length > 0 && (
        <ul className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {value.map((a, i) => {
            const about = issues.filter((x) => x.field.startsWith(`data.affirmations[${i}]`));
            const error = about.find((x) => x.severity === 'error')?.message;
            const label = `${a.code}: ${nameOf(a.code)}`;
            return (
              <li key={a.code} className="flex min-w-0 items-start gap-1.5">
                <div className="min-w-0 flex-1">
                  {choices.find((c) => c.code === a.code)?.takesValue === false
                    ? <p className="py-1 text-sm">{label}{error && <span className="mt-1 block text-xs text-urgent">{error}</span>}</p>
                    : <TextField label={label} value={a.value ?? ''} maxLength={30} error={error} note={about.find((x) => x.severity === 'warning')?.message} onChange={(v) => onChange(value.map((x, j) => (j === i ? { ...x, value: v || undefined } : x)))} />}
                </div>
                <Button type="button" variant="ghost" size="icon" className="h-9 w-9 shrink-0" aria-label={`Remove ${a.code}`} onClick={() => onChange(value.filter((_, j) => j !== i))}><X className="h-3.5 w-3.5" aria-hidden /></Button>
              </li>
            );
          })}
        </ul>
      )}
      {left.length > 0 && (
        <ComboboxField
          label="Add an affirmation" value="" placeholder="Search by code or name" searchPlaceholder="Such as FCE, or registration" className="md:max-w-[50%]"
          options={left.map((c) => ({ value: c.code, label: `${c.code} — ${c.description}` }))} onChange={(code) => onChange([...value, { code }])}
        />
      )}
    </div>
  );
}
