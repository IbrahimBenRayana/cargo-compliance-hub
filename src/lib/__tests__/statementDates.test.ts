import { describe, expect, it } from 'vitest';
import { usFederalHolidays as serverHolidays } from '../../../server/src/abi-engine/calendar/usFederalHolidays';
import { isWorkingDay, suggestedPrintDate, suggestedStatementMonth, usFederalHolidays } from '../statementDates';

describe('statement date suggestions', () => {
  it('keeps the same holidays as the server', () => {
    for (let year = 2026; year <= 2032; year += 1) expect(usFederalHolidays(year)).toEqual(serverHolidays(year));
  });

  it('the 7th working day after the entry date, skipping weekends and holidays', () => {
    // Mon Jan 11 2027 + 7 working days, MLK Day (Jan 18) skipped: Thu Jan 21.
    expect(suggestedPrintDate('20270111', '20270104')).toBe('20270121');
    // Fri Dec 24 2027 is the observed Christmas, Fri Dec 31 the observed New Year.
    expect(suggestedPrintDate('20271222', '20271201')).toBe('20280104');
  });

  it('never today or before, never a weekend or holiday, never more than 90 days out', () => {
    const d = suggestedPrintDate('20261201', '20270108')!;
    expect(d > '20270108' && isWorkingDay(d)).toBe(true);
    expect(suggestedPrintDate('20270601', '20270104')).toBeNull();
    expect(suggestedPrintDate(undefined, '20270104')).toBe('20270113');
  });

  it('the statement month is the month after the entry month', () => {
    expect(suggestedStatementMonth('20270115', '20270101')).toBe('02');
    expect(suggestedStatementMonth('20271231', '20270101')).toBe('01');
    expect(suggestedStatementMonth(undefined, '20270301')).toBe('04');
  });
});
