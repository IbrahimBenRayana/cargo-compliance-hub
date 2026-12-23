/**
 * Document extraction: putting the values the user accepted into the ISF
 * wizard's form state. Pure: the form comes in, a new form goes out.
 *
 * A field that already holds a different value is overwritten only when the
 * user chose that (`replace`); otherwise it is returned in `kept`.
 */

export interface AcceptedValue {
  path: string;
  value: string;
  /** The user chose this over a different value already on the form. */
  replace?: boolean;
}

interface PartyLike { name: string; address1: string; address2: string; city: string; state: string; zip: string; country: string }

/** The parts of the wizard's form state this touches. The wizard's own type satisfies it. */
export interface ExtractionFormShape {
  masterBol: string;
  houseBol: string;
  billType: 'HOUSE' | 'REGULAR';
  additionalManufacturers: PartyLike[];
  commodities: object[];
  containers: Array<{ number: string; type: string }>;
  isf5: object;
}

export interface FormFactories<F extends ExtractionFormShape> {
  party: () => F['additionalManufacturers'][number];
  commodity: () => F['commodities'][number];
  container: () => F['containers'][number];
}

/** Never set from documents, whatever arrives: tax identifiers and bond data are entered by a person. */
const NEVER = /^(importerNumber|consigneeNumber|bond\w*|isfFilerMode|filingType)$/;
const PARTY_KEYS = new Set(['seller', 'buyer', 'shipToParty', 'manufacturer', 'consolidator', 'containerStuffingLocation', 'consigneeAddress']);
/**
 * Units the form pre-selects, with the number each belongs to. While that
 * number is empty the unit is nobody's choice and the document's may replace it.
 */
const DEFAULTED: Record<string, string> = { quantityUOM: 'quantity', weightUOM: 'weight' };

const text = (v: unknown) => (v === undefined || v === null ? '' : String(v).trim());
export const sameValue = (a: unknown, b: string) => text(a).toLowerCase() === b.trim().toLowerCase();
const empty = (v: unknown) => text(v) === '';

/**
 * What the form holds at a path, or '' when the field is free to take a value:
 * empty, a pre-selected unit beside an empty number, or not a field at all.
 * A container is never replaced, only added, so it is reported only when that
 * very number (`value`) is already on the form.
 */
export function formValue(form: ExtractionFormShape, path: string, value = ''): string {
  const f = form as unknown as Record<string, any>;
  let m: RegExpExecArray | null;
  if (/^containers\[\d+\]\.number$/.test(path)) {
    return text(f.containers.find((c: { number: string }) => value.trim() !== '' && sameValue(c.number, value))?.number);
  }
  if ((m = /^(commodities|additionalManufacturers)\[(\d+)\]\.(\w+)$/.exec(path))) {
    const row = f[m[1]]?.[Number(m[2])];
    if (!row || (DEFAULTED[m[3]] && empty(row[DEFAULTED[m[3]]]))) return '';
    return text(row[m[3]]);
  }
  if ((m = /^(\w+)\.(\w+)$/.exec(path))) return m[1] === 'isf5' || PARTY_KEYS.has(m[1]) ? text(f[m[1]]?.[m[2]]) : '';
  return typeof f[path] === 'string' ? text(f[path]) : '';
}

export function applyExtraction<F extends ExtractionFormShape>(
  form: F, accepted: AcceptedValue[], make: FormFactories<F>,
): { form: F; applied: string[]; kept: string[] } {
  const next: Record<string, any> = {
    ...form,
    additionalManufacturers: form.additionalManufacturers.map((p) => ({ ...p })),
    commodities: form.commodities.map((c) => ({ ...c })),
    containers: form.containers.map((c) => ({ ...c })),
    isf5: { ...form.isf5 },
  };
  const applied: string[] = [];
  const kept: string[] = [];

  /** Sets a value unless the form, as it came in, holds something different and the user did not choose to replace it. */
  const put = (target: Record<string, any>, key: string, value: unknown, path: string, replace?: boolean) => {
    const current = formValue(form, path);
    if (current !== '' && !sameValue(current, String(value)) && !replace) {
      kept.push(path);
      return;
    }
    target[key] = value;
    applied.push(path);
  };

  for (const { path, value, replace } of accepted) {
    let m: RegExpExecArray | null;
    if (NEVER.test(path.split(/[.[]/)[0])) continue;
    if ((m = /^containers\[\d+\]\.number$/.exec(path))) {
      const numbers = next.containers.map((c: { number: string }) => c.number.trim().toUpperCase());
      if (numbers.includes(value.toUpperCase())) { applied.push(path); continue; }
      const blank = next.containers.findIndex((c: { number: string }) => !c.number.trim());
      if (blank >= 0) next.containers[blank] = { ...next.containers[blank], number: value };
      else next.containers.push({ ...make.container(), number: value });
      applied.push(path);
    } else if ((m = /^commodities\[(\d+)\]\.(\w+)$/.exec(path))) {
      const index = Number(m[1]);
      while (next.commodities.length <= index) next.commodities.push(make.commodity());
      put(next.commodities[index], m[2], m[2] === 'manufacturerIndex' ? Number(value) : value, path, replace);
    } else if ((m = /^additionalManufacturers\[(\d+)\]\.(\w+)$/.exec(path))) {
      const index = Number(m[1]);
      while (next.additionalManufacturers.length <= index) next.additionalManufacturers.push(make.party());
      put(next.additionalManufacturers[index], m[2], value, path, replace);
    } else if ((m = /^isf5\.(\w+)$/.exec(path))) {
      put(next.isf5, m[1], value, path, replace);
    } else if ((m = /^(\w+)\.(\w+)$/.exec(path)) && PARTY_KEYS.has(m[1])) {
      next[m[1]] = { ...next[m[1]] };
      put(next[m[1]], m[2], value, path, replace);
    } else if (/^\w+$/.test(path) && path in next && typeof next[path] === 'string') {
      put(next, path, value, path, replace);
    }
    // Anything else is not a field of this form and is ignored.
  }

  // The bill type follows the bills now on the form.
  if (applied.includes('houseBol')) next.billType = 'HOUSE';
  else if (applied.includes('masterBol') && empty(next.houseBol)) next.billType = 'REGULAR';

  return { form: next as F, applied, kept };
}
