/**
 * Free text for a CATAIR field: accents become plain letters, typographic
 * quotes and dashes their keyboard form, and anything else CBP's character
 * set cannot hold is dropped, instead of refusing the send.
 */
const PLAIN: Record<string, string> = {
  '\u2018': "'", '\u2019': "'", '\u201C': '"', '\u201D': '"', '\u2013': '-', '\u2014': '-', '\u00A0': ' ',
  '\u00D8': 'O', '\u0141': 'L', '\u0110': 'D', '\u00C6': 'AE', '\u0152': 'OE', '\u0130': 'I',
};
export function wireText(raw: string | undefined | null): string {
  return (raw ?? '')
    .toUpperCase()
    .replace(/[^\x20-\x7E]/g, (c) => PLAIN[c] ?? c)
    .normalize('NFKD')
    .replace(/[\t\r\n]+/g, ' ')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/ +/g, ' ')
    .trim();
}
