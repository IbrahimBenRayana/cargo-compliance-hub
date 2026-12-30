/** What the FDA panel does to a line's FDA data. What FDA takes comes from the server (FdaChoice); so does what is wrong. */
import type { ABIDocumentDraft, ABIItem } from '@/api/client';
import type { FdaAffirmation, FdaChoice, FdaLineData, FdaPartyRef, FdaProduct, FdaProductInput, Firm, FirmInput, PgaContact, PgaDeclaration, PgaDraftIssue, PgaPartyData, TripFacts } from '@/types/pga';

export type DraftItem = Partial<Omit<ABIItem, 'pga'>> & { pga?: PgaDeclaration[] };

/** Every line, numbered through all the invoices as CBP numbers them. */
export function linesOf(draft: ABIDocumentDraft): { line: number; invoice: number; item: DraftItem }[] {
  return (draft.manifest?.[0]?.invoices ?? []).flatMap((inv, invoice) => (inv?.items ?? []).map((item) => ({ invoice, item: (item ?? {}) as DraftItem }))).map((l, line) => ({ ...l, line }));
}

const PROGRAMS: Record<string, string> = { FOO: 'Food', COS: 'Cosmetics', DEV: 'Medical device', RAD: 'Radiation-emitting product' };
const PROCESSING: Record<string, string> = {
  NSF: 'natural state, such as fresh fruit', PRO: 'processed', FEE: 'animal food', ADD: 'additives and colors', DSU: 'dietary supplement',
  CCW: 'tableware and other food contact goods', NED: 'does not emit radiation', RED: 'emits radiation',
};
const ROLES: Record<string, string> = {
  MF: 'Manufacturer', DEQ: 'Shipper', FD1: 'FDA importer', DP: 'Delivered to', FSV: 'FSVP importer', DII: 'Initial importer of the device', PK: 'Contact at the filer or broker',
  DFI: 'Grower', FDC: 'Consolidator', PNS: 'Prior Notice submitter', PNT: 'Prior Notice transmitter',
  DFP: 'Owner of the goods', UC: 'Delivered to', LG: 'Where the goods are held',
};
export const roleName = (role: FdaChoice['roles'][number]) => ROLES[role.code] ?? role.description;

/** Program and processing in one choice, 'FOO/PRO' or 'COS'. */
export const kindOf = (d: Pick<PgaDeclaration, 'program' | 'processing'>) => [d.program, d.processing].filter(Boolean).join('/');
export function kinds(choices: FdaChoice[]): { value: string; label: string }[] {
  const seen = new Map<string, string>();
  for (const c of choices) {
    const program = PROGRAMS[c.program] ?? c.program;
    if (c.processing.length <= 1) seen.set(kindOf({ program: c.program, processing: c.processing[0]?.code }), program);
    else for (const p of c.processing) seen.set(kindOf({ program: c.program, processing: p.code }), `${program}: ${PROCESSING[p.code] ?? p.description}`);
  }
  return [...seen].map(([value, label]) => ({ value, label }));
}

/** The rules a declaration is under. Food has two chapters: with Prior Notice in the entry, and without. */
export const choiceFor = (choices: FdaChoice[], d: PgaDeclaration) =>
  choices.find((c) => c.program === d.program && (c.program !== 'FOO' || (c.id === 'FOO_PN') === (d.data?.priorNotice?.kind === 'inEntry')));
/** The roles of firms FDA takes on this declaration. */
export const rolesFor = (choice: FdaChoice, d: Pick<PgaDeclaration, 'processing'>) => choice.roles.filter((r) => !r.processing || r.processing.includes(d.processing ?? ''));
export const intendedUseFor = (choice: FdaChoice | undefined, d: PgaDeclaration) =>
  choice?.intendedUse.find((r) => r.processing.length === 0 || r.processing.includes(d.processing ?? ''));
