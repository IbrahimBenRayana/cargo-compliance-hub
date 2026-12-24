/** Codes as a filer reads them on Review: the code CBP receives, then CBP's name for it. */
import { BOND_TYPES, MODES_OF_TRANSPORT, PAYMENT_TYPE_CODES, QUANTITY_UOM } from '@/data/abiEnums';
import { ENTRY_PORTS } from '@/data/schedule-d-ports';
import { US_STATES } from '@/data/geo';

/** Appendix B, Entry Type Codes. */
const ENTRY_TYPE_NAMES = [
  { value: '01', label: '01 — Consumption, free and dutiable' },
  { value: '03', label: '03 — Consumption, antidumping/countervailing duty' },
  { value: '11', label: '11 — Informal, free and dutiable' },
  { value: '86', label: '86 — Section 321' },
];

const named = (options: readonly { value: string; label: string }[]) => (code: string | number | undefined | null): string => {
  if (!code) return '—';
  return options.find((o) => o.value === String(code))?.label.replace(' — ', ' ') ?? String(code);
};

export const entryTypeName = named(ENTRY_TYPE_NAMES);
export const transportName = named(MODES_OF_TRANSPORT);
export const bondTypeName = named(BOND_TYPES);
export const paymentTypeName = named(PAYMENT_TYPE_CODES);
export const portName = named(ENTRY_PORTS);
export const unitName = named(QUANTITY_UOM);
export const stateName = named(US_STATES);
