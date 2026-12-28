export type ImporterNumberType = 'EI' | 'ANI' | '34';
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
  payerUnitNumber: string | null;
  form5106OnFile: boolean | null;
  form5106Date: string | null;
  /** Main number first. A viewer gets all but the last four digits hidden. */
  numbers: Array<{ id: string; number: string; numberType: ImporterNumberType; nameOnFile: string | null; isMain: boolean }>;
  contacts: Array<ClientContact & { id: string }>;
}

/** What the form sends; the server cleans and checks it. */
export type ClientInput = Omit<Client, 'id' | 'version' | 'archivedAt' | 'numbers' | 'contacts'> & {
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
