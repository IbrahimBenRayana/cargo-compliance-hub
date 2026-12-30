/** Agency (PGA) data on an entry line, FDA first (docs/specs/fda-pga.md). The server checks all of it. */

export interface PgaIdentifier { type: string; value: string }

/** A firm as an entry line carries it. */
export interface PgaPartyData {
  name: string; address1?: string; address2?: string; aptSuite?: string; city?: string; stateProvince?: string; country: string; zip?: string;
  identifiers?: PgaIdentifier[];
}
export interface PgaContact { name?: string; phone?: string; email?: string }

export interface FdaPartyRef {
  role: string;
  party: PgaPartyData;
  contact?: PgaContact;
  identifier?: string;
  /** The saved firm it was filled from. Never sent. */
  partyId?: string;
}
export interface FdaAffirmation { code: string; value?: string; role?: string }

export interface FdaLineData {
  productCode: string;
  intendedUseCode?: string;
  tradeName?: string;
  commonName?: string;
  countryOfProduction: string;
  /** HHMM; midnight is 2400. */
  arrivalTime?: string;
  parties: FdaPartyRef[];
  affirmations?: FdaAffirmation[];
  priorNotice?: { kind: 'filed'; confirmationNumber: string } | { kind: 'inEntry'; [fact: string]: unknown };
  [other: string]: unknown;
}

/** One agency's word on a line: its data, or that it does not regulate the goods. */
export interface PgaDeclaration {
  agency: string;
  program?: string;
  processing?: string;
  disclaimer?: string;
  data?: FdaLineData;
}

/** What FDA takes for one kind of product, from the server's rule tables. */
export interface FdaChoice {
  id: string;
  program: string;
  processing: { code: string; description: string }[];
  intendedUse: { processing: string[]; required: boolean; unkAllowed: boolean; codes: { code: string; description: string }[] }[];
  roles: { code: string; description: string; need: 'required' | 'oneOf' | 'conditional' | 'optional' }[];
  affirmations: { code: string; description: string; takesValue: boolean }[];
}

/** One thing to complete or correct. `field` is inside the declaration: 'data.productCode', 'data.parties.MF' (none chosen yet). */
export interface PgaDraftIssue {
  line: number | null;
  declaration: number | null;
  field: string;
  severity: 'error' | 'warning';
  code: string;
  message: string;
}

type Nullable<T> = { [K in keyof T]: T[K] | null };

/** What is saved of a firm. */
export interface FirmInput extends Nullable<Required<Omit<PgaPartyData, 'name' | 'country' | 'identifiers'>>> {
  name: string;
  country: string;
  identifiers: PgaIdentifier[];
  contact: Nullable<Required<PgaContact>>;
}
export interface Firm extends FirmInput { id: string; version: number }

export interface FdaProductInput {
  description: string; sku: string | null; htsNumber: string | null; program: string; processing: string | null; productCode: string; intendedUseCode: string | null;
  tradeName: string | null; commonName: string | null; countryOfProduction: string | null; affirmations: FdaAffirmation[]; parties: { role: string; partyId: string }[];
}
export interface FdaProduct extends Omit<FdaProductInput, 'parties'> { id: string; version: number; parties: { role: string; partyId: string; removed: boolean; party: Firm }[] }
