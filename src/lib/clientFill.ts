/**
 * What choosing a client writes into a filing. Only boxes that are empty, or
 * that still say what the client chosen before put there, are written: what a
 * person typed stays. The filing keeps its own copy, and nothing here answers
 * the U.S. importer question.
 */
import { canonicalIorNumber, iorNumberChange, principalChange } from '@/components/abi-wizard/validators';
import { US_STATES } from '@/data/geo';
import type { ABIDocumentDraft } from '@/api/client';
import type { Bond, Client } from '@/types/client';

/** A client with what a filing needs from its file. */
export interface ClientFile { client: Client; bonds: Bond[] }
type NumberRow = Client['numbers'][number];
/** Which parts were filled in, and which say something else than the client's file. */
export interface FillReport { filled: string[]; kept: string[] }

/** A suffix of 00 is no suffix (server: importerNumberOf). */
const plain = (raw: string) => canonicalIorNumber(raw)?.replace(/^(\d{2}-\d{7})00$/, '$1') ?? null;
export const numberOn = (client: Client, typed: string): NumberRow | undefined => {
  const number = plain(typed);
  return number ? client.numbers.find((n) => n.number === number) : undefined;
};

const fits = (value: string | null, max: number) => { const v = value?.trim() ?? ''; return v.length <= max ? v : ''; };
/** CBP takes no periods and 35 characters. Shown before it is sent, so a long name is cut rather than left out. */
const nameOf = (client: Client, number?: NumberRow, max = 35) => (number?.nameOnFile || client.name).replace(/\./g, '').replace(/\s+/g, ' ').trim().slice(0, max).trim();
/** The two letters, also when the state was written out. */
function stateOf({ state, country }: Client, max: number) {
  const typed = state?.trim() ?? '';
  const us = US_STATES.find((s) => s.value === typed.toUpperCase() || s.label.toLowerCase() === `${s.value} — ${typed}`.toLowerCase());
  if (us && (country === 'US' || !country)) return us.value;
  return country === 'US' ? '' : fits(typed, max);
}

type Values = Record<string, string>;
const empty = (v: Values) => Object.values(v).every((x) => !x.trim());
const same = (a: Values, b: Values) => Object.keys(a).every((k) => a[k] === b[k]);

/** Moves as one: half of an address and half of another make a third. */
function group(report: FillReport, label: string, now: Values, next: Values, earlier: Values[]): Values {
  if (same(now, next)) return now;
  if (empty(now) || earlier.some((e) => same(now, e))) {
    if (!empty(next)) report.filled.push(label);
    return next;
  }
  if (!empty(next)) report.kept.push(label);
  return now;
}

const eachNumber = <T,>(files: ClientFile[], of: (file: ClientFile, number?: NumberRow) => T) => files.flatMap((f) => [undefined, ...f.client.numbers].map((n) => of(f, n)));

interface Choice { file: ClientFile; before: ClientFile | null; /** The importer number asked for, when a person picked one. */ numberId?: string }
const filesOf = ({ file, before }: Choice) => (before ? [file, before] : [file]);

/** The number, and the name that goes with it. `use` is the client's number the filing is then under, if any. */
function numberAndName(report: FillReport, label: string, now: { name: string; number: string }, choice: Choice, max = 35) {
  const { file: { client }, before, numberId } = choice;
  const typed = now.number.trim();
  const picked = client.numbers.find((n) => n.id === numberId);
  const onFile = numberOn(client, typed);
  const free = !typed || (!!before && !!numberOn(before.client, typed));
  // The main number comes first.
  const use = picked ?? onFile ?? (free ? client.numbers[0] : undefined);
  if (!use && !free) {
    report.kept.push(label);
    return { ...now, use };
  }
  const names = eachNumber(filesOf(choice), (f, n) => nameOf(f.client, n, max));
  const next = {
    number: use && use === onFile ? now.number : use?.number ?? '',
    name: !now.name.trim() || names.includes(now.name) ? nameOf(client, use, max) : now.name,
  };
  if (!same(now, next)) report.filled.push(label);
  if (next.name !== nameOf(client, use, max)) report.kept.push(`${label} name`);
  return { ...next, use };
}

// ─── ISF ─────────────────────────────────────────────────────

export interface IsfParties {
  importerName: string; importerNumber: string; consigneeName: string; consigneeNumber: string;
  consigneeAddress: Record<'address1' | 'address2' | 'city' | 'state' | 'zip' | 'country', string>;
}

