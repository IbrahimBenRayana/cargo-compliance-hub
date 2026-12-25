/**
 * CBP's entry summary status notifications (UC) in plain words, one per entry
 * (CBP CATAIR, Entry Summary Status Notification, ESS-14 to ESS-33).
 *
 * They come on CBP's own initiative, after an acceptance: documents it wants,
 * a summary it rejected, inactivated or cancelled, a detention, quota results
 * and what other agencies decided. They are recorded on the entry and its
 * people are told. Only 4, 5 and 6 change the entry's status (entryVerdicts).
 */
import type { UcNotification, UcPgaGroup, UcQuotaLine } from '../../abi-engine/apps/uc/parser.js';
import type { CbpConditionView } from './conditions.js';

interface Meaning {
  title: (entry: string) => string;
  says: string;
  /** CBP stopped or undid something. */
  blocking?: true;
}
const MEANINGS: Record<string, Meaning> = {
  1: { title: (e) => `CBP wants the invoices of entry ${e}`, says: 'CBP asks for the invoice data of this entry. Send the invoices through DIS (Document Imaging System).' },
  2: { title: (e) => `CBP wants the documents of entry ${e}`, says: 'CBP asks for the entry summary package. Send the documents through DIS (Document Imaging System).' },
  3: { title: (e) => `CBP wants documents for entry ${e}`, says: 'CBP asks for specific documents. Give them to its import specialist team, or upload them in the ACE Portal under the entry number.' },
  4: { title: (e) => `CBP rejected the summary of entry ${e} or a correction to it`, says: 'CBP rejected this entry summary, or the correction to it. You have 2 working days to respond: fix the entry and send CBP a replacement.', blocking: true },
  5: { title: (e) => `CBP inactivated the summary of entry ${e}`, says: 'CBP inactivated this entry summary, which it does when the filer asks for it. If you did not, contact CBP.', blocking: true },
  6: { title: (e) => `CBP cancelled the summary of entry ${e}`, says: 'CBP cancelled this entry summary, which it does when the filer asks for it. If you did not, contact CBP.', blocking: true },
  8: { title: (e) => `Another filer corrected entry ${e}`, says: 'Another filer sent CBP a Post Summary Correction for this entry. Check with the importer that this was meant to happen.' },
  P: { title: (e) => `An agency sent a status for entry ${e}`, says: 'Status from the agencies that review these goods.' },
  Q: { title: (e) => `CBP answered the quota request of entry ${e}`, says: 'CBP processed the quota for this entry summary.' },
  E: { title: (e) => `CBP denied the TIB extension of entry ${e}`, says: 'CBP denied more time for this temporary import (TIB).', blocking: true },
  R: { title: (e) => `CBP reverted the correction to entry ${e}`, says: 'CBP undid the Post Summary Correction to this entry.', blocking: true },
  C: { title: (e) => `CBP ended the detention of entry ${e}`, says: 'CBP cancelled the detention it had started for this entry.' },
  D: { title: (e) => `CBP started a detention process for entry ${e}`, says: 'CBP started the detention process for this entry and may send a detention notice (CBP Form 6051D). Contact CBP about what it needs.', blocking: true },
};
const UNKNOWN: Meaning = { title: (e) => `CBP sent a notice about entry ${e}`, says: 'CBP sent a notice of a kind we do not know yet. Look this entry up in the ACE Portal.' };

/** Granted, for quota and for an agricultural license. */
const GRANTED = new Set(['Q01', 'Q27']);
/** "Data under PGA review" and "May proceed": nothing to do. */
const AGENCY_CONTENT = new Set(['01', '07']);

const amount = (hundredths: number, unit?: string) => `${hundredths / 100}${unit ? ` ${unit}` : ''}`;
const number = (line?: string) => line?.replace(/^0+(?=\d)/, '');

function quotaText(q: UcQuotaLine): string {
  const asked = q.requestedQuantityHundredths === undefined ? '' : amount(q.requestedQuantityHundredths, q.requestedUomCode);
  const reserved = q.reservedQuantityHundredths === undefined ? '' : amount(q.reservedQuantityHundredths, q.reservedUomCode);
  const quantity = reserved ? `, ${reserved} reserved${asked && ` of ${asked} asked`}` : asked && `, ${asked} asked`;
  return `Line ${q.lineItemIdentifier ?? 'unknown'}: ${q.statusDescription ?? `status ${q.statusCode ?? 'unknown'}`}${quantity}.`;
}

