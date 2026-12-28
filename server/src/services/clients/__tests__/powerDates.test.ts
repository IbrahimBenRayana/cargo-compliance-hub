import { describe, expect, it } from 'vitest';
import { asDay, lastDay, statusOf, today } from '../powerDates.js';

const d = (s: string) => new Date(s);
const power = (signedOn: string, expiresOn: string | null = null, revokedOn: string | null = null) => ({ signedOn: d(signedOn), expiresOn: expiresOn ? d(expiresOn) : null, revokedOn: revokedOn ? d(revokedOn) : null });

describe('how long a power of attorney lasts', () => {
  it.each([['2024-02-29', '2026-02-28'], ['2025-02-28', '2027-02-28'], ['2025-12-31', '2027-12-31'], ['2026-03-01', '2028-03-01']])('a partnership one signed %s lasts until %s', (signed, last) => {
    expect(asDay(lastDay(power(signed), 'PARTNERSHIP')!.on)).toBe(last);
  });
  it.each([['2026-10-31', 'valid'], ['2026-11-01', 'ending'], ['2026-12-31', 'ending'], ['2027-01-01', 'expired']])('on %s one that ends December 31 is %s', (on, status) => {
    expect(statusOf(power('2025-01-01', '2026-12-31'), 'LLC', d(on))).toBe(status);
  });
  it('one revoked is revoked, also when its date is still ahead or already past', () => {
    expect(statusOf(power('2025-01-01', '2030-01-01', '2026-01-01'), 'LLC', d('2026-06-01'))).toBe('revoked');
    expect(statusOf(power('2020-01-01', '2021-01-01', '2020-06-01'), 'PARTNERSHIP', d('2026-06-01'))).toBe('revoked');
  });
  it('the day changes at midnight in Washington', () => {
    expect(asDay(today(d('2026-12-29T04:59:00Z')))).toBe('2026-12-28');
    expect(asDay(today(d('2026-12-29T05:00:00Z')))).toBe('2026-12-29');
  });
});
