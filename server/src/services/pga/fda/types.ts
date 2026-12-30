/**
 * FDA data for one PGA line (FDA PGA spec, "FdaLineData"). One CBP line may
 * carry several when the goods split across product codes (SG section 3).
 * Facts the entry already holds (mode of transport, vessel, voyage,
 * containers, port, arrival) are not repeated here: they come from the
 * `PgaEntryContext`, and `priorNotice` may override them.
 */
import type { PgaContactData, PgaIdentifierType, PgaPartyData } from '../types.js';

/** One party in one FDA role (PG19-PG21). The same party may fill several roles. */
export interface FdaPartyRef {
  /** FDA entity role code, e.g. MF, DEQ, FD1, DP, FSV, PNS. */
  role: string;
  party: PgaPartyData;
  /** PG21 for this role. Per role, since FDA asks for it on some roles only. */
  contact?: PgaContactData;
  /** Which of the party's identifiers to send in PG19; default the first FDA can carry. */
  identifier?: PgaIdentifierType;
  /** The party book record it was filled from (parties.ts). Never sent. */
  partyId?: string;
}

/** One affirmation of compliance (PG23). With `role`, it rides that role's entity. */
export interface FdaAffirmationData {
  code: string;
  value?: string;
  role?: string;
}

/** One packaging level (PG26), outermost first. */
export interface FdaPackagingLevel {
  /** Quantity in hundredths: 277.34 → 27734. */
  quantityHundredths: number;
  uom: string;
}

export type FdaPriorNotice =
  /** PN filed separately: the confirmation number goes in a PG14 (SG 10.7). */
  | { kind: 'filed'; confirmationNumber: string }
  /** PN in the entry (SG ch. 9). Fields override the entry's own facts. */
  | {
      kind: 'inEntry';
      vesselName?: string;
      voyageNumber?: string;
      carrierName?: string;
      railCars?: string[];
      containers?: string[];
      /** Overrides the line's `arrivalTime`. */
      arrivalTime?: string;
    };

export interface FdaLineData {
  /** 7-character FDA product code (PG02 qualifier FDP). */
  productCode: string;
  intendedUseCode?: string;
  intendedUseDescription?: string;
  /** Brand or trade name (PG07). */
  tradeName?: string;
  /** Common or usual name (PG10). */
  commonName?: string;
  /** Country of production; country of growth for natural state food (SG 9.5). */
  countryOfProduction: string;
  /** Country of shipment (PG06 CSH), required for Prior Notice. */
  countryOfShipment?: string;
  /** Countries that refused entry of the article (PG06 294). */
  refusedBy?: string[];
  /** Anticipated arrival time, HHMM; FDA needs it on every line and the entry holds only the date. Midnight is 2400. */
  arrivalTime?: string;
  parties: FdaPartyRef[];
  affirmations?: FdaAffirmationData[];
  packaging?: FdaPackagingLevel[];
  /** Lot numbers (PG25), given by the grower for natural state food, else by the manufacturer. */
  lotNumbers?: string[];
  /** Size of a can when its volume (AoC VOL) is not given (PG28): diameter and height, or width, height and length, each inches then sixteenths, '0307'. */
  containerDimensions?: string[];
  priorNotice?: FdaPriorNotice;
}
