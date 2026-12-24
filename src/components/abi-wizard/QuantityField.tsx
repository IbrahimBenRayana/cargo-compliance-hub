/**
 * A line quantity beside its tariff's unit. The number is stored with that
 * unit; one saved without a unit is asked about, never relabelled.
 */
import type { ComponentProps } from 'react';
import type { HtsUnit } from '@/api/client';
import { Button } from '@/components/ui/button';
import { TextField } from './shared';
import { quantityLabel, shownQuantity, storedQuantity, unconfirmedUnit } from './quantities';

interface Props extends Pick<ComponentProps<typeof TextField>, 'value' | 'onChange' | 'required' | 'placeholder' | 'hint' | 'error'> {
  index: 0 | 1;
  /** null = not known; undefined = not looked up yet. */
  units: HtsUnit[] | null | undefined;
}

export function QuantityField({ index, units, value, onChange, ...field }: Props) {
  const unit = unconfirmedUnit(value, units, index);
  return (
    <div className="space-y-1.5">
      <TextField
        {...field}
        label={quantityLabel(units, index)}
        value={shownQuantity(value, units, index)}
        onChange={(v) => onChange(storedQuantity(v, units, index))}
        maxLength={26}
      />
      {unit && (
        <div className="space-y-1.5 text-xs text-muted-foreground">
          <p>This number was saved without a unit.</p>
          <Button type="button" variant="outline" size="sm" onClick={() => onChange(storedQuantity(value, units, index))}>
            Yes, it is {value.trim()} {unit.name} ({unit.code})
          </Button>
        </div>
      )}
    </div>
  );
}
