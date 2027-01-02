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
/** Parts filled in; parts that say something else than the client's file; parts of the client before that this one has nothing for; and what is too long for CBP or unclear. */
export interface FillReport { filled: string[]; kept: string[]; emptied: string[]; left: string[] }
const newReport = (): FillReport => ({ filled: [], kept: [], emptied: [], left: [] });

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

const street = ({ address1, address2 }: Client) => [address1, address2].map((l) => l?.trim()).filter(Boolean).join(', ');

type Values = Record<string, string>;
const empty = (v: Values) => Object.values(v).every((x) => !x.trim());
const same = (a: Values, b: Values) => Object.keys(a).every((k) => a[k] === b[k]);

/** Moves as one: half of an address and half of another make a third. */
function group(report: FillReport, label: string, now: Values, next: Values, earlier: Values[]): Values {
  if (same(now, next)) return now;
  if (empty(now) || earlier.some((e) => same(now, e))) {
    report[empty(next) ? 'emptied' : 'filled'].push(label);
    return next;
  }
  if (!empty(next)) report.kept.push(label);
  return now;
}

const eachNumber = <T,>(files: ClientFile[], of: (file: ClientFile, number?: NumberRow) => T) => files.flatMap((f) => [undefined, ...f.client.numbers].map((n) => of(f, n)));

/** Says which parts of an address did not make it. */
function saysLeft(report: FillReport, parts: Array<[string, string | null, string]>) {
  if (report.filled.includes('consignee')) report.left.push(...parts.filter(([, onFile, now]) => onFile?.trim() && !now).map(([label]) => label));
}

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
  const report = newReport();
  const { use, name, number } = numberAndName(report, 'importer', { name: form.importerName, number: form.importerNumber }, choice);
  const consigneeOf = ({ client }: ClientFile, n = client.numbers[0]): Values => ({
    name: nameOf(client, n), number: n?.number ?? '', address1: fits(client.address1, 35), address2: fits(client.address2, 35),
    city: fits(client.city, 35), state: stateOf(client, 4), zip: fits(client.postalCode, 10), country: client.country ?? '',
  });
  const { address1, address2, city, state, zip, country } = form.consigneeAddress;
  const c = group(report, 'consignee', { name: form.consigneeName, number: form.consigneeNumber, address1, address2, city, state, zip, country }, consigneeOf(choice.file, use), eachNumber(filesOf(choice), consigneeOf));
  const { client } = choice.file;
  saysLeft(report, [['street', client.address1, c.address1], ['address line 2', client.address2, c.address2], ['city', client.city, c.city], ['state', client.state, c.state], ['postal code', client.postalCode, c.zip]]);
  return {
    form: {
      ...form, importerName: name, importerNumber: number, consigneeName: c.name, consigneeNumber: c.number,
      consigneeAddress: { ...form.consigneeAddress, address1: c.address1, address2: c.address2, city: c.city, state: c.state, zip: c.zip, country: c.country },
    },
    report,
  };
}

/** What CBP takes for the filer of an ISF-5: an EIN. */
const einsOnly = (file: ClientFile): ClientFile => ({ ...file, client: { ...file.client, numbers: file.client.numbers.filter((n) => n.numberType === 'EI') } });

/** An ISF-5 is the carrier's: the client is its filer. */
export function fillIsf5<F extends { ISFFilerName: string; ISFFilerLastName: string; ISFFilerNumber: string; bondHolderID: string }>(isf5: F, asked: Choice): { isf5: F; report: FillReport } {
  const report = newReport();
  const choice = { ...asked, file: einsOnly(asked.file) };
  const { name, number } = numberAndName(report, 'filer', { name: isf5.ISFFilerName, number: isf5.ISFFilerNumber }, choice, 25);
  // Saved as the filer's when left empty, so one that says the same goes along.
  const follows = (value: string, filer: string) => (value === filer ? '' : value);
  return {
    isf5: { ...isf5, ISFFilerName: name, ISFFilerNumber: number, ISFFilerLastName: follows(isf5.ISFFilerLastName, isf5.ISFFilerName), bondHolderID: follows(isf5.bondHolderID, isf5.ISFFilerNumber) },
    report,
  };
}

// ─── Entry ───────────────────────────────────────────────────

