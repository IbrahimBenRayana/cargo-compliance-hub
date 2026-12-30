/** The firms FDA asks for on a line, a row for each role: first the ones it always needs. */
import { useState } from 'react';
import type { ABIDocumentDraft } from '@/api/client';
import type { FdaChoice, FdaPartyRef, Firm, PgaDeclaration, PgaDraftIssue } from '@/types/pga';
import { ComboboxField } from '../shared';
import { FirmPicker } from './FirmPicker';
import { firmsOnEntry, kindOf, placesOf, refOf, roleName, type DraftItem } from './lineData';

/** Roles of firms where the goods come from: the line's own firms are offered first. */
const ABROAD = new Set(['MF', 'DEQ', 'DFI', 'FDC']);

export function FdaFirms({ choice, declaration, draft, item, issues, showBlank, onChange, onEdited }: {
  choice: FdaChoice; declaration: PgaDeclaration; draft: ABIDocumentDraft; item: DraftItem; issues: PgaDraftIssue[]; showBlank: boolean;
  onChange: (change: (parties: FdaPartyRef[]) => FdaPartyRef[]) => void;
  /** The saved firm changed: other lines can name it too. */
  onEdited: (firm: Firm) => void;
}) {
  const [added, setAdded] = useState<string[]>([]);
  const parties = declaration.data!.parties;
  const errors = issues.filter((i) => i.severity === 'error');
  const askedFor = (code: string) => errors.some((i) => i.field === `data.parties.${code}`);
  const shown = choice.roles.filter((r) => r.need === 'required' || added.includes(r.code) || askedFor(r.code) || parties.some((p) => p.role === r.code));
  const rest = choice.roles.filter((r) => !shown.includes(r));
  const onEntry = firmsOnEntry(draft, item);
  const about = [...new Set(errors.filter((i) => i.field === 'data.parties').map((i) => i.message))];

  const problems = (code: string) => {
    const at = parties.findIndex((p) => p.role === code);
    return [...new Set(errors.filter((i) => (at < 0 ? showBlank && i.field === `data.parties.${code}` : i.field.startsWith(`data.parties[${at}]`))).map((i) => i.message))];
  };
  const pick = (code: string, firm: Firm) => onChange((now) => {
    const ref = refOf(code, firm, declaration);
    return now.some((p) => p.role === code) ? now.map((p) => (p.role === code ? ref : p)) : [...now, ref];
  });
  const remove = (code: string) => { setAdded((a) => a.filter((c) => c !== code)); onChange((now) => now.filter((p) => p.role !== code)); };

  return (
    <div className="space-y-3">
      <h6 className="text-[13px] font-semibold">Firms</h6>
      {about.length > 0 && <ul className="space-y-0.5 text-xs text-urgent">{about.map((m) => <li key={m}>{m}</li>)}</ul>}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {shown.map((r) => {
          const value = parties.find((p) => p.role === r.code);
          const needed = r.need === 'required' || askedFor(r.code);
          return (
            <FirmPicker
              key={r.code} label={roleName(r)} code={r.code} required={needed} value={value} others={parties.filter((p) => p.role !== r.code)} onEntry={ABROAD.has(r.code) ? [...onEntry].reverse() : onEntry}
              problems={problems(r.code)} onPick={(firm) => pick(r.code, firm)} onEdited={onEdited} place={`${placesOf(draft)} ${kindOf(declaration)}`} onRemove={value || !needed ? () => remove(r.code) : undefined}
            />
          );
        })}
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