export const takesPriorNotice = (d: Pick<PgaDeclaration, 'program' | 'processing'>) => d.program === 'FOO' && d.processing !== 'CCW';

/** FDA takes a contact for some roles only, and refuses it for others (server fda/check.ts). */
function contactFor(role: string, d: Pick<PgaDeclaration, 'program' | 'processing'>, contact: PgaContact | undefined): PgaContact | undefined {
  if (!contact || !Object.values(contact).some(Boolean)) return undefined;
  if (!(d.program === 'FOO' ? ['FD1', 'PK', 'FSV', 'PNS', 'PNT'] : ['FD1', 'PK']).includes(role)) return undefined;
  // Not asked for on this one: half a contact would be refused.
  if ((role === 'PK' || (role === 'FD1' && takesPriorNotice(d))) && !(contact.name && contact.phone && contact.email)) return undefined;
  return contact;
}

const filled = <T extends object>(from: T) => Object.fromEntries(Object.entries(from).filter(([, v]) => v !== null && v !== undefined && v !== ''));

/** A saved firm in one role on a line. */
export function refOf(role: string, firm: Firm, d: Pick<PgaDeclaration, 'program' | 'processing'>): FdaPartyRef {
  const { id, version: _version, contact, identifiers, ...address } = firm;
  delete (address as { updatedAt?: unknown }).updatedAt;
  const party = { ...filled(address), ...(identifiers.length > 0 && { identifiers }) } as PgaPartyData;
  const person = contactFor(role, d, filled(contact));
  return { role, partyId: id, party, ...(person && { contact: person }) };
}

export function newDeclaration(draft: ABIDocumentDraft, item: DraftItem): PgaDeclaration {
  // It is the shipment's, so another line has it already.
  const arrivalTime = linesOf(draft).flatMap((l) => l.item.pga ?? []).map((d) => d.data?.arrivalTime).find(Boolean);
  return { agency: 'FDA', data: { productCode: '', countryOfProduction: item.origin?.country ?? '', parties: [], ...(arrivalTime && { arrivalTime }) } };
}

/** What is the shipment's, for a Prior Notice that goes with the entry. */
export interface Trip { facts: TripFacts; countryOfShipment?: string }

/** FDA's two names for who the goods go to: with Prior Notice in the entry, and without. */
export const SAME_ROLE: Record<string, string> = { DP: 'UC', UC: 'DP' };

/** What FDA does not take under the declaration's rules goes, the rest stays. */
export function fitted(d: PgaDeclaration, choices: FdaChoice[]): PgaDeclaration {
  const data = { ...d.data! };
  if (data.priorNotice?.kind !== 'inEntry') delete data.countryOfShipment;
  const next = { ...d, data };
  const choice = choiceFor(choices, next);
  if (!choice) return next;
  const use = intendedUseFor(choice, next);
  if (data.intendedUseCode && !use?.codes.some((c) => c.code === data.intendedUseCode) && !(data.intendedUseCode === 'UNK' && use?.unkAllowed)) delete data.intendedUseCode;
  if (!choice.units) { delete data.packaging; delete data.lotNumbers; delete data.containerDimensions; }
  const takes = (role: string) => rolesFor(choice, next).some((r) => r.code === role);
  data.parties = data.parties.flatMap(({ contact, ...p }) => {
    const other = SAME_ROLE[p.role];
    const role = takes(p.role) ? p.role : other && takes(other) && !d.data!.parties.some((x) => x.role === other) ? other : undefined;
    if (!role) return [];
    const person = contactFor(role, next, contact);
    return [{ ...p, role, ...(person && { contact: person }) }];
  });
  data.affirmations = (data.affirmations ?? []).filter((a) => choice.affirmations.some((x) => x.code === a.code) && (!a.role || data.parties.some((p) => p.role === a.role)));
  // Rules that ask for the maker's registration: we may have had it all along.
  for (const p of data.parties) {
    const number = data.affirmations.some((a) => a.role === p.role) ? undefined : registrationOf(p.role, p.party.identifiers, choice);
    if (number) data.affirmations.push(number);
  }
  return next;
}

