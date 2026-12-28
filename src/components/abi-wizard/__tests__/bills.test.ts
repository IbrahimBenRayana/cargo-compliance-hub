/** Step 4 shows who CBP will be told issued each bill (mirrors the server's payload/bills.ts). */
import { describe, it, expect } from 'vitest';
import type { ABIDocumentDraft } from '@/api/client';
import { readBills } from '../bills';
import { validateStep4 } from '../validators';
import { validateAbiDraft } from '../Step6Review';

const draft = (bill: Record<string, string>, code = 'MAEU', modeOfTransport = '11') =>
  ({ modeOfTransport, manifest: [{ bill: { type: 'M', ...bill }, carrier: { code } }] }) as unknown as ABIDocumentDraft;

describe('readBills', () => {
  it.each([
    ['carrier, no code in the number', { mBOL: '123456789' }, { issuer: 'MAEU', number: '123456789' }],
    ['carrier code in the number', { mBOL: 'maeu12345678' }, { issuer: 'MAEU', number: '12345678' }],
    ['another code on a long number', { mBOL: 'HLCU123456789' }, { issuer: 'HLCU', number: '123456789' }],
    ['typed issuer', { mBOL: 'HLCU12345678', issuerCode: 'HLCU' }, { issuer: 'HLCU', number: '12345678' }],
  ])('%s', (_l, bill, expected) => expect(readBills(draft(bill)).master).toEqual(expected));

  it('asks when the number names another company', () => {
    expect(readBills(draft({ mBOL: 'HLCU12345678' })).master?.error).toBe('The bill starts with HLCU but the carrier is MAEU. Who issued it?');
  });
  it('asks who issued a separate house bill, and ignores a repeated master', () => {
    expect(readBills(draft({ mBOL: '123456789', hBOL: 'LEH260068' })).house?.error).toBe('Required for a vessel entry');
    expect(readBills(draft({ mBOL: '123456789', hBOL: '123456789' })).house).toBeUndefined();
  });
  it('reads the master\'s number under another issuer as its own bill', () => {
    expect(readBills(draft({ mBOL: '123456789', hBOL: '123456789', houseIssuerCode: 'ABCD' })).house).toEqual({ issuer: 'ABCD', number: '123456789' });
    expect(readBills(draft({ mBOL: '123456789', hBOL: '123456789', houseIssuerCode: 'MAEU' })).house).toBeUndefined();
    expect(readBills(draft({ mBOL: '123456789', hBOL: 'MAEU123456789' })).house).toBeUndefined();
  });
  it('has nothing to say for air', () => expect(readBills(draft({ mBOL: '99912345675' }, 'BA', '40'))).toEqual({}));
});

it('steps 4 and 6 stop on an unsettled issuer', () => {
  const d = draft({ mBOL: 'HLCU12345678', hBOL: 'LEH260068' });
  expect(validateStep4(d)).toMatchObject({ 'bill.issuerCode': expect.stringMatching(/HLCU/), 'bill.houseIssuerCode': 'Required for a vessel entry' });
  expect(validateAbiDraft(d).missing).toEqual(expect.arrayContaining(['Master bill issuer (SCAC)', 'House bill issuer (SCAC)']));
});
