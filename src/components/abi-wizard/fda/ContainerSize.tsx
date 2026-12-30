/** The size of a can in inches and sixteenths, which FDA takes in place of its volume. */
import type { PgaDraftIssue } from '@/types/pga';
import { SelectField, TextField } from '../shared';

const SHAPES: Record<string, string[]> = { round: ['Diameter', 'Height'], rectangular: ['Width', 'Height', 'Length'] };
const SIXTEENTHS = Array.from({ length: 16 }, (_, n) => ({ value: String(n).padStart(2, '0'), label: n === 0 ? 'None' : `${n}/16` }));

export function ContainerSize({ value, issues, showBlank, onChange }: { value: string[] | undefined; issues: PgaDraftIssue[]; showBlank: boolean; onChange: (value: string[] | undefined) => void }) {
  const asked = issues.some((i) => i.field === 'data.affirmations.VOL');
  if (!value && !asked) return null;
  const sides = value?.length === 3 ? SHAPES.rectangular : SHAPES.round;
  const set = (at: number, inches: string, sixteenths: string) => onChange(value!.map((v, i) => (i === at ? (inches || sixteenths !== '00' ? inches.padStart(2, '0') + sixteenths : '') : v)));
  const error = value && (showBlank || value.every(Boolean)) ? issues.find((i) => i.field === 'data.containerDimensions')?.message : undefined;
  return (
    <div className="space-y-2">
      <SelectField
        label="Size of the container" value={value ? (value.length === 3 ? 'rectangular' : 'round') : ''} error={error} note="In place of the volume, if that is easier."
        options={[{ value: '', label: 'I give the volume' }, { value: 'round', label: 'Round' }, { value: 'rectangular', label: 'Rectangular' }]}
        onChange={(shape) => onChange(shape ? SHAPES[shape].map(() => '') : undefined)}
      />
      {value && sides.map((side, i) => {
        const inches = value[i] ? String(Number(value[i].slice(0, 2))) : '';
        const sixteenths = value[i]?.slice(2) || '00';
        return (
          <div key={side} className="grid grid-cols-2 gap-2">
            <TextField label={`${side}, inches`} required value={inches === '0' && sixteenths === '00' ? '' : inches} maxLength={2} onChange={(v) => set(i, v.replace(/\D/g, ''), sixteenths)} />
            <SelectField label={`${side}, sixteenths`} value={sixteenths} options={SIXTEENTHS} onChange={(v) => set(i, inches, v)} />
          </div>
        );
      })}
    </div>
  );
}
