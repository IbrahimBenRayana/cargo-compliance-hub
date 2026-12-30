/** Several numbers in one box, with commas between. What was typed stays as it was typed. */
import { useState } from 'react';
import { TextField } from '../shared';
import { listOf } from './priorNotice';

const same = (a: string[] | undefined, b: string[] | undefined) => (a ?? []).join('\n') === (b ?? []).join('\n');

export function ListField({ value, clean, onChange, ...field }: {
  label: string; required?: boolean; note?: string; hint?: string; error?: string; className?: string;
  value: string[] | undefined;
  clean?: (v: string) => string;
  onChange: (value: string[] | undefined) => void;
}) {
  const [typed, setTyped] = useState(() => (value ?? []).join(', '));
  // Changed from elsewhere, such as another line of the same shipment.
  const text = same(listOf(typed, clean), value) ? typed : (value ?? []).join(', ');
  return <TextField {...field} value={text} onChange={(v) => { setTyped(v); onChange(listOf(v, clean)); }} />;
}
