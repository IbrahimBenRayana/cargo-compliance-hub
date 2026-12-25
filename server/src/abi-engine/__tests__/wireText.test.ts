import { describe, expect, it } from 'vitest';
import { wireText } from '../payload/wireText.js';

describe('wireText', () => {
  it.each([
    ['Société Générale SA', 'SOCIETE GENERALE SA'],
    ['8 King\u2019s Rd \u2013 Unit 4', "8 KING'S RD - UNIT 4"],
    ['Łódź Straße Ø', 'LODZ STRASSE O'],
    ['深圳电池 Battery', 'BATTERY'],
    ['深圳电池', ''],
    [undefined, ''],
  ])('%s', (raw, sent) => expect(wireText(raw)).toBe(sent));
});
