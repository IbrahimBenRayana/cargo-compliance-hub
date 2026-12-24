/**
 * A line's quantities against its tariff's reporting units. The server is the
 * authority (abi-engine/refdata/htsUnits.ts lineQuantities) and stops the send
 * on the same rules; this shows them while typing.
 */
import type { HtsUnit } from '@/api/client';

/** null = we do not know the tariff's units; undefined = not looked up yet. */
type Units = HtsUnit[] | null | undefined;

const QUANTITY = /^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?\s*([A-Z][A-Z0-9]{0,2})?$/;

export function quantityLabel(units: Units, index: 0 | 1): string {
  const base = index === 0 ? 'Quantity' : 'Second quantity';
  const unit = units?.[index];
  if (unit) return `${base}, ${unit.name} (${unit.code})`;
  return units === null ? `${base} and CBP unit code` : base;
}

function problem(raw: string, units: Units, index: 0 | 1): string | undefined {
  const unit = units?.[index];
  const text = raw.trim().toUpperCase();
  if (!text) {
    if (index === 0) return 'Required';
    return unit ? `Required: ${unit.name} (${unit.code})` : undefined;
  }
  if (units && !unit) return 'This tariff takes one quantity. Clear this one.';
  const match = QUANTITY.exec(text);
  if (!match) return 'Type a number, for example 500';
  if (unit && match[1] && match[1] !== unit.code) return `This tariff is reported in ${unit.name} (${unit.code})`;
  if (units === null && !match[1]) return 'Add the CBP unit code, for example 500 KG';
  return undefined;
}

export function quantityErrors(item: { quantity1?: string; quantity2?: string }, units: Units): { quantity1?: string; quantity2?: string } {
  const quantity1 = problem(item.quantity1 ?? '', units, 0);
  const quantity2 = problem(item.quantity2 ?? '', units, 1);
  return { ...(quantity1 && { quantity1 }), ...(quantity2 && { quantity2 }) };
}
