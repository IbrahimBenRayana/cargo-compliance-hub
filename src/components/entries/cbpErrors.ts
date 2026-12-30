/**
 * What CBP said about an entry, in plain words: what is wrong, on which part
 * of the entry, and what to do next. It works from the stored CBP response
 * alone, without AI.
 *
 * The help below restates CBP's own published explanation of each code (ACE
 * CATAIR Error Dictionary v58). A code that is not listed shows CBP's text as
 * CBP sent it, and nothing else: never guess what a code means.
 */
import { releaseStatus } from './release';
import type { ABIDocumentDraft, AbiDocument, CbpConditionView } from '@/api/client';

export type EntryStepId = 'entry' | 'importer' | 'consignee' | 'manifest' | 'invoices';
export interface EntryStep { id: EntryStepId; label: string }

/** The steps of the entry wizard, by the names it shows. */
const STEP: Record<EntryStepId, EntryStep> = {
  entry: { id: 'entry', label: 'Entry' },
  importer: { id: 'importer', label: 'Importer' },
  consignee: { id: 'consignee', label: 'Consignee' },
  manifest: { id: 'manifest', label: 'Manifest' },
  invoices: { id: 'invoices', label: 'Invoices' },
};

interface Help { what: string; next?: string; step?: EntryStepId }
const on = (step: EntryStepId | undefined, what: string, next?: string): Help => ({ what, next, step });

// Warnings today, rejections from May 6, 2027 (CSMS #70738275).
const FROM_MAY_6 = 'CBP only warns about this until May 5, 2027. From May 6, 2027 it rejects the entry.';
const SUPPORT = 'contact MyCargoLens support';
const DUTY_NEXT = `Check the tariff numbers, value and quantity. If they are right, ${SUPPORT}: we calculate these amounts for you.`;
const IOR_CHOICE = 'Choose U.S. or foreign importer of record on the Importer step.';
const LICENSE = 'This form has no license field. Contact MyCargoLens support before you send the entry again.';