/** Who makes the food: FDA asks for the registration of these. */
export const MAKERS = new Set(['MF', 'DFI', 'FDC']);
const numberIn = (ids: PgaPartyData['identifiers']) => ids?.find((i) => i.type === 'FFR')?.value;
function registrationOf(role: string, ids: PgaPartyData['identifiers'], choice: FdaChoice | undefined): FdaAffirmation | undefined {
  const code = MAKERS.has(role) ? choice?.affirmations.find((a) => a.role === role && !a.values)?.code : undefined;
  const value = numberIn(ids);
  return code && value ? { code, value, role } : undefined;
}

/** Another kind of product. A Prior Notice for food goes with the entry, unless the filer says otherwise. */
export function withKind(d: PgaDeclaration, kind: string, choices: FdaChoice[], trip: Trip = { facts: {} }): PgaDeclaration {
  const [program, processing] = kind.split('/');
  const { processing: _was, ...rest } = d;
  const next: PgaDeclaration = { ...rest, program, ...(processing && { processing }) };
  const data = { ...d.data! };
  if (!takesPriorNotice(next)) delete data.priorNotice;
  else if (!data.priorNotice && !takesPriorNotice(d)) Object.assign(data, { priorNotice: { kind: 'inEntry', ...trip.facts } }, filled({ countryOfShipment: trip.countryOfShipment }));
  return fitted({ ...next, data }, choices);
}

/** Affirmations that say the FSVP rule does not apply. */
export const FSVP_EXEMPTIONS: Record<string, string> = { FSX: 'No, these goods are exempt', RNE: 'No, they are for research or evaluation' };

/** A saved firm takes a role on the line. The registration of whoever made the food comes with it, and a former firm's numbers go. */
export function seat(d: PgaDeclaration, role: string, firm: Firm, choice: FdaChoice | undefined): PgaDeclaration {
  const data = d.data!;
  const ref = refOf(role, firm, d);
  const was = data.parties.find((p) => p.role === role);
  let affirmations = data.affirmations ?? [];
  if (was?.partyId !== firm.id) affirmations = affirmations.filter((a) => a.role !== role);
  const number = registrationOf(role, firm.identifiers, choice);
  // The same firm, corrected: what was typed on the line stays, unless its registration is what was corrected.
  const known = affirmations.some((a) => a.role === role) && number?.value === numberIn(was?.party.identifiers);
  if (number && !known) affirmations = [...affirmations.filter((a) => a.role !== role), number];
  return { ...d, data: { ...data, parties: was ? data.parties.map((p) => (p === was ? ref : p)) : [...data.parties, ref], ...(affirmations !== data.affirmations && (affirmations.length > 0 || data.affirmations) && { affirmations }) } };
}

export function unseat(d: PgaDeclaration, role: string): PgaDeclaration {
  const data = d.data!;
  return { ...d, data: { ...data, parties: data.parties.filter((p) => p.role !== role), ...(data.affirmations && { affirmations: data.affirmations.filter((a) => a.role !== role) }) } };
}

/** Filled from a saved product, but for what belongs to the shipment. A firm removed since is left to choose again. */
export function fromProduct(p: FdaProduct, was: PgaDeclaration, trip: Trip = { facts: {} }): PgaDeclaration {
  const kind = { program: p.program, ...(p.processing && { processing: p.processing }) };
  const { arrivalTime } = was.data!;
  // Its firms tell how its Prior Notice was filed.
  const wasInEntry = p.parties.some((x) => ['UC', 'PNS', 'PNT', 'DFP'].includes(x.role));
  const priorNotice = was.data!.priorNotice ?? (wasInEntry ? { kind: 'inEntry' as const, ...trip.facts } : undefined);
  return {
    agency: 'FDA', ...kind,
    data: {
      productCode: p.productCode, countryOfProduction: p.countryOfProduction ?? was.data!.countryOfProduction,
      ...filled({ intendedUseCode: p.intendedUseCode, tradeName: p.tradeName, commonName: p.commonName, arrivalTime }),
      parties: p.parties.filter((x) => !x.removed).map((x) => refOf(x.role, x.party, kind)),
      affirmations: p.affirmations,
      ...(priorNotice && takesPriorNotice(kind) && { priorNotice, ...(priorNotice.kind === 'inEntry' && trip.countryOfShipment && { countryOfShipment: trip.countryOfShipment }) }),
    } as FdaLineData,
  };
}

