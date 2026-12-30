import { describe, expect, it } from 'vitest';
import { TEMPLATES } from '../certTemplates';

const serialOf = (key: string) => (TEMPLATES[key].body.input as { mawb?: { serial: string } }).mawb?.serial;

describe('Air CERT console templates', () => {
  it.each(Object.keys(TEMPLATES).filter(serialOf))('%s has a valid waybill check digit', (key) => {
    const serial = serialOf(key)!;
    expect(Number(serial[7])).toBe(Number(serial.slice(0, 7)) % 7);
  });

  it('files each new shipment under its own number, and amends or cancels one of those', () => {
    const filed = ['friSimple', 'friMaster', 'fxi'].map(serialOf);
    expect(new Set(filed).size).toBe(3);
    expect(serialOf('frcSimple')).toBe(serialOf('friSimple'));
    expect([serialOf('frxPart'), serialOf('fsq06')]).toEqual([serialOf('friMaster'), serialOf('friMaster')]);
    for (const later of ['fxc', 'fxx']) expect(TEMPLATES[later].body.input).toMatchObject({ mawb: { serial: serialOf('fxi') }, hawb: TEMPLATES.fxi.body.input.hawb });
  });
});
