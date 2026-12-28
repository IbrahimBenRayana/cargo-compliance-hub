/**
 * Free text for a CATAIR field: accents become plain letters, and typographic
 * marks, fractions and superscripts their keyboard form. Other symbols become
 * a space. A letter or digit with no plain form (Chinese, Greek) is left in
 * place, so the codec refuses the send: dropping it would change what we tell CBP.
 */
const PLAIN: Record<string, string> = {
  '\u2018': "'", '\u2019': "'", '\u2032': "'", '\u00B4': "'", '\u02BC': "'", '\u201C': '"', '\u201D': '"', '\u2033': '"',
  '\u2010': '-', '\u2011': '-', '\u2012': '-', '\u2013': '-', '\u2014': '-', '\u2015': '-', '\u2212': '-',
  '\u00D7': 'X', '\u00D8': 'O', '\u0141': 'L', '\u0110': 'D', '\u00D0': 'D', '\u00DE': 'TH', '\u00C6': 'AE', '\u0152': 'OE',
};
export function wireText(raw: string | undefined | null): string {
  return (raw ?? '')
    .replace(/\u00B5/g, 'U') // the micro sign; its capital is a Greek letter
    .replace(/([0-9])(?=[\u00BC-\u00BE\u2150-\u215E])/g, '$1 ') // 1½ is 1 1/2
    .replace(/[\u00B2\u00B3\u00B9\u2070\u2074-\u2079]+/g, (s) => `^${s}`) // 10² is 10^2
    .toUpperCase()
    .replace(/[^\x20-\x7E]/g, (c) => PLAIN[c] ?? c)
    .normalize('NFKD')
    .replace(/\u2044/g, '/')
    .replace(/\p{M}/gu, '')
    .replace(/[^\x20-\x7E\p{L}\p{N}]/gu, ' ')
    .toUpperCase()
    .replace(/ +/g, ' ')
    .trim();
}