export function toProduct(d: PgaDeclaration, item: DraftItem): FdaProductInput {
  const data = d.data!;
  return {
    description: item.description || data.commonName || '', sku: item.sku || null, htsNumber: item.htsNumber || null, program: d.program ?? '', processing: d.processing ?? null,
    productCode: data.productCode, intendedUseCode: data.intendedUseCode === 'UNK' ? null : data.intendedUseCode || null,
    tradeName: data.tradeName || null, commonName: data.commonName || null, countryOfProduction: data.countryOfProduction || null,
    affirmations: (data.affirmations ?? []).filter((a) => !a.role || data.parties.some((p) => p.role === a.role && p.partyId)), parties: data.parties.flatMap((p) => (p.partyId ? [{ role: p.role, partyId: p.partyId }] : [])),
  };
}

/** The API saves FDA data half made, and the form reads these two. */
export function whole(d: PgaDeclaration): PgaDeclaration {
  if (!d.data) return d;
  const parties = Array.isArray(d.data.parties) ? d.data.parties : [];
  return { ...d, data: { ...d.data, productCode: d.data.productCode ?? '', countryOfProduction: d.data.countryOfProduction ?? '', parties: parties.every((p) => p?.party) ? parties : parties.map((p) => ({ ...p, party: p?.party ?? { name: '', country: '' } })) } };
}

/** Changes whenever a line, or something FDA hears about it, comes or goes: after that a place in the entry is another place. */
export const placesOf = (draft: ABIDocumentDraft) => (draft.manifest?.[0]?.invoices ?? []).map((inv) => (inv?.items ?? []).map((it) => it?.pga?.length ?? 0).join()).join('|');

/** A corrected firm, wherever the line names it. */
export function withFirm(item: DraftItem, firm: Firm, choices: FdaChoice[] = []): DraftItem {
  const roles = (d: PgaDeclaration) => (d.agency === 'FDA' ? whole(d).data?.parties ?? [] : []).filter((p) => p.partyId === firm.id).map((p) => p.role);
  if (!item.pga?.some((d) => roles(d).length > 0)) return item;
  return { ...item, pga: item.pga.map((d) => roles(d).reduce((now, role) => seat(now, role, firm, choiceFor(choices, now)), d)) };
}

/** Whether a saved product already says all of this. */
export function isSaved(product: FdaProductInput, saved: (FdaProductInput | FdaProduct)[]): boolean {
  const said = (p: FdaProductInput | FdaProduct) => JSON.stringify([
    p.sku, p.htsNumber, p.program, p.processing, p.productCode, p.intendedUseCode, p.tradeName, p.commonName, p.countryOfProduction,
    p.affirmations.map((a) => [a.code, a.value ?? null, a.role ?? null]), p.parties.map((x) => `${x.role} ${x.partyId}`).sort(),
  ]);
  return saved.some((p) => said(p) === said(product));
}

/** One line's FDA answer on another line. Goods from elsewhere keep their own country; how they are packed, their lots, and a Prior Notice filed before are of the goods they were given for. */
export function copyTo(from: DraftItem, to: DraftItem): PgaDeclaration[] {
  const fda = (from.pga ?? []).filter((d) => d.agency === 'FDA').map((d) => {
    const copy = structuredClone(d);
    if (copy.data?.priorNotice?.kind === 'filed') delete copy.data.priorNotice;
    delete copy.data?.packaging;
    delete copy.data?.lotNumbers;
    if (copy.data && to.origin?.country && copy.data.countryOfProduction === from.origin?.country) copy.data.countryOfProduction = to.origin.country;
    return copy;
  });
  return [...(to.pga ?? []).filter((d) => d.agency !== 'FDA'), ...fda];
}

