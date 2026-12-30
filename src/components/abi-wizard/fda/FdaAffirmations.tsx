/** What the filer affirms to FDA about the goods: a code, and for most codes a number. The ones FDA asks for here have their box ready. */
import { useState } from 'react';
import { X } from '@/components/icons';
import { Button } from '@/components/ui/button';
import type { FdaAffirmation, FdaChoice, FdaPartyRef, PgaDraftIssue } from '@/types/pga';
import { ComboboxField, SelectField, TextField } from '../shared';

export function FdaAffirmations({ choices, value, parties, without, issues, showBlank, onChange }: {
  choices: FdaChoice['affirmations']; value: FdaAffirmation[]; parties: FdaPartyRef[];
  /** Codes that have their place elsewhere in the form. */
  without: string[];
  issues: PgaDraftIssue[]; showBlank: boolean; onChange: (value: FdaAffirmation[]) => void;
}) {
  // Cleared, but still being filled in.
  const [touched, setTouched] = useState<string[]>([]);
  const about = (code: string) => issues.filter((x) => x.field === `data.affirmations.${code}` || x.field.startsWith(`data.affirmations[${value.findIndex((a) => a.code === code)}]`));
  const given = (code: string) => value.find((a) => a.code === code);
  const asked = (code: string) => issues.some((x) => x.severity === 'error' && x.field === `data.affirmations.${code}`);
  /** A firm's number, or the reason it has none: one of the two. */
  const instead = (c: (typeof choices)[number]) => (c.role ? choices.filter((x) => x.role === c.role && x.code !== c.code) : []);
  const open = (c: (typeof choices)[number]) => !given(c.code) && (asked(c.code) || touched.includes(c.code));
  const placed = choices.filter((c) => !without.includes(c.code));
  const rows = placed.filter((c) => given(c.code) || (!instead(c).some((x) => given(x.code)) && (open(c) || instead(c).some(open))));
  const left = placed.filter((c) => !rows.includes(c) && !instead(c).some((x) => given(x.code)) && (!c.role || parties.some((p) => p.role === c.role)));
  const unlisted = value.filter((a) => !choices.some((c) => c.code === a.code));
  const loose = [...new Set(issues.filter((i) => {
    const code = /^data\.affirmations(?:\.(\w+))?$/.exec(i.field);
    return code && (!code[1] || (!placed.some((c) => c.code === code[1]) && !without.includes(code[1])));
  }).map((i) => i.message))];

  const set = (c: (typeof choices)[number], v: string) => {
    setTouched((t) => (t.includes(c.code) ? t : [...t, c.code]));
    const next = { code: c.code, value: v, ...(c.role && { role: c.role }) };
    onChange(!v ? value.filter((a) => a.code !== c.code) : given(c.code) ? value.map((a) => (a.code === c.code ? { ...a, value: v } : a)) : [...value, next]);
  };
  const add = (code: string) => {
    const c = choices.find((x) => x.code === code)!;
    if (c.takesValue) setTouched((t) => [...t, code]);
    else onChange([...value, { code, ...(c.role && { role: c.role }) }]);
  };
  const remove = (code: string) => { setTouched((t) => t.filter((c) => c !== code)); onChange(value.filter((a) => a.code !== code)); };

  return (
    <div className="space-y-3">
      <div>
        <h6 className="text-[13px] font-semibold">Affirmations of compliance</h6>
        <p className="text-xs text-muted-foreground">Registration and listing numbers, and other statements FDA takes for these goods.</p>
      </div>
      {loose.length > 0 && <ul className="space-y-0.5 text-xs text-urgent">{loose.map((m) => <li key={m}>{m}</li>)}</ul>}
      {rows.length + unlisted.length > 0 && (
        <ul className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {[...rows, ...unlisted.map((a) => ({ code: a.code, description: 'not taken for these goods', takesValue: a.value !== undefined }) as (typeof choices)[number])].map((c) => {
            const mine = about(c.code);
            const now = given(c.code);
            const error = now || showBlank ? mine.find((x) => x.severity === 'error')?.message : undefined;
            const field = { label: `${c.code}: ${c.description}`, value: now?.value ?? '', error, note: mine.find((x) => x.severity === 'warning')?.message, onChange: (v: string) => set(c, v) };
            return (
              <li key={c.code} className="flex min-w-0 items-start gap-1.5">
                <div className="min-w-0 flex-1">
                  {!c.takesValue
                    ? <p className="py-1 text-sm">{field.label}{error && <span className="mt-1 block text-xs text-urgent">{error}</span>}</p>
                    : c.values
                      ? <SelectField {...field} placeholder="Choose the reason" options={c.values.map((v) => ({ value: v.code, label: `${v.code} — ${v.description}` }))} />
                      : <TextField {...field} required={asked(c.code)} maxLength={30} />}
                </div>
                {(now || !asked(c.code)) && <Button type="button" variant="ghost" size="icon" className="h-9 w-9 shrink-0" aria-label={`Remove ${c.code}`} onClick={() => remove(c.code)}><X className="h-3.5 w-3.5" aria-hidden /></Button>}
              </li>
            );
          })}
        </ul>
      )}
      {left.length > 0 && (
        <ComboboxField
          label="Add an affirmation" value="" placeholder="Search by code or name" searchPlaceholder="Such as FCE, or registration" className="md:max-w-[50%]"
          options={left.map((c) => ({ value: c.code, label: `${c.code} — ${c.description}` }))} onChange={add}
        />
      )}
    </div>
  );
}
