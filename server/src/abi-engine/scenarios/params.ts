/**
 * Certification-run parameters (Phase 3 scenario harness).
 *
 * The CBP test package leaves a handful of values to the client rep
 * ("Client Rep will supply") or to the run itself (current year). Every
 * scenario fixture takes its environment from this object so the same
 * fixtures drive both the internal dry-run (deterministic goldens) and
 * the real CERT transmission later.
 */
import type { SenderIdentity } from '../envelope/batch.js';

export interface CertParams {
  sender: SenderIdentity;
  /** CBP-assigned filer code (3) — pending issuance (LOI in process). */
  filerCode: string;
  /** Processing district/port for the B-record and 10-record. */
  districtPortOfEntry: string;
  /** Importer of record (IR# format NN-NNNNNNNNN) — client rep will supply. */
  importerOfRecordNumber: string;
  importerName: string;
  /** Consignee id (defaults to the IOR). */
  consigneeNumber: string;
  /** Surety company code for continuous-bond scenarios. */
  suretyCompanyCode: string;
  /**
   * Four-digit year substituted for the package's "YY = Current Year"
   * dates. Fixed in dry-runs so goldens stay byte-stable.
   */
  currentYear: string;
  /** Rate applicability date (YYYYMMDD) for the duty engine. */
  applicabilityDate: string;
  /**
   * In-bond scenarios (091-098), CBP's in-bond test list of Dec 15 2026.
   * CBP names the bills on file, the carriers and their bonded ids, so they
   * live here rather than in the fixtures; a re-issued test only needs new
   * values on the params card.
   */
  /** QP10 in-bond carrier (4) that moves the seven in-bonds. */
  inbondCarrierCode: string;
  /** QP10 / WP20 bonded carrier id (IRS, CBP-assigned or SSN; up to 12). */
  inbondBondedCarrierId: string;
  /** First 8 digits of the in-bond number range CBP assigns for the test. */
  inbondNumberBase: string;
  /** Bumped by the operator to draw fresh in-bond numbers (see certInbondNumber). */
  inbondNumberNext: number;
  /** WP10 FIRMS code for arrival events (4). */
  inbondFirmsCode: string;
  /** Schedule D port of that FIRMS code: the T&E destination and the diversion target, where every arrival happens. */
  inbondFirmsPort: string;
  /**
   * The seven ocean bills CBP put on file, issuer SCAC + bill number, comma
   * separated, in CBP's order: in-bond 1 (091) to in-bond 7 (097).
   */
  inbondBills: string;
  /** Schedule D port the bills were manifested to (port of unlading); the IE 63 destination. */
  inbondArrivalPort: string;
  /** WP20 carrier (4) and bonded id taking liability in the transfer (097). */
  inbondTransferCarrierCode: string;
  inbondTransferBondedCarrierId: string;
  /** Truck list (099-105): the SCAC our truck bills are issued under. */
  inbondTruckCarrierCode: string;
  /** Truck list: the bonded carrier id CBP named. */
  inbondTruckBondedCarrierId: string;
  /** Truck list: 8-digit serial base for in-bonds 1 to 7 (shares the counter). */
  inbondTruckNumberBase: string;
  /** FTZ list (106-111): the zone's FIRMS code (QP10/QP20 carrier and QP20 FTZ FIRMS). */
  inbondFtzFirmsCode: string;
  /** FTZ list: the zone's Schedule D port. */
  inbondFtzPort: string;
  /** FTZ list: the bonded carrier's SCAC (QP10 in-bond carrier). */
  inbondFtzCarrierCode: string;
  /** FTZ list: the bonded carrier id CBP named. */
  inbondFtzBondedCarrierId: string;
  /** FTZ list: 8-digit serial base for in-bonds 1 to 6 (shares the counter). */
  inbondFtzNumberBase: string;
  /** FTZ list: the warehouse FIRMS code in-bond 5 is diverted to and arrives under. */
  inbondWarehouseFirmsCode: string;
  /** FTZ list: that warehouse's Schedule D port. */
  inbondWarehousePort: string;
  /**
   * Rail sub-leg list (112-118): CBP's seven rail bills, each as issuer SCAC +
   * bill number, a slash, and the paperless 'V' in-bond it arrived on, comma
   * separated, in CBP's order.
   */
  inbondRailBills: string;
  /** Rail list: the in-bond carrier (QP10) CBP named. */
  inbondRailCarrierCode: string;
  /** Rail list: the bonded carrier id CBP named. */
  inbondRailBondedCarrierId: string;
  /** Rail list: Schedule D port the prior in-bonds arrived at; the IE 63 leaves from there. */
  inbondRailArrivalPort: string;
  /** Rail list: 8-digit serial base for sub-legs 1 to 7 (shares the counter). */
  inbondRailNumberBase: string;
  /** Rail list: the four QP32 second notify parties CBP named for sub-leg 3, comma separated, in order. */
  inbondRailSnpCodes: string;
  /** Rail list: the container on bill 5, for its export by container (7). */
  inbondRailContainerNumber: string;
  /** Rail list: carrier (4) and bonded id taking liability in the transfer (118). */
  inbondRailTransferCarrierCode: string;
  inbondRailTransferBondedCarrierId: string;
}