/** Entry summary (AX) codes only: release (SX) codes reuse some of the same numbers for other things. */
export const ENTRY_SUMMARY_HELP: Record<string, Help> = {
  // Importer, consignee and bond
  100: on('importer', 'The importer of record number is missing.', 'Enter the IOR number.'),
  101: on('importer', 'CBP has no importer on file with this importer of record number.', 'Check the number. If it is right, the importer needs a CBP Form 5106 on file before you send the entry again.'),
  102: on('importer', 'The importer of record number is not in a format CBP accepts.', 'Use the number as CBP has it on file: an EIN, a Social Security number or a CBP-assigned number.'),
  104: on('importer', "CBP has voided this importer's record.", 'Check the number with the importer or with CBP before you send the entry again.'),
  105: on('consignee', 'The consignee number is not in a format CBP accepts.', 'Correct the consignee tax ID.'),
  106: on('consignee', "CBP has voided this consignee's record.", 'Check the consignee tax ID.'),
  108: on('consignee', 'CBP has no active record for this consignee number.', 'Check the consignee tax ID. If it is right, the consignee needs a CBP Form 5106 on file.'),
  109: on('consignee', 'CBP has no record on file for this consignee number.', 'Check the consignee tax ID. If it is right, the consignee needs a CBP Form 5106 on file.'),
  111: on('importer', 'CBP lists this importer as inactive.', 'Check the IOR number. If it is right, the importer has to be reactivated with CBP.'),
  113: on('importer', 'CBP has no continuous bond on file for this importer.', 'Check the bond type and the IOR number, or ask the surety whether the bond is on file with CBP.'),
  114: on('importer', 'CBP has no valid continuous bond for this importer with this surety code.', 'Check the surety code, or ask the surety whether the bond is on file with CBP.'),
  115: on('importer', "The importer's continuous bond is not in effect yet on the date used to calculate duty.", 'Check the effective date with the surety, and the entry date.'),
  116: on('importer', "CBP has marked the importer's continuous bond as insufficient.", 'Ask the importer to raise it with the surety.'),
  117: on('importer', "The importer's continuous bond has expired or been terminated.", 'Ask the importer or the surety for the current bond.'),
  137: on('importer', 'The surety code is missing.', 'Enter the surety code.'),
  138: on('importer', 'CBP does not recognize this surety code.', 'Check the surety code on the bond.'),
  145: on('importer', 'The surety code is not the one on the bond CBP has on file.', 'Check the surety code on the bond.'),
  240: on('importer', 'The single transaction bond amount cannot be $0.', 'Enter the bond amount.'),
  265: on('importer', 'The single transaction bond amount is missing.', 'Enter the bond amount.'),
  710: on('importer', 'The antidumping or countervailing duty rate on this entry needs a single transaction bond.', 'Check the case and rate, and the bond, before you send the entry again.'),
  752: on('importer', 'CBP has no single transaction bond on file for this entry number.', 'Ask the surety to file the bond in eBond for this entry number, then send the entry again.'),
  756: on('importer', 'The bond amount does not match the single transaction bond CBP has on file.', 'Check the amount with the surety.'),
  757: on('importer', 'The importer of record is not named on the single transaction bond CBP has on file.', 'Check the IOR number, and the bond with the surety.'),
  875: on('importer', 'This importer number is inactive because too much time has passed since its last entry summary.', 'The importer has to be reactivated with CBP before you send the entry again.'),

  // Payment and statement
  199: on('importer', 'This payment type does not take a preliminary statement date.', 'Remove the date, or choose a statement payment type.'),
  200: on('importer', 'This payment type does not take a statement month.', 'Remove the month, or choose a periodic monthly statement payment type.'),
  202: on('importer', 'This payment type needs a preliminary statement date.', 'Enter the preliminary statement date.'),
  204: on('importer', 'The preliminary statement date is a Saturday, a Sunday or a holiday.', 'Choose a business day.'),
  205: on('importer', 'The preliminary statement date must be at least one business day in the future.', 'Choose a later business day.'),
  206: on('importer', 'The preliminary statement date is more than 90 days in the future.', 'Choose an earlier date.'),
  207: on(undefined, 'CBP has not set up this filer code for statement processing.', 'Ask your CBP client representative.'),
  208: on('importer', 'A periodic monthly statement needs a continuous bond on file for the importer.', 'Check the bond, or choose another payment type.'),
  210: on('importer', 'This importer does not take part in periodic monthly statements.', 'Choose another payment type.'),
  211: on('importer', 'This payment type needs a statement month.', 'Enter the statement month.'),
  213: on('importer', 'The statement month is more than two months after the month of release.', 'Choose an earlier month.'),
  215: on('importer', 'The preliminary statement date is later than the day the monthly statement is produced.', 'Choose an earlier date or a later statement month.'),
  216: on('importer', 'The preliminary statement date is today or in the past.', 'Choose a later business day.'),
  218: on('importer', 'The entry date is later than the preliminary statement date.', 'Correct the statement date, or the entry date on the Entry step.'),
  337: on('importer', 'CBP does not allow periodic monthly statements for this importer because the importer has been sanctioned.', 'Choose a daily statement or single payment.'),

  // Entry header, ports and bills
  132: on('entry', 'The destination state is missing.', 'Choose the destination state.'),
  133: on('entry', 'CBP does not recognize the state.', 'Check the destination state.'),
  166: on('manifest', 'The port of unlading is not valid for this mode of transport.', 'Check the port of unlading.'),
  168: on('manifest', 'CBP does not list this port as a port of unlading.', 'Check the port of unlading.'),
  169: on('manifest', 'The port of unlading is not valid for ocean shipments.', 'Check the port of unlading and the mode of transport.'),
  170: on('manifest', 'The port of unlading is not valid for air shipments.', 'Check the port of unlading and the mode of transport.'),
  172: on('entry', 'CBP does not recognize this FIRMS code.', 'Check the FIRMS code.'),
  174: on('entry', 'This FIRMS code is not a cargo location.', 'Enter the FIRMS code of the place where the goods are held.'),
  175: on('entry', 'This FIRMS code is not active.', 'Check the FIRMS code.'),
  176: on('manifest', 'The carrier code is missing.', 'Enter the carrier code.'),
  177: on('manifest', 'CBP does not recognize the carrier code.', 'Check the carrier code.'),
  258: on('manifest', 'The manifest quantity must be a whole number above zero.', 'Correct the quantity.'),
  322: on('manifest', 'The bill number contains a character CBP does not allow.', 'Correct the bill number.'),
  B04: on('entry', 'CBP does not recognize the port of entry.', 'Check the port of entry.'),
  B06: on(undefined, 'CBP does not have this filer code set up to file entries.', 'Ask your CBP client representative.'),
  B16: on('entry', 'The check digit of the entry number is wrong.', 'Correct the entry number.'),
  B25: on(undefined, 'CBP has no accepted entry summary to delete under this number.'),
  B26: on(undefined, 'CBP has put a liquidation hold on this entry summary, so it cannot be deleted.'),
  B29: on(undefined, 'The entry summary is under CBP control (it is paid, on a statement, or under CBP review), so it cannot be changed this way.', 'Take it off the statement or file the correction in ACE.'),
  B30: on(undefined, 'The entry summary has been scheduled for liquidation, so it cannot be sent again.'),
  B31: on(undefined, 'CBP has already cancelled this entry number.'),
  B32: on('entry', 'CBP already has this entry number at another port of entry.', 'Check the entry number and the port of entry.'),

  // Lines
  407: on('invoices', 'The country of origin is missing.', 'Enter the country of origin.'),
  408: on('invoices', 'CBP does not recognize the country of origin.', 'Check the country of origin.'),
  409: on('invoices', 'CBP restricts imports from this country of origin.', 'Check the country of origin.'),
  410: on('invoices', 'The country of export is missing.', 'Enter the country of export on the invoice.'),
  411: on('invoices', 'CBP does not recognize the country of export.', 'Check the country of export on the invoice.'),
  412: on('invoices', 'The country of export cannot be the United States for this entry type.', 'Correct the country of export on the invoice.'),
  418: on('invoices', 'The export date is missing.', 'Enter the export date on the invoice.'),
  426: on('invoices', 'The export date is later than the import date.', 'Correct the export date on the invoice, or the import date on the Entry step.'),
  428: on('manifest', 'CBP does not recognize the foreign port of lading.', 'Check the foreign port of lading.'),
  429: on('manifest', 'Ocean shipments need a foreign port of lading.', 'Enter the foreign port of lading.'),
  432: on('invoices', 'The tariff number is missing.', 'Enter the HTS number.'),
  433: on('invoices', 'CBP does not have this tariff number on file.', 'Check the HTS number.'),
  434: on('invoices', 'This tariff number is not active on the date used to calculate duty.', 'Check the HTS number against the current tariff schedule.'),
  436: on('invoices', 'The same tariff number is on this line twice.', 'Remove the repeated number.'),
  439: on('invoices', 'This tariff number needs a quantity and a unit.', 'Enter the quantity with the unit the tariff asks for.'),
  441: on('invoices', 'The quantity or its unit does not match what the tariff asks for.', 'Enter the quantity in the unit the tariff asks for.'),
  442: on('invoices', 'The unit of quantity is not the one the tariff asks for.', 'Enter the quantity in the unit the tariff asks for.'),
  443: on('invoices', 'This tariff number needs a second quantity and unit.', `If the form does not ask for a second quantity, ${SUPPORT}.`),
  465: on('invoices', 'Goods with this tariff number and country of origin may be subject to antidumping or countervailing duty.', 'Check whether a case covers these goods.'),
  523: on('invoices', 'CBP does not have this manufacturer ID on file.', "Check the manufacturer's name and address. We build the manufacturer ID from them."),
  546: on('invoices', 'CBP does not have this antidumping or countervailing duty case on file.', 'Check the case number.'),
  547: on('invoices', 'The antidumping or countervailing duty case is for another country of origin.', 'Check the case number and the country of origin.'),
  548: on('invoices', 'The antidumping or countervailing duty case does not list this tariff number.', 'Confirm the case and the HTS number.'),
  559: on('invoices', 'The antidumping or countervailing duty case has been revoked.', 'Check which case applies now.'),
  560: on('invoices', 'The antidumping or countervailing duty case is deactivated.', 'Check which case applies now.'),
  562: on('invoices', 'The antidumping or countervailing duty case has been terminated.', 'Check which case applies now.'),
  567: on('invoices', 'This antidumping or countervailing duty case needs a cash deposit, not a bond.', 'Change bond to cash on the case.'),
  576: on('invoices', 'The antidumping or countervailing duty does not match what CBP calculates.', `Check the case rate, value and quantity. If they are right, ${SUPPORT}.`),
  577: on('invoices', 'The sold-to party number is missing.', 'Add the buyer with its tax ID to the line.'),
  603: on('invoices', 'This tariff number is not allowed for this country of origin.', 'Check the HTS number and the country of origin.'),
  604: on('invoices', 'This tariff number is not allowed for this entry type.', 'Check the HTS number, and the entry type on the Entry step.'),
  606: on('invoices', 'The trade program claimed on this line has expired.', 'Remove the claim or choose the program that applies.'),
  608: on('invoices', 'The trade program claimed on this line does not cover this country of origin.', 'Check the claim and the country of origin.'),
  '27J': on('invoices', 'Census finds the freight and insurance charges on this line unusual for its value.', 'Check the charges on the line. CBP receives $0 when they are blank.'),
  609: on('invoices', 'This tariff number has to be reported together with another one.', 'Add the second tariff number to the line.'),
  610: on('invoices', 'This tariff number does not allow a trade program claim.', 'Remove the claim or check the HTS number.'),
  613: on('invoices', 'The tariff numbers on this line do not fit together, or do not fit the country of origin.', 'Check that every chapter 99 number the line needs is there, and that each one applies to this country.'),
  614: on('invoices', 'This tariff number is not eligible for the trade program claimed.', 'Remove the claim or check the HTS number.'),
  620: on('invoices', 'The two tariff numbers on this line cannot be reported together.', 'Check the tariff numbers on the line.'),
  624: on('invoices', 'The duty on this line does not match what CBP calculates.', DUTY_NEXT),
  627: on('invoices', 'The total duty does not match what CBP calculates.', DUTY_NEXT),
  648: on('invoices', 'The total value is above the limit for an informal entry.', 'File it as a formal entry.'),
  687: on('invoices', 'A tariff number on this line needs a license, certificate or permit number.', LICENSE),
  688: on('invoices', 'A tariff number on this line usually needs a license, certificate or permit number. CBP does not strictly require it at this time.'),
  699: on('invoices', 'CBP restricts imports from this country of origin and does not allow this tariff number.', 'Check the country of origin and the HTS number.'),
  706: on('invoices', 'This entry type needs an antidumping or countervailing duty case on at least one line.', 'Add the case, or change the entry type on the Entry step.'),
  771: on('invoices', 'The goods are subject to an added tariff measure, such as Section 232 or Section 301, and its tariff number or exclusion is missing.', 'Add the chapter 99 number that applies. This form has no field for an exclusion.'),
  775: on('invoices', 'A tariff number on this line belongs to a different tariff measure.', 'Check the chapter 99 numbers on the line.'),
  852: on('invoices', 'The tariff numbers on this line are not in the order CBP asks for.', `Check the tariff numbers. If they are right, ${SUPPORT}: we put them in order for you.`),
  886: on('invoices', 'This tariff number is not allowed for this country of origin.', 'Check the HTS number and the country of origin.'),
  B10: on('entry', 'The port of entry is outside the CBP district where this filer code is set up with us.', `Check the port of entry. If it is right, ${SUPPORT}: your CBP client representative has to add that district.`),
  ZZZ: on(undefined, "CBP's system failed while it was reading the entry, so the entry was not processed.", `Wait a few minutes, then send the entry again. If it keeps failing for an hour, call your CBP client representative or ${SUPPORT}.`),
  P00: on('invoices', 'CBP needs data for another government agency on this line, and none was sent.', `MyCargoLens cannot send agency data with an entry yet. File it another way, or ${SUPPORT}.`),
  Q03: on('invoices', 'The quota for this line is filled.', 'Check the quota status with CBP before you send the entry again.'),
  Q10: on('invoices', 'This line is subject to quota.'),

  // Importer of record declaration (docs/specs/foreign-ior-rule.md)
  888: on('importer', 'The importer of record declaration is missing.', IOR_CHOICE),
  889: on('importer', 'The answer to whether the importer of record is a U.S. importer was not readable to CBP.', IOR_CHOICE),
  892: on('importer', `The broker is the importer of record and is not in CTPAT, so CBP wants the client's importer number (the principal on the power of attorney). ${FROM_MAY_6}`, "Enter the client's importer number."),
  893: on('importer', "The client's importer number (the principal on the power of attorney) is not in a format CBP accepts.", "Correct the client's importer number."),
  894: on('importer', `The importer of record is foreign, and CBP does not find a CTPAT validated broker or client. ${FROM_MAY_6}`, 'Check the importer of record answers. If they are right, CTPAT status is settled with CBP, not on this entry.'),
  895: on('importer', 'The answer to whether the importer of record is a U.S. importer is missing.', IOR_CHOICE),
  896: on('importer', 'The importer of record declaration cannot be changed once the entry summary is under CBP control.', 'Set the importer of record answers back to what CBP accepted.'),
  897: on('importer', `The importer of record is foreign, and CBP does not find the broker certified or validated in CTPAT. ${FROM_MAY_6}`, 'Check the importer of record answers. If they are right, CTPAT status is settled with CBP, not on this entry.'),
};

