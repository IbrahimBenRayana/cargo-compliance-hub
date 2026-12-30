/** FDA product code helpers for the wizard's FDA panel. */

export const FDA_PRODUCT_CODE_BUILDER_URL = 'https://www.accessdata.fda.gov/scripts/ora/pcb/';

export type ProductCodeOrigin = 'used-before' | 'known' | 'typed';

/** The SG Table 9-7 parts of a 7-character code, in words. */
export function decodeProductCode(code: string): string | null {
  if (!/^[0-9]{2}[A-Z0-9][A-Z-][A-Z-][A-Z0-9]{2}$/.test(code)) return null;
  const part = (c: string) => (c === '-' ? 'none' : c);
  return `Industry ${code.slice(0, 2)} · class ${code[2]} · subclass ${part(code[3])} · process ${part(code[4])} · product ${code.slice(5)}`;
}