/** A firm named on the entry itself, to save from. */
export interface EntryFirm { as: string; firm: Partial<FirmInput> & { name: string } }
export function firmsOnEntry(draft: ABIDocumentDraft, item: DraftItem): EntryFirm[] {
  const AS = { manufacturer: 'manufacturer on this line', seller: 'seller on this line', buyer: 'buyer on this line', shipTo: 'ship to on this line' };
  const c = draft.entryConsignee;
  const found: EntryFirm[] = [
    ...(draft.ior?.name ? [{ as: 'importer of record', firm: { name: draft.ior.name } }] : []),
    ...(c?.name ? [{ as: 'consignee', firm: { name: c.name, address1: c.address, city: c.city, stateProvince: c.state, zip: c.postalCode, country: c.country } }] : []),
    ...(item.parties ?? []).filter((p) => p?.name).map((p) => ({ as: AS[p.type] ?? 'on this line', firm: { name: p.name!, address1: p.address, city: p.city, stateProvince: p.state, zip: p.postalCode, country: p.country } })),
  ];
  // The same firm, named twice: the importer has no address here, so the fuller one is kept.
  const same = (a: EntryFirm, b: EntryFirm) => a.firm.name.trim().toUpperCase() === b.firm.name.trim().toUpperCase();
  const size = (f: EntryFirm) => Object.values(f.firm).filter(Boolean).length;
  return found.filter((f, i) => !found.some((g, j) => i !== j && same(f, g) && (size(g) > size(f) || (size(g) === size(f) && j < i))));
}

export const clockOf = (hhmm: string | undefined) => (hhmm && /^\d{4}$/.test(hhmm) ? `${hhmm === '2400' ? '00' : hhmm.slice(0, 2)}:${hhmm.slice(2)}` : '');
/** FDA reads midnight as 2400. */
export const hhmmOf = (clock: string) => (clock ? clock.replace(':', '').slice(0, 4).replace(/^0000$/, '2400') : undefined);

/** Whether what a check said of a declaration still holds: not when the thing it was about changed since, which the next check looks at. */
export function stillStands(field: string, then: PgaDeclaration | undefined, now: PgaDeclaration | undefined): boolean {
  if (!then || !now || kindOf(then) !== kindOf(now) || then.data?.priorNotice?.kind !== now.data?.priorNotice?.kind) return false;
  const [, key, at, code] = /^data\.(\w+)(?:\[(\d+)\]|\.(\w+))?/.exec(field) ?? [];
  if (!key) return true;
  const [a, b] = [then.data?.[key], now.data?.[key]];
  // Missing from the list: until it is in it.
  if (key === 'priorNotice' && code) return JSON.stringify((a as TripFacts)?.[code as keyof TripFacts]) === JSON.stringify((b as TripFacts)?.[code as keyof TripFacts]);
  if (Array.isArray(b) && code) return !b.some((x) => x.role === code || x.code === code);
  return at !== undefined && Array.isArray(a) && Array.isArray(b) ? JSON.stringify(a[Number(at)]) === JSON.stringify(b[Number(at)]) : JSON.stringify(a) === JSON.stringify(b);
}

export const errorsIn = (issues: PgaDraftIssue[]) => issues.filter((i) => i.severity === 'error');
/** Two things wrong with one box are one thing to finish. */
export const leftToDo = (issues: PgaDraftIssue[]) => new Set(errorsIn(issues).map((i) => i.field.replace(/((?:parties|packaging)\[\d+\]).*/, '$1'))).size;