/** Release (SX) codes: the server words them (services/cbp/conditions.ts); we add where to go. */
const RELEASE_IOR_NEXT: Record<string, string> = {
  337: 'Check the importer of record answers. If they are right, CTPAT status is settled with CBP, not on this entry.',
  338: "Enter the client's importer number.",
  339: 'Check the importer of record answers. If they are right, CTPAT status is settled with CBP, not on this entry.',
  340: "Enter the client's importer number.",
  341: "Correct the client's importer number.",
  343: IOR_CHOICE,
  346: "Enter the client's importer number.",
};

export interface EntryIssue {
  code: string;
  /** CBP's own short text. */
  cbpText: string;
  /** What is wrong in plain words; null when we cannot explain the code. */
  what: string | null;
  /** What to do; null when we do not know. */
  next: string | null;
  /** The part of the entry CBP points at; null when it does not say. */
  where: string | null;
  /** The wizard step that holds the data; null when no step fixes it. */
  step: EntryStep | null;
  /** CBP's published explanation of the code, in its technical words. */
  cbpExplanation: string | null;
  blocking: boolean;
  operations: boolean;
}

// ── Where ───────────────────────────────────────────────────────────

const digits = (v: string | undefined | null) => (v ?? '').replace(/\D/g, '');

/** 8507600020 -> 8507.60.0020, 99038803 -> 9903.88.03, as printed on a 7501. */
export function formatTariff(raw: string): string {
  const d = digits(raw);
  return d.length === 8 || d.length === 10 ? `${d.slice(0, 4)}.${d.slice(4, 6)}.${d.slice(6)}` : raw.trim();
}