/**
 * Deterministic dry-run parameters. Placeholders are shaped like the real
 * values (so field widths and check digits are exercised) but are clearly
 * fake; the CERT run swaps in the client-rep-supplied CertParams.
 */
export const DRY_RUN_PARAMS: CertParams = {
  sender: { siteCode: 'LA', idCode: 'MCL', password: 'PASSWD' },
  filerCode: 'ZZZ',
  districtPortOfEntry: '2704',
  importerOfRecordNumber: '26-164751100',
  importerName: 'SIGMA TECHNOLOGY PARTNERS LLC',
  consigneeNumber: '26-164751100',
  suretyCompanyCode: '123',
  currentYear: '2026',
  applicabilityDate: '20260820',
  inbondCarrierCode: 'ZZZZ',
  inbondBondedCarrierId: '99-9999999',
  inbondNumberBase: '99900000',
  inbondNumberNext: 0,
  inbondFirmsCode: 'Z999',
  inbondFirmsPort: '1704',
  inbondBills: [1, 2, 3, 4, 5, 6, 7].map((n) => `ZZZCTM99000000${n}`).join(','),
  inbondArrivalPort: '4601',
  inbondTransferCarrierCode: 'ZZZW',
  inbondTransferBondedCarrierId: '99-8888888',
  inbondTruckCarrierCode: 'ZZZB',
  inbondTruckBondedCarrierId: '99-7777777',
  inbondTruckNumberBase: '99900100',
  inbondFtzFirmsCode: 'Z999',
  inbondFtzPort: '2501',
  inbondFtzCarrierCode: 'ZZZD',
  inbondFtzBondedCarrierId: '99-6666666',
  inbondFtzNumberBase: '99900200',
  inbondWarehouseFirmsCode: 'Z998',
  inbondWarehousePort: '1501',
  inbondRailBills: [1, 2, 3, 4, 5, 6, 7].map((n) => `ZZZRJM999999R00${n}/VZZ9999900${n}`).join(','),
  inbondRailCarrierCode: 'ZZZR',
  inbondRailBondedCarrierId: '99-5555555',
  inbondRailArrivalPort: '3802',
  inbondRailNumberBase: '99900300',
  inbondRailSnpCodes: 'ZZZR,ZZZS,2704ZZZ,ZZZY',
  inbondRailContainerNumber: 'ZZZU9999990',
  inbondRailTransferCarrierCode: 'ZZZX',
  inbondRailTransferBondedCarrierId: '99-4444444',
};

/** Entry number sequence for a scenario: deterministic, unique, 7 digits. */
export function entrySequenceFor(scenarioId: string): string {
  return scenarioId.padStart(7, '0');
}

/** Broker reference per the package: 3-char scenario number, right justified. */
export function brokerReferenceFor(scenarioId: string): string {
  return scenarioId.padStart(3, '0');
}
