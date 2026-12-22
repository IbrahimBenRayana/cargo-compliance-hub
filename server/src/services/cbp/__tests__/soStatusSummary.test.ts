/**
 * BUG-043: CBP's cargo release status notifications (SO) are read, so they
 * match their entry by entry number. Fixtures are the real CERT messages for
 * entries 06102 and 06110: a 7-day cancellation warning (25), then "no bill
 * match after 30 days" (26) and "entry cancelled" (23) a week later.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { summarizeResponse } from '../responses.js';

const fixture = (name: string) => fs.readFileSync(new URL(`./fixtures/${name}.txt`, import.meta.url), 'utf8').split('\n');

describe('summarizeResponse: SO', () => {
  it('reads the entry number and the cancellation warning', () => {
    const s = summarizeResponse('SO', fixture('so-25-warning-06102'));
    expect(s.parseError).toBeUndefined();
    expect(s.verdict).toBe('INFO');
    expect(s.keys.entryNumber).toBe('S7P00006102');
    expect(s.notices).toEqual([{ code: '25', date: '102426', time: '0000', narrative: 'ENTRY WILL BE CANCELLED IN 7 DAYS' }]);
    expect(s.conditions[0]).toMatchObject({ source: 'cargo-release-status', code: '25', blocking: true });
    expect(s.conditions[0].guidance).toMatch(/7 days/);
    expect(s.conditions[0].explanation).toBe('From CBP, Oct 24, 2026');
  });

  it('reads every notice in a message, in order', () => {
    const s = summarizeResponse('SO', fixture('so-26-23-cancelled-06110'));
    expect(s.keys.entryNumber).toBe('S7P00006110');
    expect(s.notices?.map((n) => n.code)).toEqual(['26', '23']);
    expect(s.conditions.map((c) => c.narrative)).toEqual(['NO BILL MATCH AFTER 30 DAYS', 'ENTRY CANCELLED']);
  });

  it('keeps a malformed SO for review instead of throwing', () => {
    const s = summarizeResponse('SO', ['garbage']);
    expect(s.verdict).toBe('INFO');
    expect(s.keys.entryNumber).toBeUndefined();
  });
});