interface EntryLine { invoiceNumber: string; itemNumber: number; sku: string; tariffs: string[] }

/** Entry summary lines are numbered in order across every invoice (payload/migrateV1.ts). */
function lineOf(payload: ABIDocumentDraft | undefined, n: number): EntryLine | null {
  let line = 0;
  for (const m of payload?.manifest ?? []) {
    for (const inv of m?.invoices ?? []) {
      for (const [i, item] of (inv?.items ?? []).entries()) {
        line += 1;
        if (line === n) {
          return {
            invoiceNumber: inv.invoiceNumber ?? '', itemNumber: i + 1, sku: item?.sku ?? '',
            tariffs: [...(item?.additionalHtsNumbers ?? []), item?.htsNumber].map(digits).filter(Boolean),
          };
        }
      }
    }
  }
  return null;
}

const PARTY: Record<string, string> = { M: 'manufacturer', S: 'sold-to party', C: 'delivered-to party', E: 'foreign exporter' };
const BILL: Record<string, string> = { M: 'master bill', H: 'house bill', I: 'in-bond number', S: 'sub-house bill' };
// We send the importer of record as the buyer (services/cbp/nativeEntry.ts, releaseEntities).
const RELEASE_PARTY: Record<string, { name: string; step: EntryStepId }> = {
  BY: { name: 'buyer (importer of record)', step: 'importer' }, SE: { name: 'seller', step: 'invoices' },
  MF: { name: 'manufacturer', step: 'invoices' },
};

