/**
 * Shared PGA engine: the agency-neutral envelope, entry context, party
 * shape, issue shape and adapter interface (FDA PGA spec, "Shape: a shared
 * PGA engine, FDA as its first adapter").
 *
 * Nothing here knows about FDA. An agency plugs in as a `PgaAdapter` that
 * turns its own typed `data` into engine `PgaDataSet`s and checks it.
 */
import type { PgaDataSet, PgaDisclaimerCode } from '../../abi-engine/pga/builder.js';

/**
 * One PGA declaration on one CBP entry line, as the payload holds it
 * (`items[].pga[]`). Either `data` or `disclaimer`, never both (CBP PCF).
 * `data` is typed per agency; the adapter validates its shape.
 */
export interface PgaDeclaration {
  /** CBP agency code as the PG01 carries it, e.g. 'FDA', 'NHT'. */
  agency: string;
  /** Agency program code, e.g. 'FOO'. Not needed on a disclaimer. */
  program?: string;
  /** Agency processing code, e.g. 'PRO'. */
  processing?: string;
  disclaimer?: PgaDisclaimerCode;
  data?: unknown;
}

/**
 * Facts the entry already holds. The agency panels read them instead of
 * asking for them again; the adapters place them in their records.
 */
export interface PgaEntryContext {
  /** CBP entry type code, e.g. '01', '21'. */
  entryType?: string;
  /** CBP mode of transportation code, e.g. '10' vessel, '11' containerized vessel, '40' air. */
  modeOfTransport?: string;
  vesselName?: string;
  /** Voyage, flight or trip number. */
  voyageNumber?: string;
  /** Carrier SCAC or IATA code on the bill. */
  carrierCode?: string;
  carrierName?: string;
  containers?: string[];
  railCars?: string[];
  /** Schedule D port of unlading. */
  portOfUnlading?: string;
  arrival?: { dateMMDDCCYY: string; timeHHMM?: string };
  /** Clock for time-based warnings (Prior Notice timing). Default: now. */
  now?: Date;
  /** False when the line's PGA flags are not enforced (CBP Pub 5340, footnote 3). Default true. */
  flagsEnforced?: boolean;
}

/** Identifier types a party may hold; each adapter maps them to its PG19 codes. */
export type PgaIdentifierType = 'FEI' | 'DUNS' | 'FFR' | 'DEVICE_REG' | 'DRUG_REG' | 'EIN';

/** A party on a line. The party book (parties.ts) keeps them for the next one. */
export interface PgaPartyData {
  name: string;
  address1?: string;
  address2?: string;
  aptSuite?: string;
  city?: string;
  stateProvince?: string;
  country: string;
  zip?: string;
  identifiers?: { type: PgaIdentifierType; value: string }[];
}

export interface PgaContactData {
  name?: string;
  phone?: string;
  email?: string;
}

export type PgaIssueSeverity = 'error' | 'warning';

export interface PgaIssue {
  /** error blocks transmission; warning is shown and logged. */
  severity: PgaIssueSeverity;
  /** Stable code, e.g. 'PGA_DISCLAIMER_NOT_ALLOWED'. */
  code: string;
  /** Agency the issue is about, when there is one. */
  agency?: string;
  /** Path inside the line's declarations, e.g. 'pga[0].data.productCode'. */
  path: string;
  message: string;
  /** The CBP or agency error this check pre-empts, e.g. 'PL1'. */
  cbpCode?: string;
}

/** How strongly a CBP flag asks for an agency's data. */
export type PgaFlagLevel = 'may' | 'required';

/** What the line's flags ask of one agency. */
export interface PgaRequirement {
  agency: string;
  /** The agency's flags found on the line. */
  flags: string[];
  /** Strongest level among them; 'none' when the agency did not flag the line. */
  level: 'none' | PgaFlagLevel;
}

export interface PgaAdapter {
  /** CBP agency code, the registry key. */
  agency: string;
  /** The agency's CBP flags and how strongly each asks for data. Unlisted flags are ignored. */
  flags: Readonly<Record<string, PgaFlagLevel>>;
  disclaimer: {
    /** Every disclaimer code the agency accepts. */
    codes: readonly PgaDisclaimerCode[];
    /** Codes accepted on a line the agency flagged with a 'may' flag (CBP PR9). */
    onMayFlag: readonly PgaDisclaimerCode[];
    /** PG01 program and processing to send with a disclaimer, when the agency fixes them. */
    programCode?: string;
    processingCode?: string;
  };
  /** Agency checks on one declaration (data or disclaimer), after the shared ones pass. */
  check(decl: PgaDeclaration, ctx: PgaEntryContext, path: string): PgaIssue[];
  /** Engine sets for one data declaration. Called only when check found no error. */
  toSets(decl: PgaDeclaration, ctx: PgaEntryContext): PgaDataSet[];
}
