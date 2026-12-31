/** The firms FDA asks for on a line, a row for each role: first the ones it always needs. */
import { useState } from 'react';
import type { ABIDocumentDraft } from '@/api/client';
import type { FdaChoice, Firm, PgaDeclaration, PgaDraftIssue } from '@/types/pga';
import { ComboboxField, SelectField } from '../shared';
import { FirmPicker } from './FirmPicker';
import { ABROAD, PastRefusalsOf } from './PastRefusals';
import { firmsOnEntry, FSVP_EXEMPTIONS, kindOf, MAKERS, placesOf, roleName, rolesFor, seat, unseat, type DraftItem } from './lineData';

export function FdaFirms({ choice, declaration, draft, item, issues, showBlank, onChange, onEdited }: {
  choice: FdaChoice; declaration: PgaDeclaration; draft: ABIDocumentDraft; item: DraftItem; issues: PgaDraftIssue[]; showBlank: boolean;
  onChange: (change: (now: PgaDeclaration) => PgaDeclaration) => void;
  /** The saved firm changed: other lines can name it too. */
  onEdited: (firm: Firm) => void;
}) {
  const [added, setAdded] = useState<string[]>([]);
  const { parties, affirmations = [] } = declaration.data!;
  const roles = rolesFor(choice, declaration);
  const errors = issues.filter((i) => i.severity === 'error');
  const named = (code: string) => parties.some((p) => p.role === code);
  // Exactly one of these: which one is a question of its own when there is a choice.
  const oneOf = roles.filter((r) => r.need === 'oneOf');
  const maker = oneOf.length === 1 ? oneOf[0].code : oneOf.find((r) => added.includes(r.code) || named(r.code))?.code;
  const exemption = affirmations.find((a) => a.code in FSVP_EXEMPTIONS)?.code ?? '';
  const askedFor = (code: string) => !(code === 'FSV' && exemption) && errors.some((i) => i.field === `data.parties.${code}`);
  const needed = (r: (typeof roles)[number]) => r.need === 'required' || r.code === maker || askedFor(r.code);
  const shown = roles.filter((r) => needed(r) || added.includes(r.code) || named(r.code));
  const rest = roles.filter((r) => !shown.includes(r) && r.need !== 'oneOf' && !(r.code === 'FSV' && exemption));
  const onEntry = firmsOnEntry(draft, item);
  const about = [...new Set(errors.filter((i) => i.field === 'data.parties' && (showBlank || maker)).map((i) => i.message))];

  // Said at the question itself, where there is one.
  const whoMade = oneOf.length > 1 ? about.join(' ') || undefined : undefined;

  const problems = (code: string) => {
    const at = parties.findIndex((p) => p.role === code);
    return [...new Set(errors.filter((i) => (at < 0 ? showBlank && i.field === `data.parties.${code}` : i.field.startsWith(`data.parties[${at}]`))).map((i) => i.message))];
  };
  const remove = (code: string) => { setAdded((a) => a.filter((c) => c !== code)); onChange((now) => unseat(now, code)); };
  const makeIt = (code: string) => {
    // Also one these rules no longer offer: only one of them can be named.
    const others = [...MAKERS].filter((c) => c !== code);
    setAdded((a) => [...a.filter((c) => !others.includes(c)), code]);
    onChange((now) => others.reduce(unseat, now));
  };
  const exempt = (code: string) => onChange((now) => {
    const { data } = code ? unseat(now, 'FSV') : now;
    return { ...now, data: { ...data!, affirmations: [...(data!.affirmations ?? []).filter((a) => !(a.code in FSVP_EXEMPTIONS)), ...(code ? [{ code }] : [])] } };
  });
  const exemptions = choice.affirmations.filter((a) => a.code in FSVP_EXEMPTIONS);

  return (
    <div className="space-y-3">
      <h6 className="text-[13px] font-semibold">Firms</h6>
      {!whoMade && about.length > 0 && <ul className="space-y-0.5 text-xs text-urgent">{about.map((m) => <li key={m}>{m}</li>)}</ul>}
      {oneOf.length > 1 && (
        <SelectField label="Who grew it" required value={maker ?? ''} placeholder="Choose one" error={whoMade} note="The grower if you know it, else the consolidator." className="md:max-w-[50%]" options={oneOf.map((r) => ({ value: r.code, label: roleName(r) }))} onChange={makeIt} />
      )}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {shown.map((r) => {
          const value = parties.find((p) => p.role === r.code);
          return (
            <div key={r.code} className="space-y-1.5">
              <FirmPicker
                label={roleName(r)} code={r.code} required={needed(r)} value={value} others={parties.filter((p) => p.role !== r.code)} onEntry={ABROAD.has(r.code) ? [...onEntry].reverse() : onEntry}
                problems={problems(r.code)} onPick={(firm) => onChange((now) => seat(now, r.code, firm, choice))} onEdited={onEdited}
                place={`${placesOf(draft)} ${kindOf(declaration)} ${declaration.data!.priorNotice?.kind ?? ''}`} onRemove={value || !needed(r) ? () => remove(r.code) : undefined}
              />
              {value && <PastRefusalsOf firm={value} />}
            </div>
          );
        })}
        {exemptions.length > 0 && (exemption || shown.some((r) => r.code === 'FSV')) && (
          <SelectField
            label="Does the FSVP rule apply" value={exemption} hint="The Foreign Supplier Verification Program: a U.S. importer answers for the safety of imported food."
            options={[{ value: '', label: 'Yes, name the FSVP importer' }, ...exemptions.map((a) => ({ value: a.code, label: FSVP_EXEMPTIONS[a.code] }))]} onChange={exempt}
          />
        )}
      </div>
      {rest.length > 0 && (
        <ComboboxField
          label="Add another firm" value="" placeholder="Choose its role" searchPlaceholder="Search roles" className="md:max-w-[50%]"
          options={rest.map((r) => ({ value: r.code, label: `${r.code} — ${roleName(r)}` }))} onChange={(code) => setAdded((a) => [...a, code])}
        />
      )}
    </div>
  );
}