/** Everything but "we are looking at it" and "may proceed" could need somebody, and so could what an agency writes with those. */
function agencyIsContent(g: UcPgaGroup): boolean {
  const statuses = [g.entryLevelStatusCode, g.lineLevelStatusCode].filter((s) => s !== undefined);
  return statuses.length > 0 && statuses.every((s) => AGENCY_CONTENT.has(s)) && !g.entryHoldType && !g.documentTypeCode && g.comments.length === 0;
}

function agencyText(g: UcPgaGroup): string {
  const [line, last] = [number(g.beginningCbpLine), number(g.endingCbpLine)];
  // Two notices of one day are told apart by all of this.
  const when = g.statusActionDate && [g.statusActionDate.replace(/(..)(..)(..)/, '$1/$2/$3'), g.statusActionTime?.replace(/(..)(..)/, '$1:$2')].filter(Boolean).join(' ');
  const subReasons = g.reviews.flatMap((r) => r.subReasonCodes);
  const references = g.reviews.flatMap((r) => [r.referenceIdNumber, r.referenceIdNumber2]).filter(Boolean);
  const status = [
    g.entryLevelStatusMessage ?? (g.entryLevelStatusCode && `status ${g.entryLevelStatusCode}`),
    g.lineLevelStatusCode && g.lineLevelStatusCode !== g.entryLevelStatusCode && `status ${g.lineLevelStatusCode}`,
  ].filter(Boolean).join(', ') || 'no status given';
  return `${[
    `${g.agencyCode ?? 'Agency'}${g.agencyProgramCode ? ` (${g.agencyProgramCode})` : ''}: ${status}`,
    g.statusReasonCode && `reason code ${g.statusReasonCode}`,
    subReasons.length > 0 && `further reason codes ${subReasons.join(' ')}`,
    references.length > 0 && `reference ${references.join(' ')}`,
    line && line !== '0' && (last && last !== line ? `lines ${line} to ${last}` : `line ${line}`),
    when,
    g.entryHoldType && 'on hold',
    g.documentTypeCode && `needs document type ${g.documentTypeCode}`,
    g.comments.length > 0 && `"${g.comments.map((c) => c.trim()).join(' ')}"`,
  ].filter(Boolean).join(', ')}.`;
}

/** The notice for the entry's CBP record, and the title to tell its people with; none when there is nothing to do. */
export function describeSummaryStatus(n: UcNotification, entry: string): { condition: CbpConditionView; title?: string } {
  const code = n.dispositionTypeCode;
  const meaning = MEANINGS[code] ?? UNKNOWN;
  const { cbpUser, telephoneNumber, telephoneExtension } = n.cbpAction ?? {};
  const call = telephoneNumber && `${telephoneNumber}${telephoneExtension ? ` ext. ${telephoneExtension}` : ''}`;
  const guidance = [
    meaning.says,
    n.notificationReasonCode && `Reason: ${n.notificationReasonDescription ?? `code ${n.notificationReasonCode}`}.`,
    n.lineItemIdentifier && `Line ${n.lineItemIdentifier}.`,
    ...n.quotaLines.map(quotaText),
    n.quotaLines.some((q) => q.reservedQuantityHundredths) && 'File the entry summary again within 5 days to get the reserved quantity.',
    ...n.pgaGroups.map(agencyText),
    n.remarks && `CBP wrote: "${n.remarks.trim()}".`,
    n.importSpecialistTeam && `Import specialist team ${n.importSpecialistTeam}.`,
    (cbpUser || call) && `Contact at CBP: ${[cbpUser, call].filter(Boolean).join(', ')}.`,
  ].filter(Boolean).join(' ');
  const nothingToDo =
    (code === 'Q' && n.quotaLines.length > 0 && n.quotaLines.every((q) => GRANTED.has(q.statusCode ?? ''))) ||
    (code === 'P' && n.pgaGroups.length > 0 && n.pgaGroups.every(agencyIsContent));
  return {
    condition: {
      source: 'entry-summary-status',
      code,
      narrative: n.dispositionDescription ?? `Status ${code}`,
      guidance,
      blocking: !!meaning.blocking,
      audience: 'filer',
      reference: 'CBP CATAIR Entry Summary Status Notification (UC) disposition types',
    },
    ...(!nothingToDo && { title: meaning.title(entry) }),
  };
}
