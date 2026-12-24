/** Step 5 asks for each quantity in the tariff's own unit, and for the second one when the tariff has two. */
import { describe, it, expect } from 'vitest';
import type { ABIDocumentDraft, HtsUnitsByNumber } from '@/api/client';
import { quantityErrors, quantityLabel } from '../quantities';
import { validateStep5 } from '../validators';
import { validateAbiDraft } from '../Step6Review';

const NO = { code: 'NO', name: 'number' };
const KG = { code: 'KG', name: 'kilograms' };

describe('quantityLabel', () => {
  it('names the unit the tariff asks for', () => {
    expect(quantityLabel([NO, KG], 0)).toBe('Quantity, number (NO)');
    expect(quantityLabel([NO, KG], 1)).toBe('Second quantity, kilograms (KG)');
  });
  it('asks for the unit when the tariff unit is not known', () => {
    expect(quantityLabel(null, 0)).toBe('Quantity and CBP unit code');
    expect(quantityLabel(undefined, 0)).toBe('Quantity');
  });
});

describe('quantityErrors', () => {
  it.each([
    ['one unit', { quantity1: '1,250.5 KG' }, [KG], {}],
    ['the unit typed too', { quantity1: '500 kg' }, [KG], {}],
    ['two units', { quantity1: '500 NO', quantity2: '80 KG' }, [NO, KG], {}],
    ['a number saved without its unit', { quantity1: '500' }, [KG], { quantity1: 'Confirm the unit: kilograms (KG)' }],
    ['an unknown unit, typed', { quantity1: '500 T' }, null, {}],
    ['units still loading', { quantity1: '500' }, undefined, {}],
    ['a missing second', { quantity1: '500 NO' }, [NO, KG], { quantity2: 'Required: kilograms (KG)' }],
    ['another unit', { quantity1: '500 NO' }, [KG], { quantity1: 'This tariff is reported in kilograms (KG)' }],
    ['words', { quantity1: 'five' }, [KG], { quantity1: 'Type a number, for example 500' }],
    ['no unit at all', { quantity1: '500' }, null, { quantity1: 'Add the CBP unit code, for example 500 KG' }],
    ['a second one it has no place for', { quantity1: '500 KG', quantity2: '3' }, [KG], { quantity2: 'This tariff takes one quantity. Clear this one.' }],
    ['nothing', { quantity1: '' }, [KG], { quantity1: 'Required' }],
  ])('%s', (_label, item, units, expected) => expect(quantityErrors(item, units)).toEqual(expected));
});

describe('the wizard steps', () => {
  const draft = { manifest: [{ invoices: [{ items: [{ htsNumber: '8507600030', quantity1: '500' }] }] }] } as unknown as ABIDocumentDraft;
  const units: HtsUnitsByNumber = { '8507600030': [NO, KG] };
  it('stop on a missing second quantity', () => {
    expect(validateStep5(draft, units)['invoices.0.items.0.quantity2']).toBe('Required: kilograms (KG)');
    expect(validateAbiDraft(draft, units).missing).toContain('Invoice 1 Item 1: Second quantity, kilograms (KG)');
  });
});
