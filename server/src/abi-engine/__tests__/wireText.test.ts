import { describe, expect, it } from 'vitest';
import { wireText } from '../payload/wireText.js';

describe('wireText', () => {
  it.each([
    ['Société Générale SA', 'SOCIETE GENERALE SA'],
    ['8 King\u2019s Rd \u2013 Unit 4', "8 KING'S RD - UNIT 4"],
    ['Łódź Straße Ø', 'LODZ STRASSE O'],
    ['½ inch bolts, 1½ in', '1/2 INCH BOLTS, 1 1/2 IN'],
    ['2×4 lumber 10² mm', '2X4 LUMBER 10^2 MM'],
    ['Nº 5 № 12, 3″ pipe', 'NO 5 NO 12, 3" PIPE'],
    ['5 µm at 40°C', '5 UM AT 40 C'],
    ['ACME® Co\u2011op', 'ACME CO-OP'],
    [undefined, ''],
  ])('%s', (raw, sent) => expect(wireText(raw)).toBe(sent));

  it('keeps a letter it cannot write, so the send is refused instead of changed', () => {
    expect(wireText('上海市浦东 123号')).toMatch(/上海/);
    expect(wireText('深圳电池 Battery')).toMatch(/深圳电池 BATTERY/);
  });
});