/** Statement fields follow the payment type (CATAIR note y): the ones a new type does not take go. */
export const paymentTypeChange = (typeCode?: number): NonNullable<ABIDocumentDraft['payment']> => ({
  typeCode,
  ...((typeCode ?? 1) === 1 && { preliminaryStatementDate: undefined, statementBranch: undefined }),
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
  const report = newReport();
  // The answer was given for the client before.
  const unanswered = before && before.client.id !== file.client.id ? { usImporterOfRecord: undefined, usIorAttested: undefined, ctpatStatus: undefined } : {};
  const patch: ABIDocumentDraft = {};
  const ior = draft.ior ?? {};
  let use: NumberRow | undefined;

  if (ior.brokerActingAsIor) {
    // The importer and the bond are the broker's own: the client is the principal.
    const now = ior.principalOnPoa ?? '';
    const next = numberAndName(report, "client's importer number", { name: '', number: now }, choice);
    use = next.use;
    if (next.number !== now || !now) patch.ior = { ...ior, ...principalChange(ior, next.number || undefined), ...unanswered };
    report.filled = next.number !== now && next.number ? ["client's importer number"] : [];
  } else {
    const now = { name: ior.name ?? '', number: ior.number ?? '' };
    const next = numberAndName(report, 'importer', now, choice);
    use = next.use;
    if (next.number !== now.number || next.name !== now.name) patch.ior = { ...ior, ...iorNumberChange(ior, next.number), name: next.name, ...unanswered };
    if (use || before) {
      const bond = draft.bond ?? {};
      const b = { type: bond.type ?? '', taxId: bond.taxId ?? '', suretyCode: bond.suretyCode ?? '' };
      const nextBond = group(report, 'bond', b, bondOf(file, use), eachNumber(filesOf(choice), bondOf));
      if (nextBond !== b) {
        // Named, or the form would keep them.
        const { type, taxId, suretyCode } = nextBond as { type: '8' | ''; taxId: string; suretyCode: string };
        patch.bond = { ...bond, type: type || undefined, taxId: taxId || undefined, suretyCode: suretyCode || undefined };
      }
    }
  }

  const payment = draft.payment ?? {};
  const typed = payment.typeCode === undefined || payment.typeCode === null ? '' : String(payment.typeCode);
  const type = group(report, 'payment type', { type: typed }, { type: file.client.paymentType ?? '' }, before ? [{ type: before.client.paymentType ?? '' }] : []).type;
  if (type !== typed) patch.payment = { ...payment, ...paymentTypeChange(type ? Number(type) : undefined) };
  // The statement branch goes with a statement type (docs/specs/cbp-ach.md).
  if (Number(type) > 1) {
    const paid = patch.payment ?? payment;
    const nowBranch = { branch: paid.statementBranch ?? '' };
    const branch = group(report, 'statement branch', nowBranch, { branch: file.client.statementBranch ?? '' }, before ? [{ branch: before.client.statementBranch ?? '' }] : []);
    if (branch !== nowBranch) patch.payment = { ...paid, statementBranch: branch.branch || undefined };
  }

  const consigneeOf = ({ client }: ClientFile, n = client.numbers[0]): Values => ({
    name: nameOf(client, n), taxId: n?.number ?? '', address: fits(street(client), 35) || fits(client.address1, 35), city: fits(client.city, 35),
    state: stateOf(client, 10), postalCode: fits(client.postalCode, 10), country: client.country ?? '',
  });
  // An entry made from this client's ISF says the same a little differently (server: prefillFromFiling).
  const fromIsf = (f: ClientFile, n?: NumberRow): Values => ({ ...consigneeOf(f, n), address: street(f.client), state: stateOf(f.client, 4), country: f.client.country || 'US' });
  const c = draft.entryConsignee ?? {};
  const nowC: Values = { name: c.name ?? '', taxId: c.taxId ?? '', address: c.address ?? '', city: c.city ?? '', state: c.state ?? '', postalCode: c.postalCode ?? '', country: c.country ?? '' };
  const nextC = group(report, 'consignee', nowC, consigneeOf(file, use), [...eachNumber(filesOf(choice), consigneeOf), ...eachNumber(filesOf(choice), fromIsf)]);
  const { client } = file;
  saysLeft(report, [['street', client.address1, nextC.address], ['address line 2', client.address2, nextC.address === street(client) ? 'in' : ''], ['city', client.city, nextC.city], ['state', client.state, nextC.state], ['postal code', client.postalCode, nextC.postalCode]]);
  if (nextC !== nowC) patch.entryConsignee = { ...c, ...nextC };
  return { patch, report };
}
