export type ImporterNumberType = 'EI' | 'ANI' | '34';
export type AchMethod = 'DEBIT' | 'CREDIT' | 'NONE';
export type LegalForm = 'CORPORATION' | 'LLC' | 'PARTNERSHIP' | 'SOLE_PROPRIETOR' | 'INDIVIDUAL' | 'OTHER';

export interface ClientContact { name: string; role: string | null; email: string | null; phone: string | null }

export interface Client {
  id: string;
  version: number;
  name: string;
  legalForm: LegalForm | null;
  archivedAt: string | null;
  notes: string | null;
  address1: string | null;
  address2: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  country: string | null;
  nonResident: boolean;
  residentAgent: string | null;
  paymentType: string | null;
  /** Shown as ••••12: the server never sends the whole number. Sent back as it came, it is kept. */
  payerUnitNumber: string | null;
  form5106OnFile: boolean | null;
  form5106Date: string | null;
  /** How the payer pays CBP statements (docs/specs/cbp-ach.md). Null: not stated. */
  achMethod: AchMethod | null;
  pmsEnrolled: boolean | null;
  statementBranch: string | null;
  achRefundSetUp: boolean | null;
  brokerPaysStatements: boolean;
  /** Main number first. A viewer gets all but the last four digits hidden. */
  numbers: Array<{ id: string; number: string; numberType: ImporterNumberType; nameOnFile: string | null; isMain: boolean }>;
  contacts: Array<ClientContact & { id: string }>;
}

/** What the form sends; the server cleans and checks it. */
export type ClientInput = Omit<Client, 'id' | 'version' | 'archivedAt' | 'numbers' | 'contacts' | 'achMethod' | 'pmsEnrolled' | 'statementBranch' | 'achRefundSetUp' | 'brokerPaysStatements'>
  // Left out by a form that does not show them: kept as they are.
  & Partial<Pick<Client, 'achMethod' | 'pmsEnrolled' | 'statementBranch' | 'achRefundSetUp' | 'brokerPaysStatements'>> & {
  numbers: Array<{ id?: string; number: string; nameOnFile: string | null; isMain: boolean }>;
  contacts: ClientContact[];
};

export interface ClientRow {
  id: string;
  name: string;
  legalForm: LegalForm | null;
  archivedAt: string | null;
  city: string | null;
  state: string | null;
  country: string | null;
  /** The main number; a Social Security number shows its last four digits only. */
  number: string | null;
  numberCount: number;
  contact: { name: string; email: string | null; phone: string | null } | null;
}

export interface ClientSearch { search: string; status: 'active' | 'archived'; page: number }
export interface ClientPage {
  data: ClientRow[];
  counts: { active: number; archived: number };
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
}

export interface RecordFile { id: string; fileName: string; size: number; revocation?: boolean }

export interface PowerOfAttorney {
  id: string;
  version: number;
  kind: 'GENERAL' | 'LIMITED';
  /** What a limited one covers. */
  scope: string | null;
  signerName: string;
  signerTitle: string | null;
  signedOn: string;
  /** The last day the document states, if it states one. */
  expiresOn: string | null;
  revokedOn: string | null;
  revokedNote: string | null;
  /** unsure: over two years old, and the client's legal form is not known. */
  status: 'valid' | 'ending' | 'unsure' | 'expired' | 'revoked';
  /** Its last valid day, if it has one, and whether that is the two-year limit for partnerships. */
  lastDay: string | null;
  twoYearLimit: boolean;
  /** Of a revoked one: five years on. */
  keepUntil: string | null;
  files: RecordFile[];
}
export type PowerInput = Pick<PowerOfAttorney, 'kind' | 'scope' | 'signerName' | 'signerTitle' | 'signedOn' | 'expiresOn'>;

export type ImporterRecord = 'IDENTITY' | 'FORMATION' | 'OWNERSHIP' | 'FINANCIAL' | 'BANK' | 'PROPERTY' | 'ADDRESS' | 'PURCHASES' | 'OTHER';
/** Whether the client is a U.S. importer of record, as the broker found it on one day. */
export interface ImporterCheck {
  id: string;
  version: number;
  checkedOn: string;
  checkedBy: string;
  result: 'QUALIFIES' | 'NOT_PROVEN';
  basis: 'INDIVIDUAL' | 'OWNERSHIP' | 'PROPERTY' | null;
  /** What they looked at. */
  records: ImporterRecord[];
  otherRecords: string | null;
  note: string | null;
  nextCheckOn: string | null;
  /** The last day somebody changed what it says. */
  correctedOn: string | null;
  /** Five years from the check. */
  keepUntil: string;
  /** due: it qualified, and the day to look again has come. */
  status: 'qualifies' | 'due' | 'not_proven';
  files: RecordFile[];
}
export type ImporterCheckInput = Omit<ImporterCheck, 'id' | 'version' | 'correctedOn' | 'keepUntil' | 'status' | 'files'>;

