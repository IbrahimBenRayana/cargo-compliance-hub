/** A draft saves whatever has been typed so far; only review and send check it. */
import { describe, it, expect } from 'vitest';
import { saveABIDocumentSchema, createABIDocumentSchema, abiDocumentBodySchema, entryDataIssues, draftSaveMessage } from '../abiDocument.js';
import { extractDenormFromPayload } from '../../services/abiDocumentMapper.js';
import { entryBody } from '../../services/__tests__/fixtures/entryBody.js';

const save = (payload: unknown) => saveABIDocumentSchema.safeParse({ payload });

describe('saving a draft', () => {
  it('keeps a half-typed entry exactly as typed', () => {
    const payload = {
      entryType: '01', entryNumber: 'S7P-12', firms: '',
      dates: { entryDate: '2026' }, location: { portOfEntry: '27', destinationStateUS: '' },
      bond: { suretyCode: '1' }, payment: { typeCode: 6, periodicStatementMonth: '' },
      entryConsignee: { name: '', taxId: '12-34', country: '' },
      manifest: [{
        bill: { mBOL: '', hBOL: '' }, ports: { portOfUnlading: '2', foreignPortOfLading: '57' }, quantityUOM: 'CT',
        invoices: [{ purchaseOrder: '', currency: '', exchangeRate: 0, items: [{ sku: '', htsNumber: '8507', description: '', quantity1: '', weight: { gross: '', uom: 'K' }, parties: [], adCvdCases: [{ caseNumber: 'A-570', rateType: 'S' }] }] }],
      }],
    };
    const parsed = save(payload);
    expect(parsed.success ? parsed.data.payload : parsed.error.issues).toEqual(payload);
  });

  it('treats an emptied number or choice as not answered', () => {
    const parsed = save({ bond: { type: '', stbAmount: null }, manifest: [{ invoices: [{ relatedParties: '', items: [{ values: { totalValueOfGoods: null } }] }] }] });
    expect(parsed.success && parsed.data.payload).toEqual({ bond: {}, manifest: [{ invoices: [{ items: [{ values: {} }] }] }] });
  });

  it('still drops unknown keys, so nobody can write the attestation stamp', () => {
    const parsed = save({ ior: { number: '1', usIorAttestedAt: 'x' } });
    expect(parsed.success && parsed.data.payload).toEqual({ ior: { number: '1' } });
  });

  it('says which field is wrong when a save is refused', () => {
    const parsed = save({ manifest: [{ invoices: [{ items: [{}, { values: { totalValueOfGoods: 'ten' } }] }] }] });
    expect(parsed.success).toBe(false);
    expect(draftSaveMessage(parsed.error!)).toMatch(/^Not saved\. Invoice 1, line 2, total value: /);
  });

  it('leaves the public API strict', () => {
    expect(createABIDocumentSchema.safeParse({ payload: { entryNumber: 'S7P-12' } }).success).toBe(false);
  });
});

describe('list columns of a half-typed draft', () => {
  it('stores only complete values in the short and unique columns', () => {
    expect(extractDenormFromPayload({
      entryNumber: 'S7P-12', modeOfTransport: '110', location: { portOfEntry: '27041234567', destinationStateUS: 'CAL' }, dates: { entryDate: '2026' },
      ior: { name: 'X'.repeat(300) }, manifest: [{ bill: { mBOL: '' } }],
    })).toMatchObject({ entryNumber: null, modeOfTransport: '', portOfEntry: null, destinationStateUS: null, entryDate: null, mbolNumber: null, iorName: 'X'.repeat(255) });
    expect(extractDenormFromPayload({ entryNumber: 'S7P-1234567-8', dates: { entryDate: '20260820' } })).toMatchObject({ entryNumber: 'S7P12345678', entryDate: '20260820' });
  });
});

describe('entryDataIssues', () => {
  it('is empty for a complete entry', () => {
    const body = entryBody();
    expect(abiDocumentBodySchema.safeParse(body).success).toBe(true);
    expect(entryDataIssues(body)).toEqual([]);
  });

  it('names every missing or malformed field in words, with the cross-field rules', () => {
    const body = entryBody() as any;
    delete body.firms;
    body.entryConsignee.taxId = '12-34';
    body.manifest[0].invoices[0].items[0].htsNumber = '8507';
    body.bond = { type: '9', suretyCode: '123', taxId: '1' };
    const messages = entryDataIssues(body).map((i) => i.message);
    expect(messages).toContain('FIRMS code: missing');
    expect(messages).toContain('Invoice 1, line 1, HTS number: HTS must be 10 digits');
    expect(messages.some((m) => m.startsWith('Consignee, tax ID: Use an EIN'))).toBe(true);
    expect(messages).toContain('A single transaction bond needs its amount');
  });
});