/** E0 reference types: Entry Summary Create/Update, Table 1 (ESF-202 to 206); SE record ids for a release. */
function part(p: { type: string; text: string }): { text: string | null; step?: EntryStepId } {
  const text = p.text.trim();
  const [head, ...rest] = text.split(/\s+/);
  const tail = rest.join(' ');
  switch (p.type.trim()) {
    case 'TARIFF': return { text: `tariff ${formatTariff(text)}`, step: 'invoices' };
    case 'TARQTY': return { text: tail ? `quantity in ${tail}` : 'quantity', step: 'invoices' };
    case 'ARPART': return { text: `${PARTY[head] ?? 'party'}${tail ? ` ${tail}` : ''}`, step: 'invoices' };
    case 'COMDES': return { text: 'description', step: 'invoices' };
    case 'EIPINV': return { text: 'invoice reference', step: 'invoices' };
    case 'INVLIN': return { text: 'invoice line range', step: 'invoices' };
    case 'ADDCVD': return { text: `AD/CVD case ${text}`, step: 'invoices' };
    case 'LICNSE': return { text: `license ${tail || head}`, step: 'invoices' };
    case 'LINFEE': case 'HDRFEE': case 'FEETOT': return { text: `fee ${head}` };
    case 'BOLINB': return { text: `${BILL[head] ?? 'bill'}${tail ? ` ${tail}` : ''}`, step: 'manifest' };
    case 'CARMAN': return { text: 'manifest quantity', step: 'manifest' };
    case 'BNDDTL': return { text: 'bond', step: 'importer' };
    case 'SE15': return { text: 'bill of lading', step: 'manifest' };
    case 'SE16': case 'SE17': return { text: 'carrier and equipment', step: 'manifest' };
    case 'SE30': case 'SE50': {
      const party = RELEASE_PARTY[head];
      return { text: party?.name ?? 'party', step: party?.step };
    }
    case 'SE60': return { text: `tariff ${formatTariff(text.slice(0, 10))}`, step: 'invoices' };
    default: return { text: null };
  }
}

