/**
 * Whether a client is a U.S. importer of record, as the broker found it. From
 * January 5, 2027 a broker must look at its client's records before it says so
 * to CBP, and keep them for five years from the day of the check (19 CFR
 * 110.2, 111.23(b), 111.29(a)(2)). We keep what the broker says it found:
 * nothing here decides whether a client qualifies, or tells CBP anything.
 */
import type { ClientImporterCheck } from '@prisma/client';
import { z } from 'zod';
import { clientRecords, day, pastDay, text, type Owner, type RecordFile } from './clientRecords.js';
import { asDay, today } from './powerDates.js';

/** The kinds of records CBP names for this check, in the rule and in its November 2026 guide. */
export const RECORDS = ['IDENTITY', 'FORMATION', 'OWNERSHIP', 'FINANCIAL', 'BANK', 'PROPERTY', 'ADDRESS', 'PURCHASES', 'OTHER'] as const;
const PICK_RECORDS = 'Choose what you looked at.';
const pick = <T extends [string, ...string[]]>(values: T, message: string) => z.enum(values, { errorMap: () => ({ message }) });

const isBasis = (v: unknown): v is 'INDIVIDUAL' | 'OWNERSHIP' | 'PROPERTY' => v === 'INDIVIDUAL' || v === 'OWNERSHIP' || v === 'PROPERTY';
const blank = (v: unknown) => typeof v !== 'string' || !v.trim();

/** What the answer asks for besides. On its own, so everything that is missing is said at once. */
const goesWith = z.object({ result: z.unknown(), basis: z.unknown(), records: z.unknown(), otherRecords: z.unknown(), note: z.unknown() }).superRefine((c, ctx) => {
  const missing = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
  const records = Array.isArray(c.records) ? c.records : null;
  if (c.result !== 'NOT_PROVEN') {
    if (c.result === 'QUALIFIES' && !isBasis(c.basis)) missing('basis', 'Choose how it qualifies.');
    if (records?.length === 0) missing('records', PICK_RECORDS);
  } else if (blank(c.note)) missing('note', 'Say why not, or what is missing.');
  if (records?.includes('OTHER') && blank(c.otherRecords)) missing('otherRecords', 'Say what else you looked at.');
}).transform(() => ({}));

export const checkSchema = z.object({
  checkedOn: pastDay('Enter the date of the check.').refine((d) => d.getUTCFullYear() >= 2000, 'Check the year.'),
  checkedBy: z.string().trim().min(1, 'Enter who checked it.').max(255, 'Use 255 characters or fewer.'),
  result: pick(['QUALIFIES', 'NOT_PROVEN'], 'Choose what you found.'),
  basis: z.unknown().transform((v) => (isBasis(v) ? v : null)),
  records: z.array(pick([...RECORDS], PICK_RECORDS), { required_error: PICK_RECORDS, invalid_type_error: PICK_RECORDS }).max(50).transform((chosen) => RECORDS.filter((r) => chosen.includes(r))),
  otherRecords: text(500),
  note: text(2000),
  nextCheckOn: z.preprocess((v) => v || null, day('Enter a date.').nullable()),
}).superRefine((c, ctx) => {
  if (c.nextCheckOn && c.nextCheckOn <= c.checkedOn) ctx.addIssue({ code: 'custom', path: ['nextCheckOn'], message: 'This is not after the check.' });
}).transform((c) => ({
  ...c, basis: c.result === 'QUALIFIES' ? c.basis : null, otherRecords: c.records.includes('OTHER') ? c.otherRecords : null,
})).and(goesWith);
export type CheckInput = z.output<typeof checkSchema>;

function fiveYearsOn(d: Date) {
  const then = new Date(d);
  // February 29 becomes March 1: never a day short.
  then.setUTCFullYear(d.getUTCFullYear() + 5);
  return then;
}

function view(c: ClientImporterCheck, _client: Owner, files: RecordFile[]) {
  const due = !!c.nextCheckOn && c.nextCheckOn <= today();
  return {
    id: c.id, version: c.version, checkedOn: asDay(c.checkedOn), checkedBy: c.checkedBy, result: c.result, basis: c.basis, records: c.records, otherRecords: c.otherRecords, note: c.note,
    nextCheckOn: c.nextCheckOn && asDay(c.nextCheckOn), keepUntil: asDay(fiveYearsOn(c.checkedOn)), correctedOn: c.version > 1 ? asDay(today(c.updatedAt)) : null,
    status: c.result !== 'QUALIFIES' ? 'not_proven' : due ? 'due' : 'qualifies',
    files: files.map((f) => ({ id: f.id, fileName: f.fileName, size: f.fileSizeBytes })),
  };
}

export const importerChecks = clientRecords<ClientImporterCheck, CheckInput, ReturnType<typeof view>>({
  entity: 'importer_check', table: 'client_importer_checks', one: 'check', many: 'checks', what: 'Check',
  rows: (db) => db.clientImporterCheck as never,
  newestFirst: [{ checkedOn: 'desc' }, { createdAt: 'desc' }],
  view,
  facts: (c) => ({ checkedOn: asDay(c.checkedOn), checkedBy: c.checkedBy, result: c.result, basis: c.basis, records: c.records }),
});
