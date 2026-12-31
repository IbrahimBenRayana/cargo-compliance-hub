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

/** One level of packaging, outermost first. The quantity is in hundredths. */
export interface FdaPackagingLevel { quantityHundredths: number; uom: string }
/** What a Prior Notice in the entry says of the trip, where the entry has no field for it. */
export interface TripFacts { vesselName?: string; voyageNumber?: string; carrierName?: string; railCars?: string[]; containers?: string[]; arrivalTime?: string }
export type FdaPriorNotice = { kind: 'filed'; confirmationNumber: string } | ({ kind: 'inEntry' } & TripFacts);

export interface FdaLineData {
  productCode: string;
  intendedUseCode?: string;
  tradeName?: string;
  commonName?: string;
  countryOfProduction: string;
  countryOfShipment?: string;
  /** HHMM; midnight is 2400. */
  arrivalTime?: string;
  parties: FdaPartyRef[];
  affirmations?: FdaAffirmation[];
  packaging?: FdaPackagingLevel[];
  lotNumbers?: string[];
  /** Size of a can, each side in inches then sixteenths: '0307'. */
  containerDimensions?: string[];
  priorNotice?: FdaPriorNotice;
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

export interface CodeName { code: string; description: string }

/** What FDA takes for one kind of product, from the server's rule tables. */
export interface FdaChoice {
  id: string;
  program: string;
  processing: { code: string; description: string }[];
  intendedUse: { processing: string[]; required: boolean; unkAllowed: boolean; codes: { code: string; description: string }[] }[];
  roles: { code: string; description: string; need: 'required' | 'oneOf' | 'conditional' | 'optional'; /** Only for these. */ processing?: string[] }[];
  /** role: the firm it is about. values: the only ones it takes. */
  affirmations: { code: string; description: string; takesValue: boolean; role?: string; values?: CodeName[] }[];
  /** Food only: containers it is packed in, and the amount in the smallest one. */
  units?: { containers: CodeName[]; base: CodeName[] };
  /** Prior Notice in the entry only: what it needs of the trip, by CBP mode of transport. */
  facts?: { fact: 'vesselName' | 'voyageNumber' | 'railCars' | 'containers'; label: string; modes: string[]; optional?: boolean }[];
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

/** A firm on a line, as FDA's past refusals are asked for. */
export interface FirmToCheck { name: string; country: string; fei?: string; partyId?: string }
/** What FDA refused of a firm in the refusals we hold. */
export interface FirmPastRefusals {
  /** FDA's own number for it, or only its name in its country. */
  match: 'number' | 'name';
  shipments: number;
  latest: string;
  products: string[];
  knownAs: { fei: string; name: string; city: string | null }[];
  /** All the numbers FDA has under the name; `knownAs` has the first few. */
  feis: string[];
  /** The user said it is another firm. */
  dismissed: boolean;
}
export interface PastRefusalsAnswer { since: string | null; upTo: string | null; firms: (FirmPastRefusals | null)[] }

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
