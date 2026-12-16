/** Air entries (MOT 40/41): master AWB and IATA carrier instead of BOL and SCAC. */
import { describe, it, expect } from 'vitest';
import { isAirEntry, validateStep4 } from '../validators';
import type { ABIDocumentDraft } from '@/api/client';

const draft = (modeOfTransport: string, mBOL: string, carrier: string) => ({
  modeOfTransport,
  manifest: [{ bill: { type: 'M', mBOL, hBOL: 'H1' }, carrier: { code: carrier }, ports: { portOfUnlading: '4701' }, quantity: '1', quantityUOM: 'PCS' }],
}) as unknown as ABIDocumentDraft;

describe('air entries in step 4', () => {
  it('treats MOT 40 and 41 as air', () => {
    expect(isAirEntry({ modeOfTransport: '40' })).toBe(true);
    expect(isAirEntry({ modeOfTransport: '41' })).toBe(true);
    expect(isAirEntry({ modeOfTransport: '11' })).toBe(false);
  });
  it('accepts an 11-character master AWB and a 2-character IATA carrier', () => {
    expect(validateStep4(draft('40', '99912345675', 'BA'))).toEqual({});
  });
  it('refuses a vessel-style bill or a SCAC on an air entry', () => {
    const e = validateStep4(draft('40', 'MAEU1234567890', 'MAEU'));
    expect(e['bill.mBOL']).toMatch(/master AWB/);
    expect(e['carrier.code']).toMatch(/IATA/);
  });
  it('leaves vessel entries as they were', () => {
    const e = validateStep4(draft('11', 'MAEU1234567890', 'MAEU'));
    expect(e['bill.mBOL']).toBeUndefined();
    expect(e['carrier.code']).toBeUndefined();
  });
});
