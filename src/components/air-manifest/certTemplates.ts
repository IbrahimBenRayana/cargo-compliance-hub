/**
 * Starting points for the Air AMS CERT console.
 * Each template is a CBP Appendix B example, renumbered: CBP's own numbers fail the
 * check digit, and it refuses a second FRI for one waybill. Messages about the same
 * shipment share a number; flights, dates and parts are still CBP's, so match them to
 * what was filed before sending an amendment or cancel.
 */
import type { AirCertRequest } from '@/api/client';

const fra = { name: 'Totler Toys', street: '12 Virginia Court', city: 'Frankfurt', country: 'DE' };
const nyc = { name: 'Toys R We', street: '8812 Fun Street', city: 'New York', state: 'NY', country: 'US', postal: '12345', phone: '123-456-7890' };

export const TEMPLATES: Record<string, { label: string; body: AirCertRequest }> = {
  friSimple: {
    label: 'FRI simple air waybill (B-3)',
    body: { smi: 'FRI', input: { level: 'simple', mawb: { prefix: '999', serial: '12345675' }, ccl: { airport: 'JFK', carrier: 'XYZ' }, arrival: { carrier: 'XYZ', flight: '123', date: '25OCT' }, originAirport: 'FRA', pieces: 1, weightCode: 'K', weight: 10, description: 'Toys', shipper: fra, consignee: nyc } },
  },
  friMaster: {
    label: 'FRI master with agent and split part',
    body: { smi: 'FRI', input: { level: 'master', mawb: { prefix: '999', serial: '76543213' }, ccl: { airport: 'JFK', carrier: 'XYZ' }, arrival: { carrier: 'XYZ', flight: '123', date: '14FEB', partRef: 'A', boarded: { pieces: 4, weightCode: 'K', weight: 40 } }, agent: 'A123', originAirport: 'NRT', pieces: 10, weightCode: 'K', weight: 100, description: 'Consolidation', shipper: { ...fra, city: 'Tokyo', country: 'JP' }, consignee: nyc } },
  },
  frcSimple: {
    label: 'FRC amend a simple waybill (B-7)',
    body: { smi: 'FRC', input: { level: 'simple', mawb: { prefix: '999', serial: '12345675' }, ccl: { airport: 'JFK', carrier: 'TWA' }, arrival: { carrier: 'TWA', flight: '101', date: '27MAY' }, originAirport: 'CKS', pieces: 1079, weightCode: 'K', weight: 12744, description: 'Widgets' }, amendment: { code: '06' } },
  },
  frxPart: {
    label: 'FRX cancel part B of a split master (B-12)',
    body: { smi: 'FRX', input: { level: 'master', mawb: { prefix: '999', serial: '76543213' }, ccl: { airport: 'JFK', carrier: 'TWA' }, arrival: { carrier: 'TWA', flight: '1', date: '06NOV', partRef: 'B' } }, amendment: { code: '07' } },
  },
  fxi: {
    label: 'FXI express house, informal entry (B-9)',
    body: { smi: 'FXI', input: { level: 'house', mawb: { prefix: '999', serial: '34567890' }, hawb: '23456789', ccl: { airport: 'ANC', carrier: 'FDX' }, arrival: { carrier: 'FDX', flight: '0078', date: '25OCT' }, ced: { entryType: '11', entryNumber: '90012345678' }, originAirport: 'TYO', pieces: 1, weightCode: 'K', weight: 10, description: 'Toys', shipper: { ...fra, street: '123 Main Street', city: 'Tokyo', country: 'JP' }, consignee: nyc, shipmentDescription: { originCountry: 'JP', value: 1000, currency: 'USD', hts: ['4001210020'] } } },
  },
  fxc: {
    label: 'FXC cancel the CED line (B-11)',
    body: { smi: 'FXC', input: { level: 'house', mawb: { prefix: '999', serial: '34567890' }, hawb: '23456789', ccl: { airport: 'ANC', carrier: 'FDX' }, arrival: { carrier: 'FDX', flight: '0078', date: '12DEC' }, ced: { cancel: true }, originAirport: 'TYO', pieces: 100, weightCode: 'K', weight: 1000, description: 'Condenser' }, amendment: { code: '21' } },
  },
  fxx: {
    label: 'FXX delete an express house (B-11)',
    body: { smi: 'FXX', input: { level: 'house', mawb: { prefix: '999', serial: '34567890' }, hawb: '23456789', ccl: { airport: 'ORD', carrier: 'KLM' }, arrival: { carrier: 'KLM', flight: '123', date: '17JUN' } }, amendment: { code: '03' } },
  },
  fdm: {
    label: 'FDM flight departure (B-12; set carrier, flight and a past liftoff)',
    body: { smi: 'FDM', input: { carrier: 'KLM', flight: '325', scheduledArrival: '25DEC', liftoff: '2026-12-24T14:30:00Z' } },
  },
  fsn: {
    label: 'FSN from trade, in-bond arrived ASN3 (B-13)',
    body: { smi: 'FSN', input: { level: 'simple', mawb: { prefix: '999', serial: '23234374' }, ccl: { airport: 'MIA', carrier: 'KLM' }, arrival: { carrier: 'KLM', flight: '325', date: '01APR' }, code: '3' } },
  },
  fsq06: {
    label: 'FSQ/06 houses under a master',
    body: { smi: 'FSQ', input: { mawb: { prefix: '999', serial: '76543213' }, code: '06' } },
  },
};