export interface Bond {
  id: string;
  version: number;
  /** One of the client's importer numbers. Null: that number was taken off the client. */
  numberId: string | null;
  type: 'CONTINUOUS' | 'SINGLE';
  /** CBP's activity code. */
  activity: '1' | '1A' | '2' | '3' | '3A' | '4' | '16';
  suretyCode: string;
  bondNumber: string | null;
  /** Whole dollars. */
  amount: number;
  effectiveOn: string;
  /** The last day a continuous one can be used. */
  terminatedOn: string | null;
  usedFor: string | null;
  status: 'active' | 'ending' | 'upcoming' | 'single' | 'ended';
  files: RecordFile[];
}
/** The amount goes as it was typed: the server reads "50,000". */
export type BondInput = Omit<Bond, 'id' | 'version' | 'status' | 'files' | 'amount'> & { amount: string };

export interface SuggestedMid {
  mid: string;
  /** What an entry sent from here has today, where that is not the same. */
  other: string | null;
}
export interface Supplier {
  id: string;
  version: number;
  name: string;
  address: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  country: string;
  /** The manufacturer ID as the broker typed it. */
  mid: string | null;
  /** Worked out from the name and address. Null when they are not enough. */
  suggested: SuggestedMid | null;
  files: RecordFile[];
}
export type SupplierInput = Record<'name' | 'address' | 'city' | 'state' | 'postalCode' | 'country' | 'mid', string>;

/** A manufacturer on this client's past filings, with the details of the newest one. */
export interface SeenSupplier extends Pick<Supplier, 'name' | 'address' | 'city' | 'state' | 'postalCode'> {
  country: string | null;
  /** The saved suppliers of that name. */
  supplierIds: string[];
  isfs: number;
  entries: number;
  lastSeen: string;
}
/** `unsaved`: how many there are in all, also when not every one is listed. */
export interface SeenSuppliers { seen: SeenSupplier[]; unsaved: number }

/** An importer on past filings that has no client yet. */
export interface PastImporter {
  /** One of its filings: what a pick names it by. */
  ref: string;
  /** Null when it cannot be read; a Social Security number shows its last four digits only. */
  number: string | null;
  /** Newest first. */
  names: string[];
  isfs: number;
  entries: number;
  lastUsed: string;
  /** Why a person has to look at it first. */
  reason?: 'NAMES' | 'NO_NAME' | 'RELATED' | 'UNPROVEN' | 'NO_DASHES' | 'NOT_A_NUMBER';
  /** Its number shows the last four digits only. */
  related?: { id?: string; name: string; number: string };
}
export interface PastImporters { ready: PastImporter[]; unclear: PastImporter[]; totals: { ready: number; unclear: number }; leftOut: number }
/** `number` and `reason` as they were shown: what changed since is not added. */
export interface PastPick { ref: string; number: string; name: string; reason?: PastImporter['reason'] }

/** What a broker lets nobody send despite (server: services/clients/readiness.ts). */
export type SendStop = 'CLIENT' | 'POWER' | 'BOND';

export type FilingKind = 'isf' | 'entry' | 'inbond';
/** One of a client's filings. */
export interface ClientFiling {
  kind: FilingKind;
  id: string;
  /** ISF-10, 01, 61: what kind of its kind. */
  type: string;
  ref: string | null;
  bill: string | null;
  status: string;
  sent: string | null;
  created: string;
  /** It is under this client's importer number, but another client was chosen for it. */
  chosen?: { id: string; name: string };
}
export interface ClientDocument {
  id: string;
  fileName: string;
  size: number;
  documentType: string;
  added: string;
  /** What it is on: a filing, or a record on the client. */
  entity: 'filing' | 'abi_document' | 'inbond_filing' | 'power_of_attorney' | 'importer_check' | 'bond' | 'supplier';
  recordId: string;
  /** The ISF's bill, the number of the entry or in-bond, or the supplier's name. */
  about: string | null;
}
export interface ClientChange {
  id: string;
  at: string;
  /** Null when that account is gone. */
  by: string | null;
  /** client.updated, bond.added. */
  action: string;
  details: Record<string, unknown> & { changed?: string[]; was?: Record<string, unknown> };
}
export interface PageOf<T> { data: T[]; pagination: { page: number; pageSize: number; total: number; totalPages: number } }
export type ClientFilings = PageOf<ClientFiling> & { counts: Record<FilingKind, number> };
