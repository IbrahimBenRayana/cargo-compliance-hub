/** Entry quantities carry their unit ("500 KG"); the calculator's field is a number. */
import { describe, it, expect } from 'vitest';
import type { AbiDocument } from '@/api/client';
import { abiDocumentToDutyCalc } from '../duty-calc-prefill';

describe('prefill from an entry', () => {
  it('takes the number out of a quantity with a unit', () => {
    const doc = { id: 'example-1', entryType: '01', createdAt: '2026-12-01', payload: { manifest: [{ invoices: [{ items: [{ htsNumber: '8507600030', quantity1: '1,250.5 KG' }] }] }] } } as unknown as AbiDocument;
    expect(abiDocumentToDutyCalc(doc).prefill.items?.[0].quantity1).toBe('1250.5');
  });
});
