/** ENT-01 (testing week): CBP needs a "sold to" (Buyer + tax ID) party on each line of a type 01/03 entry. */
import { describe, it, expect } from 'vitest';
import { brokerAsIorChange, canonicalIorNumber, iorNumberChange, principalChange, validateStep2, validateStep3, validateStep5 } from '../validators';
import { validateAbiDraft } from '../Step6Review';
import type { ABIDocumentDraft } from '@/api/client';

const item = (parties: Array<Record<string, string>>) => ({
  sku: 'A', htsNumber: '8507600030', description: 'BATTERIES', origin: { country: 'CN' },
  values: { currency: 'USD', exchangeRate: 1, totalValueOfGoods: 100 }, quantity1: '1', weight: { gross: '1', uom: 'K' }, parties,
});
const draft = (entryType: string, parties: Array<Record<string, string>>) => ({
  entryType,
  manifest: [{ invoices: [{ purchaseOrder: 'P', invoiceNumber: 'I', exportDate: '20261001', countryOfExport: 'CN', currency: 'USD', exchangeRate: 1, items: [item(parties)] }] }],
}) as unknown as ABIDocumentDraft;
const MFR = { type: 'manufacturer', name: 'EXAMPLE WORKS', address: '1 FACTORY RD', city: 'LEEDS', country: 'GB' };
const SELLER = { type: 'seller', name: 'EXAMPLE TRADING', address: '1 PORT RD', city: 'LEEDS', country: 'GB' };

describe('validateStep5 seller', () => {
  const problem = (type: string, ...parties: Array<Record<string, string>>) => validateStep5(draft(type, [MFR, ...parties]))['invoices.0.items.0.parties'];
  it('asks for a complete seller, as the server does before sending', () => {
    expect(problem('11')).toMatch(/Add a seller/);
    expect(problem('11', { ...SELLER, city: '' })).toMatch(/Add a seller/);
    expect(problem('11', SELLER)).toBeUndefined();
    expect(problem('86')).toBeUndefined();
  });
  it('takes one seller for the whole entry', () => {
    const d = draft('11', [MFR]);
    d.manifest![0]!.invoices![0]!.items!.push(item([MFR, SELLER]) as never);
    expect(Object.keys(validateStep5(d)).filter((k) => k.endsWith('.parties'))).toEqual([]);
  });
});

describe('validateStep5 buyer party', () => {
  it('asks for a buyer with tax ID on a type 01 line', () => {
    const e = validateStep5(draft('01', [MFR]));
    expect(Object.entries(e).find(([k]) => k.endsWith('.parties'))?.[1]).toMatch(/Buyer party with its tax ID/);
  });
  it('accepts a type 01 line with a buyer tax ID', () => {
    const e = validateStep5(draft('01', [MFR, SELLER, { type: 'buyer', taxId: '57-123456789' }]));
    expect(Object.keys(e).filter((k) => k.endsWith('.parties'))).toEqual([]);
  });
  it('does not require a buyer on an informal (11) entry', () => {
    const e = validateStep5(draft('11', [MFR, SELLER]));
    expect(Object.keys(e).filter((k) => k.endsWith('.parties'))).toEqual([]);
  });
});

describe('validateStep5 manufacturer', () => {
  const problem = (over: object) => validateStep5(draft('11', [{ ...MFR, ...over }, SELLER]))['invoices.0.items.0.parties'];
  it('asks for what CBP needs to release the goods', () => {
    expect(problem({ address: ' ' })).toMatch(/name, street, city and country/);
  });
  it('asks for the postal code of a maker in China only', () => {
    const china = { country: 'CN', city: 'SHENZHEN' };
    expect(problem(china)).toMatch(/6-digit postal code/);
    expect(problem({ ...china, postalCode: '518 000' })).toBeUndefined();
    expect(problem({})).toBeUndefined();
  });
});

describe('validateStep2 importer of record status', () => {
  const ior = (patch: Record<string, unknown>) =>
    validateStep2({ ior: { number: '12-3456789', name: 'ACME', ...patch } } as unknown as ABIDocumentDraft);
  const iorErrors = (patch: Record<string, unknown>) =>
    Object.keys(ior(patch)).filter((k) => k.startsWith('ior.'));

  it('requires a choice, with no default', () => {
    expect(iorErrors({})).toEqual(['ior.usImporterOfRecord']);
  });

  it('requires the attestation for a U.S. answer only', () => {
    expect(iorErrors({ usImporterOfRecord: true })).toEqual(['ior.usIorAttested']);
    expect(iorErrors({ usImporterOfRecord: true, usIorAttested: true })).toEqual([]);
    expect(iorErrors({ usImporterOfRecord: false })).toEqual([]);
  });

  it('checks the principal number format when the broker is IOR', () => {
    const base = { usImporterOfRecord: false, brokerActingAsIor: true };
    expect(iorErrors({ ...base, principalOnPoa: '123456789' })).toEqual(['ior.principalOnPoa']);
    for (const n of ['12-3456789', '12-3456789A1', '123-45-6789', '261303-12345']) {
      expect(iorErrors({ ...base, principalOnPoa: n })).toEqual([]);
    }
    expect(iorErrors(base)).toEqual([]);
  });
});

