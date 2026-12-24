/**
 * Which bill type an ISF on file uses. A house bill that just repeats the
 * master bill (accepted by the API and by CBP) is a regular bill: loading it
 * as a house bill made the wizard block every edit (BUG-016). The same number
 * from another issuer is a second bill, so it stays a house bill.
 */
export function billTypeOf(f: { masterBol?: string | null; houseBol?: string | null; scacCode?: string | null; houseBillScac?: string | null }): 'HOUSE' | 'REGULAR' {
  const clean = (v?: string | null) => (v ?? '').trim().toUpperCase();
  const house = clean(f.houseBol);
  const issuer = clean(f.houseBillScac);
  // A draft from a template can know who issues the house bill before it has any number.
  if (!house) return issuer && !clean(f.masterBol) ? 'HOUSE' : 'REGULAR';
  return house !== clean(f.masterBol) || (issuer && issuer !== clean(f.scacCode)) ? 'HOUSE' : 'REGULAR';
}