function locate(pointers: CbpConditionView['pointers'], payload?: ABIDocumentDraft): { where: string | null; step?: EntryStepId } {
  const all = pointers ?? [];
  const lineRef = all.find((p) => p.type === 'LINITM' || p.type === 'SE40');
  const lineNumber = lineRef ? parseInt(lineRef.text.slice(0, 3), 10) : NaN;
  const parts = all.filter((p) => p !== lineRef).map(part);
  const named = parts.map((p) => p.text).filter((t): t is string => !!t);
  if (Number.isInteger(lineNumber)) {
    const line = lineOf(payload, lineNumber);
    // The entry may have been edited since: only name the item when it still carries the tariff CBP named.
    const tariffs = all.filter((p) => p.type === 'TARIFF').map((p) => digits(p.text));
    const same = line && tariffs.every((t) => line.tariffs.includes(t));
    const item = same ? [line.invoiceNumber && `invoice ${line.invoiceNumber}`, `item ${line.itemNumber}`, line.sku].filter(Boolean).join(', ') : null;
    named.unshift(`line ${lineNumber}${item ? ` (${item})` : ''}`);
  }
  const text = named.join(', ');
  return {
    where: text ? text.charAt(0).toUpperCase() + text.slice(1) : null,
    step: lineRef ? 'invoices' : parts.find((p) => p.step)?.step,
  };
}

/**
 * The entry data CBP answered, or undefined when it was edited since: line
 * numbers may have moved, and naming the wrong item is worse than naming none.
 */
export function answeredPayload(doc: Pick<AbiDocument, 'payload' | 'rejectedPayload' | 'respondedAt' | 'updatedAt'>): ABIDocumentDraft | undefined {
  if (doc.rejectedPayload) return doc.rejectedPayload as ABIDocumentDraft;
  if (!doc.respondedAt || !doc.updatedAt) return undefined;
  // The answer itself is saved a moment after respondedAt is taken.
  const editedSince = Date.parse(doc.updatedAt) - Date.parse(doc.respondedAt) > 5_000;
  return editedSince ? undefined : (doc.payload as ABIDocumentDraft);
}

// ── What and what next ──────────────────────────────────────────────

