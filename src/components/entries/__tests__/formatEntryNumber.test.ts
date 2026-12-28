import { describe, it, expect } from 'vitest';
import { formatEntryNumber } from '../formatEntryNumber';

describe('formatEntryNumber', () => {
  it.each([
    ['QA190000703', 'QA1-9000070-3'],
    ['QA1-9000070-3', 'QA1-9000070-3'],
    ['s7p00006110', 'S7P-0000611-0'],
  ])('%s reads %s', (raw, shown) => expect(formatEntryNumber(raw)).toBe(shown));
  it('leaves a number it does not recognise as it is', () => {
    expect(formatEntryNumber('12345')).toBe('12345');
    expect(formatEntryNumber(null)).toBe('');
  });
});
