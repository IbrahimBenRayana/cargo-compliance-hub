/** How food is packed, from the largest package to the amount in the smallest, and the lots it is from. */
import { useState } from 'react';
import { X } from '@/components/icons';
import { Button } from '@/components/ui/button';
import type { FdaChoice, FdaLineData, FdaPackagingLevel, PgaDraftIssue } from '@/types/pga';
import { ComboboxField, TextField } from '../shared';
import { ContainerSize } from './ContainerSize';
import type { DraftItem } from './lineData';
import { ListField } from './ListField';
import { hundredths, unitsOn } from './priorNotice';

const MOST = 6;
const BLANK: FdaPackagingLevel = { quantityHundredths: 0, uom: '' };

export function FdaPackaging({ units, data, item, required, issues, showBlank, onChange }: {
  units: NonNullable<FdaChoice['units']>; data: FdaLineData; item: DraftItem;
  /** A Prior Notice in the entry needs it. */
  required: boolean;
  issues: PgaDraftIssue[]; showBlank: boolean;
  onChange: (patch: Partial<FdaLineData>) => void;
}) {
  const errors = issues.filter((i) => i.severity === 'error');
  const error = (field: string, value: unknown) => (value || showBlank ? errors.find((i) => i.field === field)?.message : undefined);
  const given = data.packaging ?? [];
  const levels = given.length > 0 ? given : [BLANK];
  const onLine = given.length === 0 ? unitsOn(item.quantity1, units) : undefined;
  const nameOf = (uom: string) => units.containers.find((u) => u.code === uom)?.description.split(',')[0].toLowerCase();
  const about = errors.filter((i) => i.field === 'data.packaging');
  // Nothing given yet: said at the first box.
  const none = given.length === 0 && showBlank ? about[0]?.message : undefined;

  const change = (at: number, patch: Partial<FdaPackagingLevel>) => {
    const next = levels.map((l, i) => (i === at ? { ...l, ...patch } : l));
    // A container holds something: the next box asks what.
    if (patch.uom && at === levels.length - 1 && levels.length < MOST && units.containers.some((u) => u.code === patch.uom)) next.push(BLANK);
    onChange({ packaging: next.some((l) => l.uom || l.quantityHundredths) ? next : undefined });
  };
  const remove = (at: number) => { const next = levels.filter((_, i) => i !== at); onChange({ packaging: next.length > 0 ? next : undefined }); };

  return (
    <div className="space-y-3">
      <div>
        <h6 className="text-[13px] font-semibold">Packaging</h6>
        <p className="text-xs text-muted-foreground">From the largest package down to the amount in the smallest: 1,000 cases, 24 bottles in each, 12 fluid ounces in each. Loose goods need only their amount.</p>
      </div>
      {onLine && <Button type="button" variant="outline" size="sm" onClick={() => onChange({ packaging: [onLine] })}>Use {item.quantity1!.trim()} from the line</Button>}
      <ol className="space-y-2">
        {levels.map((level, i) => {
          const inside = i > 0 ? nameOf(levels[i - 1].uom) ?? 'package' : undefined;
          const last = i === levels.length - 1;
          const options = [...(last ? units.base : []), ...(last && levels.length === MOST ? [] : units.containers)];
          return (
            <li key={i} className="flex items-start gap-1.5">
              <div className="grid min-w-0 flex-1 grid-cols-1 gap-2 sm:grid-cols-2 md:max-w-xl">
                <Quantity
                  label={inside ? `In each ${inside}` : 'How many, or how much'} required={required} value={level.quantityHundredths}
                  error={none ?? error(`data.packaging[${i}].quantityHundredths`, level.quantityHundredths)} onChange={(quantityHundredths) => change(i, { quantityHundredths })}
                />
                <ComboboxField
                  label={i === 0 ? 'Unit' : `Unit ${i + 1}`} required={required} value={level.uom} placeholder="Choose a unit" searchPlaceholder="Such as case, bottle or kilograms"
                  options={options.map((u) => ({ value: u.code, label: `${u.code} — ${u.description}` }))} error={error(`data.packaging[${i}].uom`, level.uom)} onChange={(uom) => change(i, { uom })}
                />
              </div>
              {given.length > 0 && <Button type="button" variant="ghost" size="icon" className="mt-7 h-9 w-9 shrink-0" aria-label={`Remove level ${i + 1}`} onClick={() => remove(i)}><X className="h-3.5 w-3.5" aria-hidden /></Button>}
            </li>
          );
        })}
      </ol>
      {given.length > 0 && about.map((i) => <p key={i.message} className="text-xs text-urgent">{i.message}</p>)}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <ListField
          label="Lot numbers" required={errors.some((i) => i.field === 'data.lotNumbers')} value={data.lotNumbers} note="With commas between. Needed for canned food and infant formula."
          error={error('data.lotNumbers', data.lotNumbers)} onChange={(lotNumbers) => onChange({ lotNumbers })}
        />
        <ContainerSize value={data.containerDimensions} issues={errors} showBlank={showBlank} onChange={(containerDimensions) => onChange({ containerDimensions })} />
      </div>
    </div>
  );
}

const shown = (value: number) => (value ? String(value / 100) : '');

/** A number of at most two decimals, kept in hundredths as FDA takes it. */
function Quantity({ value, onChange, ...field }: { label: string; required: boolean; value: number; error?: string; onChange: (hundredths: number) => void }) {
  const [typed, setTyped] = useState(() => shown(value));
  const text = (hundredths(typed) ?? 0) === value ? typed : shown(value);
  return <TextField {...field} value={text} onChange={(v) => { const n = hundredths(v); if (v.trim() && n === undefined) return; setTyped(v); onChange(n ?? 0); }} />;
}