export function explainCondition(c: CbpConditionView, payload?: ABIDocumentDraft): EntryIssue {
  const code = (c.code ?? '').trim();
  const operations = c.audience === 'operations';
  const { where, step } = locate(c.pointers, payload);
  const help = c.source === 'entry-summary' ? ENTRY_SUMMARY_HELP[code] : undefined;
  const release = c.source === 'cargo-release' ? RELEASE_IOR_NEXT[code] : undefined;
  // CBP does not release quota goods before their summary (19 CFR 142.13(b)(1)).
  const quota = c.source === 'cargo-release' && code === '214' ? 'These goods are under quota. File the release and summary together.' : undefined;
  const stepId = operations ? undefined : release ? 'importer' : help ? help.step : step;
  return {
    code,
    cbpText: (c.narrative ?? '').trim(),
    what: help?.what ?? c.guidance ?? (operations ? 'CBP refused the message itself. This is about our connection, not your data. MyCargoLens has been alerted.' : null),
    next: help?.next ?? release ?? quota ?? null,
    where,
    step: stepId ? STEP[stepId] : null,
    cbpExplanation: c.explanation?.trim() || null,
    blocking: c.blocking !== false,
    operations,
  };
}

// ── The stored error ────────────────────────────────────────────────

export type EntryError =
  | { kind: 'cbp'; summary: string | null; action: 'ADD' | 'REPLACE' | 'DELETE' | null; conditions: CbpConditionView[] }
  | { kind: 'text'; text: string };

/** Reads AbiDocument.lastError: CBP's rejection as stored JSON, or a plain sentence. */
export function parseEntryError(raw: string | null | undefined): EntryError | null {
  const text = raw?.trim();
  if (!text) return null;
  if (!/^[[{]/.test(text)) return { kind: 'text', text };
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed?.errors)) {
      const conditions = (parsed.errors as CbpConditionView[]).filter((c) => c && (c.code || c.narrative));
      return {
        kind: 'cbp',
        summary: typeof parsed.summary === 'string' ? parsed.summary : null,
        action: parsed.action ?? null,
        conditions: [...conditions.filter((c) => c.blocking !== false), ...conditions.filter((c) => c.blocking === false)],
      };
    }
  } catch { /* not JSON we wrote */ }
  return { kind: 'text', text: 'CBP rejected this entry without giving a reason we can read.' };
}

/** The stored error while it still stands: not once CBP cancelled the entry, or accepted the release it had refused. */
export function standingError(doc: Pick<AbiDocument, 'status' | 'lastError' | 'cargoReleaseStatus'>): EntryError | null {
  if (doc.status === 'CANCELLED') return null;
  const error = parseEntryError(doc.lastError);
  const staleRelease = error?.kind === 'cbp' && error.conditions.length > 0
    && error.conditions.every((c) => c.source === 'cargo-release') && doc.cargoReleaseStatus === 'ACCEPTED';
  return staleRelease ? null : error;
}

/** CBP's own system failed (code ZZZ) and it named no error in the entry. */
export function cbpSystemFailed(doc: Pick<AbiDocument, 'lastError'>): boolean {
  const error = parseEntryError(doc.lastError);
  const blocking = error?.kind === 'cbp' ? error.conditions.filter((c) => c.blocking !== false) : [];
  return blocking.length > 0 && blocking.every((c) => c.source === 'entry-summary' && c.code?.trim() === 'ZZZ');
}

/** CBP rejected a replacement, and may have deleted the version it accepted before (server: cbp/entryVerdicts.ts). */
export function replacementRejected(doc: Pick<AbiDocument, 'status' | 'cbpState' | 'pendingAction' | 'onFileUncertain'>): boolean {
  return !!doc.onFileUncertain && !doc.pendingAction && doc.cbpState === 'ON_FILE' && doc.status !== 'CANCELLED';
}
/** The status to show: never a plain "Accepted" after a rejected replacement, or "Draft" once its release has gone out. */
export const shownStatus = (doc: Parameters<typeof replacementRejected>[0] & Parameters<typeof releaseStatus>[0]): string =>
  (replacementRejected(doc) ? 'REPLACEMENT_REJECTED' : releaseStatus(doc) ?? doc.status);