export function fillIsf<F extends IsfParties>(form: F, choice: Choice): { form: F; report: FillReport } {
  const report: FillReport = { filled: [], kept: [] };
  const { use, name, number } = numberAndName(report, 'importer', { name: form.importerName, number: form.importerNumber }, choice);
  const consigneeOf = ({ client }: ClientFile, n = client.numbers[0]): Values => ({
    name: nameOf(client, n), number: n?.number ?? '', address1: fits(client.address1, 35), address2: fits(client.address2, 35),
    city: fits(client.city, 35), state: stateOf(client, 4), zip: fits(client.postalCode, 10), country: client.country ?? '',
  });
  const { address1, address2, city, state, zip, country } = form.consigneeAddress;
  const c = group(report, 'consignee', { name: form.consigneeName, number: form.consigneeNumber, address1, address2, city, state, zip, country }, consigneeOf(choice.file, use), eachNumber(filesOf(choice), consigneeOf));
  return {
    form: {
      ...form, importerName: name, importerNumber: number, consigneeName: c.name, consigneeNumber: c.number,
      consigneeAddress: { ...form.consigneeAddress, address1: c.address1, address2: c.address2, city: c.city, state: c.state, zip: c.zip, country: c.country },
    },
    report,
  };
}

/** An ISF-5 is the carrier's: the client is its filer. */
export function fillIsf5<F extends { ISFFilerName: string; ISFFilerNumber: string }>(isf5: F, choice: Choice): { isf5: F; report: FillReport } {
  const report: FillReport = { filled: [], kept: [] };
  const { name, number } = numberAndName(report, 'filer', { name: isf5.ISFFilerName, number: isf5.ISFFilerNumber }, choice, 25);
  return { isf5: { ...isf5, ISFFilerName: name, ISFFilerNumber: number }, report };
}

// ─── Entry ───────────────────────────────────────────────────

/** Statement fields follow the payment type (CATAIR note y): the ones a new type does not take go. */
export const paymentTypeChange = (typeCode?: number): NonNullable<ABIDocumentDraft['payment']> => ({
  typeCode,
  ...((typeCode ?? 1) === 1 && { preliminaryStatementDate: undefined }),
  ...((typeCode ?? 1) < 6 && { periodicStatementMonth: undefined }),
});

/** The continuous import bond of this number, when there is one answer. */
function bondOf({ bonds }: ClientFile, number?: NumberRow): Values {
  const active = bonds.filter((b) => number && b.numberId === number.id && b.type === 'CONTINUOUS' && b.activity === '1' && (b.status === 'active' || b.status === 'ending'));
  const sureties = new Set(active.map((b) => b.suretyCode));
  return sureties.size === 1 ? { type: '8', taxId: number!.number, suretyCode: active[0].suretyCode } : { type: '', taxId: '', suretyCode: '' };
}

export function fillEntry(draft: ABIDocumentDraft, choice: Choice): { patch: ABIDocumentDraft; report: FillReport } {
  const { file, before } = choice;
  const report: FillReport = { filled: [], kept: [] };
  const patch: ABIDocumentDraft = {};
  const ior = draft.ior ?? {};
  let use: NumberRow | undefined;

  if (ior.brokerActingAsIor) {
    // The importer and the bond are the broker's own: the client is the principal.
    const now = ior.principalOnPoa ?? '';
    const next = numberAndName(report, "client's importer number", { name: '', number: now }, choice);
    use = next.use;
    if (next.number !== now) patch.ior = { ...ior, ...principalChange(ior, next.number || undefined) };
    report.filled = next.number !== now && next.number ? ["client's importer number"] : [];
  } else {
    const now = { name: ior.name ?? '', number: ior.number ?? '' };
    const next = numberAndName(report, 'importer', now, choice);
    use = next.use;
    if (next.number !== now.number || next.name !== now.name) patch.ior = { ...ior, ...iorNumberChange(ior, next.number), name: next.name };
    if (use) {
      const bond = draft.bond ?? {};
      const b = { type: bond.type ?? '', taxId: bond.taxId ?? '', suretyCode: bond.suretyCode ?? '' };
      const nextBond = group(report, 'bond', b, bondOf(file, use), eachNumber(filesOf(choice), bondOf));
      if (nextBond !== b) patch.bond = nextBond.type ? { ...bond, ...nextBond } as ABIDocumentDraft['bond'] : {};
    }
  }

  const payment = draft.payment ?? {};
  const typed = payment.typeCode === undefined || payment.typeCode === null ? '' : String(payment.typeCode);
  const type = group(report, 'payment type', { type: typed }, { type: file.client.paymentType ?? '' }, before ? [{ type: before.client.paymentType ?? '' }] : []).type;
  if (type !== typed) patch.payment = { ...payment, ...paymentTypeChange(type ? Number(type) : undefined) };

  const consigneeOf = ({ client }: ClientFile, n = client.numbers[0]): Values => ({
    name: nameOf(client, n), taxId: n?.number ?? '', address: fits(client.address1, 35), city: fits(client.city, 35),
    state: stateOf(client, 20), postalCode: fits(client.postalCode, 10), country: client.country ?? '',
  });
  const c = draft.entryConsignee ?? {};
  const nowC: Values = { name: c.name ?? '', taxId: c.taxId ?? '', address: c.address ?? '', city: c.city ?? '', state: c.state ?? '', postalCode: c.postalCode ?? '', country: c.country ?? '' };
  const nextC = group(report, 'consignee', nowC, consigneeOf(file, use), eachNumber(filesOf(choice), consigneeOf));
  if (nextC !== nowC) patch.entryConsignee = { ...c, ...nextC };
  return { patch, report };
}
