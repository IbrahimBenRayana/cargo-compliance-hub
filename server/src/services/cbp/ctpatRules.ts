/**
 * CTPAT pre-send rules for CBP's foreign importer of record rule
 * (docs/specs/foreign-ior-rule.md §4). CBP looks up CTPAT itself; we only
 * know what the org told us about itself and the importer, so these predict
 * CBP's answer rather than decide it:
 *   R2  broker as IOR, filer not in CTPAT, no principal (ES 892, SE 338/340/346)
 *   R4  foreign IOR, broker not IOR, importer and filer not in CTPAT (ES 894/897, SE 337)
 *   R5  foreign IOR, broker as IOR, filer and principal not in CTPAT (ES 894, SE 339)
 *   R7  a replacement changes the declaration CBP holds (ES 896)
 * Warnings need an explicit "send anyway" (founder decision 2, Nov 16 2026).
 * R1 and R3 are enforced by the engine validator, R6 by the wizard.
 *
 * Phasing (CSMS #70738275, Dec 22 2026):
 *   - through May 5, 2027 ACE accepts R2/R4/R5 with a warning; from May 6 it
 *     rejects them, so R2 only blocks the send from then;
 *   - through July 5, 2028 CTPAT certified counts like validated.
 * CBP sets both dates in a Temporary Final Rule due by Jan 5, 2027: check
 * them against the published rule.
 */
import type { AeIorDeclaration } from '../../abi-engine/ae/builder.js';

export const CTPAT_STATUSES = ['VALIDATED', 'CERTIFIED', 'NONE', 'UNKNOWN'] as const;
export type CtpatStatus = (typeof CTPAT_STATUSES)[number];

/** Failed CTPAT validations reject from here (12:01 AM May 6, 2027, Eastern). */
const REJECTS_FROM = Date.parse('2027-05-06T00:00:00-04:00');
/** Certified partners need full validation from here (July 6, 2028, Eastern). */
const VALIDATED_ONLY_FROM = Date.parse('2028-07-06T00:00:00-04:00');

export interface CbpSendWarning {
  code: 'CTPAT_FOREIGN_IOR' | 'CTPAT_PRINCIPAL' | 'PRINCIPAL_MISSING' | 'IOR_DECLARATION_CHANGED';
  message: string;
}

export interface CtpatCheckInput {
  declaration?: AeIorDeclaration;
  /** The filing org's own CTPAT status. */
  filerCtpat: string;
  /** The importer's (or, with the broker as IOR, the principal's) CTPAT status. */
  iorCtpat?: string;
  /** Transmission time. */
  now: Date;
}

export function ctpatChecks(input: CtpatCheckInput): {
  blocks: { field: string; message: string }[];
  warnings: CbpSendWarning[];
} {
  const blocks: { field: string; message: string }[] = [];
  const warnings: CbpSendWarning[] = [];
  const d = input.declaration;
  if (!d) return { blocks, warnings };

  const now = input.now.getTime();
  const rejects = now >= REJECTS_FROM;
  const inCtpat = (status?: string) => status === 'VALIDATED' || (status === 'CERTIFIED' && now < VALIDATED_ONLY_FROM);
  const needed = now < VALIDATED_ONLY_FROM ? 'CTPAT validated or certified' : 'CTPAT validated';
  const outcome = rejects
    ? 'CBP will likely reject this entry'
    : 'CBP will accept this entry with a warning, and will reject entries like it from May 6, 2027';
  const filerInCtpat = inCtpat(input.filerCtpat);

  if (d.brokerActingAsIor && !filerInCtpat && !d.principalOnPoa) {
    const why = `your brokerage is the importer of record and is not marked ${needed}, so CBP needs your client's importer number (the principal on your power of attorney).`;
    if (rejects) blocks.push({ field: 'ior.principalOnPoa', message: `CBP rejects this entry (error 892): ${why}` });
    else warnings.push({ code: 'PRINCIPAL_MISSING', message: `${outcome}: ${why}` });
  }

  if (!d.usImporterOfRecord && !filerInCtpat && !inCtpat(input.iorCtpat)) {
    warnings.push(
      d.brokerActingAsIor
        ? { code: 'CTPAT_PRINCIPAL', message: `${outcome}: the importer of record is foreign, and neither your brokerage nor your client is marked ${needed}.` }
        : { code: 'CTPAT_FOREIGN_IOR', message: `${outcome}: the importer of record is foreign, and neither the importer nor your company is marked ${needed}.` }
    );
  }
  return { blocks, warnings };
}

/**
 * R7: CBP rejects a replacement that changes the 15-Record once the entry
 * summary is in CBP control (ES 896). We cannot see CBP control, so ask.
 */
export function declarationChange(held: AeIorDeclaration | undefined, next: AeIorDeclaration | undefined): CbpSendWarning | null {
  if (!held || !next) return null;
  const same =
    held.usImporterOfRecord === next.usImporterOfRecord &&
    held.brokerActingAsIor === next.brokerActingAsIor &&
    (held.principalOnPoa ?? '') === (next.principalOnPoa ?? '');
  return same
    ? null
    : {
        code: 'IOR_DECLARATION_CHANGED',
        message:
          'This replacement changes the importer of record status you already declared. CBP rejects that change once it has taken control of the entry summary (error 896); the entry it already accepted would stay on file.',
      };
}
