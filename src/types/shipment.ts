export type ShipmentStatus = 'draft' | 'submitted' | 'accepted' | 'rejected' | 'on_hold' | 'pending_cbp' | 'cancelled' | 'amended';

export interface ShipmentParties {
  manufacturer: string;
  seller: string;
  buyer: string;
  shipToParty: string;
}

export interface ShipmentInfo {
  billOfLading: string;
  vesselName: string;
  voyageNumber: string;
}

export interface ProductInfo {
  htsCode: string;
  countryOfOrigin: string;
  description: string;
}

export interface LogisticsInfo {
  containerStuffingLocation: string;
  consolidator: string;
}

export interface Shipment {
  id: string;
  status: ShipmentStatus;
  parties: ShipmentParties;
  shipmentInfo: ShipmentInfo;
  productInfo: ProductInfo;
  logistics: LogisticsInfo;
  importerName: string;
  departureDate: string;
  filingDeadline: string;
  createdAt: string;
  submittedAt?: string;
  acceptedAt?: string;
  rejectedAt?: string;
  rejectionReason?: string;
  apiResponse?: string;
}

// ─── Backend Filing Type (matches Prisma model) ────────────
export interface PartyInfo {
  name: string;
  address1?: string;
  address2?: string;
  city?: string;
  state?: string;
  zip?: string;
  country?: string;
}

export interface CommodityInfo {
  htsCode: string;
  countryOfOrigin: string;
  description?: string;
  quantity?: number;
  quantityUOM?: string;
  weight?: { value: number; unit: string };
  value?: { amount: number; currency: string };
}

export interface ContainerInfo {
  number: string;
  type?: string;
  sealNumber?: string;
}

// ─── ISF-5 Specific Data ───────────────────────────────────
export interface ISF5Data {
  // Booking Party
  bookingPartyName?: string;
  bookingPartyTaxID?: string;
  bookingPartyIdentifierCode?: string;
  bookingPartyAddress1?: string;
  bookingPartyAddress2?: string;
  bookingPartyCity?: string;
  bookingPartyStateOrProvince?: string;
  bookingPartyPostalCode?: string;
  bookingPartyCountry?: string;

  // ISF Filer (for ISF-5, filer is typically the carrier/NVOCC)
  ISFFilerName?: string;
  ISFFilerLastName?: string;
  ISFFilerIDCodeQualifier?: string;
  ISFFilerNumber?: string;
  ISFFilerPassportIssuanceCountry?: string;
  ISFFilerDateOfBirth?: string;

  // ISF-5 specific codes
  entryTypeCode?: string;
  USPortOfArrival?: string;
  bondHolderID?: string;
  bondActivityCode?: string;
  ISFShipmentTypeCode?: string;
  foreignPortOfUnlading?: string;
  placeOfDelivery?: string;
}

export interface Filing {
  /** Edits from the last amendment CBP rejected, kept to fix and resend through POST /amend. */
  rejectedChanges?: Record<string, unknown> | null;
  id: string;
  /** Goes up with every change of what a person entered (src/lib/openRecord). */
  version?: number;
  orgId: string;
  createdById: string;
  filingType: 'ISF-10' | 'ISF-5';
  status: ShipmentStatus;
  ccFilingId?: string | null;
  cbpTransactionId?: string | null;

  importerName?: string | null;
  /** The client a person chose for it. */
  clientId?: string | null;
  importerNumber?: string | null;
  consigneeName?: string | null;
  consigneeNumber?: string | null;
  consigneeAddress?: PartyInfo | null;

  manufacturer?: PartyInfo | string | null;
  seller?: PartyInfo | string | null;
  buyer?: PartyInfo | string | null;
  shipToParty?: PartyInfo | string | null;
  containerStuffingLocation?: PartyInfo | string | null;
  consolidator?: PartyInfo | string | null;

  /** Set when this filing is one of N siblings sharing a Master BOL. */
  consolidationId?: string | null;
  /** List rows only: how many house bills share this consolidation. */
  consolidationSize?: number | null;
  /** From the list and the shipment endpoints: the ISF cutoff by the dashboard's rule, estimated when there is no lading date. */
  cutoff?: { at: string; basis: 'LADING' | 'ETD_ESTIMATE' } | null;
  masterBol?: string | null;
  houseBol?: string | null;
  scacCode?: string | null;
  vesselName?: string | null;
  voyageNumber?: string | null;
  foreignPortOfUnlading?: string | null;
  placeOfDelivery?: string | null;
  estimatedDeparture?: string | null;
  estimatedArrival?: string | null;
  filingDeadline?: string | null;

  bondType?: string | null;
  bondSuretyCode?: string | null;
  bondReferenceNumber?: string | null;
  houseBillScac?: string | null;
  estimatedLading?: string | null;
  /** Per-filing ISF filer: SIGMA (S7P) | CLIENT (own code); null = org default. */
  isfFilerMode?: 'SIGMA' | 'CLIENT' | null;
  /** What CBP holds: NOT_ON_FILE | ON_FILE | DELETED. */
  cbpState?: string;
  /** ISF transaction in flight: ADD | REPLACE | DELETE. */
  pendingAction?: string | null;
  /** Filer code CBP accepted the ISF under. */
  isfFilerCode?: string | null;
  lastTransmissionId?: string | null;

  // ISF-5 specific data
  isf5Data?: ISF5Data | null;

  commodities: CommodityInfo[];
  containers: ContainerInfo[];

  submittedAt?: string | null;
  acceptedAt?: string | null;
  rejectedAt?: string | null;
  rejectionReason?: string | null;
  amendedAt?: string | null;
  cancelledAt?: string | null;
  createdAt: string;
  updatedAt: string;

  createdBy?: {
    firstName: string | null;
    lastName: string | null;
    email: string;
  };
  statusHistory?: FilingStatusEntry[];
}

export interface FilingStatusEntry {
  id: string;
  filingId: string;
  status: string;
  message?: string | null;
  ccResponse?: any;
  changedById?: string | null;
  createdAt: string;
}

export interface FilingListResponse {
  data: Filing[];
  pagination: {
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  };
}

export interface FilingStatsResponse {
  total: number;
  statusCounts: Record<string, number>;
  recentFilings: Filing[];
}

// ─── Backend Submission Log ────────────────────────────────
export interface ApiSubmissionLog {
  id: string;
  orgId: string;
  filingId?: string | null;
  userId?: string | null;
  correlationId?: string | null;
  method: string;
  url: string;
  requestPayload?: any;
  responseStatus?: number | null;
  responseBody?: any;
  latencyMs?: number | null;
  errorMessage?: string | null;
  createdAt: string;
  filing?: {
    id: string;
    filingType: string;
    masterBol?: string | null;
    status: string;
  } | null;
  user?: {
    firstName: string | null;
    lastName: string | null;
    email: string;
  } | null;
}

// ─── Helpers ───────────────────────────────────────────────
/** A party's name; a list (an ISF can name several manufacturers) gives every name. */
export function getPartyName(party: PartyInfo | PartyInfo[] | string | null | undefined): string {
  if (!party) return '';
  if (typeof party === 'string') return party;
  if (Array.isArray(party)) return party.map((p) => getPartyName(p)).filter(Boolean).join(', ');
  return party.name || '';
}

export function getFirstCommodity(filing: Filing): { htsCode: string; countryOfOrigin: string; description: string } {
  const c = filing.commodities?.[0];
  return {
    htsCode: c?.htsCode || '',
    countryOfOrigin: c?.countryOfOrigin || '',
    description: c?.description || '',
  };
}
