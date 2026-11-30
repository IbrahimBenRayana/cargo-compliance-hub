/**
 * Document extraction: putting the values the user accepted into the ISF
 * wizard's form state. Pure: the form comes in, a new form goes out.
 *
 * A field that already holds a different value is never overwritten here; it
 * is returned in `kept` so the wizard can say so.
 */

export interface AcceptedValue {
  path: string;
  value: string;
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
/** Units the form pre-selects: taking the document's unit over them is not overwriting anything the user typed. */
const DEFAULTED = new Set(['quantityUOM', 'weightUOM']);

const same = (a: unknown, b: string) => String(a ?? '').trim().toLowerCase() === b.trim().toLowerCase();
const empty = (v: unknown) => v === undefined || v === null || String(v).trim() === '';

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

  /** Sets a value unless something different is already there. */
  const put = (target: Record<string, any>, key: string, value: unknown, path: string) => {
    const current = target[key];
    if (!empty(current) && !same(current, String(value)) && !DEFAULTED.has(key)) {
      kept.push(path);
      return;
    }
    target[key] = value;
    applied.push(path);
  };

  for (const { path, value } of accepted) {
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
      put(next.commodities[index], m[2], m[2] === 'manufacturerIndex' ? Number(value) : value, path);
    } else if ((m = /^additionalManufacturers\[(\d+)\]\.(\w+)$/.exec(path))) {
      const index = Number(m[1]);
      while (next.additionalManufacturers.length <= index) next.additionalManufacturers.push(make.party());
      put(next.additionalManufacturers[index], m[2], value, path);
    } else if ((m = /^isf5\.(\w+)$/.exec(path))) {
      put(next.isf5, m[1], value, path);
    } else if ((m = /^(\w+)\.(\w+)$/.exec(path)) && PARTY_KEYS.has(m[1])) {
      next[m[1]] = { ...next[m[1]] };
      put(next[m[1]], m[2], value, path);
    } else if (/^\w+$/.test(path) && path in next && typeof next[path] === 'string') {
      put(next, path, value, path);
    }
    // Anything else is not a field of this form and is ignored.
  }

  // The bill type follows the bills now on the form.
  if (applied.includes('houseBol')) next.billType = 'HOUSE';
  else if (applied.includes('masterBol') && empty(next.houseBol)) next.billType = 'REGULAR';

  return { form: next as F, applied, kept };
}