describe('canonicalIorNumber', () => {
  it('matches the server: hyphenated EIN, SSN and CBP-assigned numbers', () => {
    expect(canonicalIorNumber('123456789')).toBe('12-3456789');
    expect(canonicalIorNumber('12-3456789a1')).toBe('12-3456789A1');
    expect(canonicalIorNumber('123-45-6789')).toBe('123-45-6789');
    expect(canonicalIorNumber('261303 12345')).toBe('261303-12345');
    expect(canonicalIorNumber('ACME')).toBeNull();
  });
});

describe('iorNumberChange', () => {
  const us = { number: '12-3456789', name: 'ACME', usImporterOfRecord: true, usIorAttested: true, ctpatStatus: 'NONE' as const };

  it('never carries a U.S. answer over to another importer', () => {
    expect(iorNumberChange(us, '12-3456780')).toEqual({ number: '12-3456780', usIorAttested: undefined, usImporterOfRecord: undefined, ctpatStatus: undefined });
    expect(iorNumberChange(us, '12-345678')).toHaveProperty('usImporterOfRecord', undefined);
  });

  it('keeps an answer chosen while the number was still being typed, without the attestation', () => {
    const change = iorNumberChange({ ...us, number: '12-34567' }, '12-3456789');
    expect(change).toEqual({ number: '12-3456789', usIorAttested: undefined });
  });

  it('keeps everything when only the format changes', () => {
    expect(iorNumberChange(us, '123456789')).not.toHaveProperty('usImporterOfRecord');
  });
});

describe('broker acting as importer of record', () => {
  const forA = { number: '57-1234567', name: 'BROKER', brokerActingAsIor: true, principalOnPoa: '12-3456789', usImporterOfRecord: true, usIorAttested: true };

  it("never carries one client's answer over to another", () => {
    expect({ ...forA, ...principalChange(forA, '98-7654321') }).toMatchObject({ principalOnPoa: '98-7654321', usImporterOfRecord: undefined, usIorAttested: undefined });
  });

  it('keeps an answer given while the client number is still being typed, unconfirmed', () => {
    expect(principalChange({ ...forA, principalOnPoa: '12-34567' }, '12-3456789')).toEqual({ principalOnPoa: '12-3456789', usIorAttested: undefined });
  });

  it('asks again when the broker becomes, or stops being, the importer of record', () => {
    for (const on of [true, false]) {
      expect(brokerAsIorChange(on)).toMatchObject({ brokerActingAsIor: on, usImporterOfRecord: undefined, usIorAttested: undefined });
    }
  });
});

describe('validateStep3 consignee number', () => {
  const error = (taxId: string) =>
    validateStep3({ entryConsignee: { taxId } } as unknown as ABIDocumentDraft)['entryConsignee.taxId'];

  it('accepts every format CBP lists', () => {
    for (const n of ['12-3456789', '12-345678900', '12-3456789AB', '123-45-6789', '261303-12345']) expect(error(n)).toBeUndefined();
  });

  it('refuses anything else, and its own examples pass', () => {
    for (const n of ['123456789', '12-3456789A', 'ABCDEF-12345']) {
      const examples = error(n)!.match(/\d[\dA-Z]*-[\dA-Z-]+/g)!;
      expect(examples.length).toBeGreaterThanOrEqual(3);
      for (const e of examples) expect(error(e)).toBeUndefined();
    }
  });

  it('is the same check on the review step', () => {
    const missing = (taxId: string) => validateAbiDraft({ entryConsignee: { taxId } } as unknown as ABIDocumentDraft).missing;
    expect(missing('12-3456789').filter((m) => m.startsWith('Consignee Tax ID'))).toEqual([]);
    expect(missing('123456789').filter((m) => m.startsWith('Consignee Tax ID'))).toHaveLength(1);
  });
});

describe('importer of record number', () => {
  const draft = (number: string) => ({ ior: { number } }) as unknown as ABIDocumentDraft;
  it.each(['12-3456789', '12-345678900', '123-45-6789', '261303-12345'])('takes %s', (n) => {
    expect(validateStep2(draft(n))['ior.number']).toBeUndefined();
  });
  it.each(['123456789', '12-345678', 'PENDING'])('refuses %s, with an example', (n) => {
    expect(validateStep2(draft(n))['ior.number']).toMatch(/12-3456789/);
    expect(validateAbiDraft(draft(n)).missing).toContain('IOR Number format, for example 12-3456789');
  });
});
