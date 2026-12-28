import { describe, it, expect } from 'vitest';
import { COUNTRIES } from '@/data/geo';
import { ENTRY_PORTS } from '@/data/schedule-d-ports';
import { matchesEveryWord } from '../optionSearch';

type Option = { value: string; label: string; keywords?: string[] };
/** What the list shows: best score first, ties in list order (cmdk's sort is stable). */
const search = (options: Option[], text: string) =>
  options.map((o, i) => ({ o, i, score: matchesEveryWord(o.label, text, o.keywords) })).filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.i - b.i).map((x) => x.o);
const first = (options: Option[], text: string) => search(options, text)[0]?.value;

describe('option search', () => {
  it.each([
    ['US', 'US'], ['us', 'US'], ['United States', 'US'], ['USA', 'US'], ['CN', 'CN'], ['china', 'CN'], ['chin', 'CN'],
    ['united k', 'GB'], ['UK', 'GB'], ['IN', 'IN'], ['India', 'IN'], ['Niger', 'NE'], ['Guinea', 'GN'], ['DE', 'DE'], ['korea south', 'KR'],
  ])('country "%s" lists %s first', (text, code) => expect(first(COUNTRIES, text)).toBe(code));

  it('puts an exact port code first, then names that start with the words', () => {
    expect(first(ENTRY_PORTS, '2704')).toBe('2704');
    expect(search(ENTRY_PORTS, 'new')[0].label).toMatch(/ — New /);
    expect(search(ENTRY_PORTS, 'los angeles')[0].label).toMatch(/ — Los Angeles/);
  });

  it('matches every word in any order and nothing else', () => {
    expect(matchesEveryWord('2704 — Los Angeles, CA', 'angeles los')).toBeGreaterThan(0);
    expect(matchesEveryWord('2704 — Los Angeles, CA', 'los vegas')).toBe(0);
    expect(matchesEveryWord('2704 — Los Angeles, CA', '')).toBeGreaterThan(0);
  });
});
