/**
 * What auditWords.ts and historyWords.ts need around them. Those two are copies of the files in src/lib, for text
 * that is made on the server; src/lib/__tests__/serverWords.test.ts fails when they, or the names here, differ.
 */
import type { HistoryLine as Line } from '../read.js';

/** As it reaches the screen: with the time as text. */
export type HistoryLine = Omit<Line, 'at'> & { at: string };

/** "Dec 20, 2025", for a day kept as midnight UTC. */
export const formatDay = (iso: string): string => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

export const ISF_LABELS: Record<string, string> = {
  masterBol: 'Master bill',
  houseBol: 'House bill',
  houseBillScac: 'House bill issuer SCAC',
  bondType: 'Bond type',
  bondSuretyCode: 'Surety code',
  bondReferenceNumber: 'Bond reference number',
  importerName: 'Importer name',
  importerNumber: 'Importer number',
  consigneeName: 'Consignee name',
  consigneeNumber: 'Consignee number',
  consigneeAddress: 'Consignee address',
  buyer: 'Buyer',
  seller: 'Seller',
  shipToParty: 'Ship-to party',
  manufacturer: 'Manufacturer',
  consolidator: 'Consolidator',
  containerStuffingLocation: 'Container stuffing location',
  scacCode: 'Carrier SCAC',
  vesselName: 'Vessel',
  voyageNumber: 'Voyage',
  foreignPortOfUnlading: 'Port',
  estimatedDeparture: 'Est. departure date',
  estimatedLading: 'Est. lading date',
  estimatedArrival: 'Est. arrival date',
  commodities: 'Commodities',
  containers: 'Containers',
  ISFFilerName: 'ISF filer name',
  ISFFilerNumber: 'ISF filer number',
  bondHolderID: 'Bond holder ID',
  USPortOfArrival: 'US port of arrival',
  bookingPartyName: 'Booking party name',
  bookingPartyTaxID: 'Booking party tax ID',
  bookingPartyAddress1: 'Booking party address',
  bookingPartyAddress2: 'Booking party address line 2',
  bookingPartyCity: 'Booking party city',
  bookingPartyStateOrProvince: 'Booking party state',
  bookingPartyPostalCode: 'Booking party postal code',
  bookingPartyCountry: 'Booking party country',
};
export const isfFieldLabel = (key: string): string | undefined => ISF_LABELS[key];

export const INBOND_EVENT_ACTION_MAP = { '1': { label: 'Arrive' }, '2': { label: 'Arrive' }, '3': { label: 'Arrive' }, '5': { label: 'Export' }, '6': { label: 'Export' }, '7': { label: 'Export' }, A: { label: 'Transfer liability' }, Z: { label: 'Divert' } };
