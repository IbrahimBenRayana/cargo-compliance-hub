/**
 * FDA product code structure and the Prior Notice product test.
 *
 * Structure — SG v2.6 Table 9-7 (same in Tables 5-6, 6-5, 10-6, 11-6 …):
 * exactly 7 characters (Table 9-6: "FDA Product Code must be exactly 7
 * characters"):
 *   1-2 industry code (N), 3 class (AN), 4 subclass (A or '-'),
 *   5 process indicator code, PIC (A or '-'), 6-7 product (AN).
 *
 * Prior Notice test — SG v2.6 section 9.4, below Table 9-7, verbatim logic:
 *   Industry IN ('07','09','69','70','71','72')
 *   OR Industry BETWEEN '02' and '05'
 *   OR Industry BETWEEN '12' and '18'
 *   OR Industry BETWEEN '20' and '42'
 *   OR Industry BETWEEN '45' and '46'
 *   OR (Industry = '50' and Class IN ('C','D','E','F','G','L'))
 *   OR (Industry = '52' and Class = 'D')
 *   OR (Industry = '54' and Subclass IN ('A','B','C','L','M'))
 */

/** Exactly 7 characters: 2 digits, class, subclass, PIC, 2-character product. */
export const FDA_PRODUCT_CODE_PATTERN = /^[0-9]{2}[A-Z0-9][A-Z-][A-Z-][A-Z0-9]{2}$/;

export interface FdaProductCodeParts {
  industry: string;
  classCode: string;
  subclass: string;
  processIndicator: string;
  product: string;
}

/** Split a product code into its SG Table 9-7 parts, or undefined if the structure is wrong. */
export function parseFdaProductCode(code: string): FdaProductCodeParts | undefined {
  const c = code.toUpperCase();
  if (!FDA_PRODUCT_CODE_PATTERN.test(c)) return undefined;
  return {
    industry: c.slice(0, 2),
    classCode: c.slice(2, 3),
    subclass: c.slice(3, 4),
    processIndicator: c.slice(4, 5),
    product: c.slice(5, 7),
  };
}

const PN_INDUSTRIES = new Set(['07', '09', '69', '70', '71', '72']);

function between(industry: string, from: string, to: string): boolean {
  return industry >= from && industry <= to;
}

/**
 * True when FDA's SG 9.4 test makes the product subject to Prior Notice.
 * Returns false for a code whose structure is invalid (the structure check
 * reports that separately).
 */
export function isPriorNoticeProduct(code: string): boolean {
  const p = parseFdaProductCode(code);
  if (!p) return false;
  const { industry, classCode, subclass } = p;
  return (
    PN_INDUSTRIES.has(industry) ||
    between(industry, '02', '05') ||
    between(industry, '12', '18') ||
    between(industry, '20', '42') ||
    between(industry, '45', '46') ||
    (industry === '50' && ['C', 'D', 'E', 'F', 'G', 'L'].includes(classCode)) ||
    (industry === '52' && classCode === 'D') ||
    (industry === '54' && ['A', 'B', 'C', 'L', 'M'].includes(subclass))
  );
}
