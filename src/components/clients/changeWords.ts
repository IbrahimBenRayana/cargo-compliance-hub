/** What an entry in a client's history says, in words. The keys are the server's names. */
import { formatDay } from '@/lib/calendarDay';
import type { ClientChange } from '@/types/client';
import { ACTIVITIES, dollars } from './bondWords';
import { BASES, RECORDS } from './importerCheckWords';

export const RECORD_WORDS = { power_of_attorney: 'Power of attorney', importer_check: 'Importer check', bond: 'Customs bond', supplier: 'Supplier' };
const CLIENT_TITLES: Record<string, string> = { created: 'Client added', updated: 'Client details changed', archived: 'Client archived', restored: 'Client restored' };
const DONE: Record<string, string> = {
  added: 'added', updated: 'changed', removed: 'removed', revoked: 'marked as revoked', file_added: 'file added', file_removed: 'file removed', file_downloaded: 'file downloaded',
  number_corrected: 'importer number corrected', number_removed: 'importer number taken off',
};
const FIELDS: Record<string, string> = {
  name: 'Name', legalForm: 'Legal form', address1: 'Street address', address2: 'Address line 2', address: 'Address', city: 'City', state: 'State or province', postalCode: 'Postal code', country: 'Country',
  notes: 'Notes', numbers: 'Importer numbers', contacts: 'Contacts', nonResident: 'Not established in the United States', residentAgent: 'Resident agent', paymentType: 'Duty payment', payerUnitNumber: 'Payer unit number',
  form5106OnFile: 'CBP Form 5106 on file', form5106Date: 'Form 5106 date',
  kind: 'Kind', scope: 'What it covers', signerName: 'Signed by', signerTitle: 'Title of the signer', signedOn: 'Signed on', expiresOn: 'Last day',
  checkedOn: 'Checked on', checkedBy: 'Checked by', result: 'Result', basis: 'Reason', records: 'What was looked at', otherRecords: 'Other records', note: 'Note', nextCheckOn: 'Next check',
  numberId: 'Importer number', type: 'Type', activity: 'What it is for', suretyCode: 'Surety code', bondNumber: 'Bond number', amount: 'Amount', effectiveOn: 'Start', terminatedOn: 'End', usedFor: 'Used for',
  importerNumber: 'Importer number', mid: 'Manufacturer ID',
};
const VALUES: Record<string, Record<string, string>> = {
  kind: { GENERAL: 'General', LIMITED: 'Limited' },
  result: { QUALIFIES: 'It qualifies', NOT_PROVEN: 'Not proven' },
  basis: Object.fromEntries(Object.entries(BASES).map(([k, v]) => [k, v.label])),
  records: Object.fromEntries(Object.entries(RECORDS).map(([k, v]) => [k, v.short])),
  type: { CONTINUOUS: 'Continuous', SINGLE: 'Single transaction' },
  activity: ACTIVITIES,
};

/** A field added later without a word here still reads: "someField" is "Some field". */
const fieldWord = (f: string) => FIELDS[f] ?? f.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase()).replace(/(?<=.)[A-Z]/g, (c) => c.toLowerCase());
function valueWord(field: string, v: unknown): string {
  if (Array.isArray(v)) return v.map((x) => valueWord(field, x)).join(', ') || 'empty';
  if (v === null || v === undefined || v === '') return 'empty';
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  if (field === 'amount' && typeof v === 'number') return dollars(v);
  if (typeof v === 'string' && /^\d{4}-\d\d-\d\d(T|$)/.test(v)) return formatDay(v);
  return VALUES[field]?.[String(v)] ?? String(v);
}

/** Which record it was, as far as the entry knows. */
function which(entity: string, d: ClientChange['details']): string | undefined {
  const day = (v: unknown) => (typeof v === 'string' ? formatDay(v) : undefined);
  if (typeof d.fileName === 'string') return d.fileName;
  if (entity === 'supplier' && typeof d.name === 'string') return d.name;
  if (entity === 'power_of_attorney' && d.signedOn) return `Signed ${day(d.signedOn)}`;
  if (entity === 'power_of_attorney' && d.revokedOn) return `Revoked on ${day(d.revokedOn)}`;
  if (entity === 'importer_check' && d.checkedOn) return `Checked on ${day(d.checkedOn)}, ${valueWord('result', d.result).toLowerCase()}`;
  if (entity === 'bond' && typeof d.amount === 'number') return `${dollars(d.amount)}, surety ${d.suretyCode}${d.importerNumber ? `, for ${d.importerNumber}` : ''}`;
  return undefined;
}

export function changeWords({ action, details: d }: ClientChange): { title: string; lines: string[] } {
  const [entity, done] = action.split('.');
  if (entity === 'audit_pack') return { title: 'Audit pack downloaded', lines: [] };
  const lines: string[] = [];
  if (entity === 'client') {
    const list = (v: unknown) => (Array.isArray(v) ? v.join(', ') : '');
    if (d.changed?.length) lines.push(d.changed.map(fieldWord).join(', '));
    if (d.numbersAdded) lines.push(`Importer number added: ${list(d.numbersAdded)}`);
    if (d.numbersRemoved) lines.push(`Importer number removed: ${list(d.numbersRemoved)}`);
    return { title: CLIENT_TITLES[done] ?? fieldWord(done), lines };
  }
  const record = RECORD_WORDS[entity as keyof typeof RECORD_WORDS] ?? fieldWord(entity);
  const about = which(entity, d);
  if (about) lines.push(about);
  // The number's row means nothing to a reader; which number it is now is said above.
  for (const f of d.changed ?? []) lines.push(d.was && f in d.was && f !== 'numberId' ? `${fieldWord(f)}: was ${valueWord(f, d.was[f])}` : fieldWord(f));
  if (!d.changed && d.was?.importerNumber) lines.push(`Was ${d.was.importerNumber}${d.importerNumber ? `, now ${d.importerNumber}` : ''}`);
  const what = DONE[done] ?? done.replace(/_/g, ' ');
  return { title: /^(file|number)_/.test(done) ? `${record}: ${what}` : `${record} ${what}`, lines };
}
