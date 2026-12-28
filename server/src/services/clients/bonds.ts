/**
 * A client's customs bonds, as the broker typed them: CBP's own record decides.
 * A continuous bond renews every year by itself and lasts until it is
 * terminated (19 CFR 113.27), so it has a termination date and no expiry.
 */
import type { ClientBond } from '@prisma/client';
import { z } from 'zod';
import { clientRecords, day, text, type Db, type Owner, type RecordFile } from './clientRecords.js';
import { maskNumber, type Answer } from './clients.js';
import { asDay, daysBetween, today } from './powerDates.js';

/** CBP's activity codes a client of a broker can have a bond for. */
const ACTIVITIES = ['1', '1A', '2', '3', '3A', '4', '16'] as const;
const pick = <T extends [string, ...string[]]>(values: T, message: string) => z.enum(values, { errorMap: () => ({ message }) });
const compact = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, '').toUpperCase() : v);
const AMOUNT = 'Enter the amount in whole dollars, such as 50,000.';
const NO_NUMBER = "Choose one of the client's importer numbers.";

export const bondSchema = z.object({
  // Null only for one whose number was taken off the client: refuse() below.
  numberId: z.string({ required_error: NO_NUMBER, invalid_type_error: NO_NUMBER }).uuid(NO_NUMBER).nullable(),
  type: pick(['CONTINUOUS', 'SINGLE'], 'Choose which kind it is.'),
  activity: pick([...ACTIVITIES], 'Choose what it is for.'),
  suretyCode: z.preprocess(compact, z.string({ required_error: 'Enter the surety code.', invalid_type_error: 'Enter the surety code.' }).regex(/^[A-Z0-9]{3}$/, 'Surety codes are 3 characters.')),
  bondNumber: z.preprocess((v) => compact(v) || null, z.string().max(35, 'Use 35 characters or fewer.').regex(/^[A-Z0-9-]+$/, 'Use only letters, digits and dashes.').nullable()),
  // A comma or a space in the wrong place is a typing mistake, not another amount.
  amount: z.preprocess((v) => String(v ?? '').trim(), z.string().regex(/^\$? ?([1-9]\d{0,2}(,\d{3})+|[1-9]\d*)(\.00)?$/, AMOUNT))
    .transform((v) => Number(v.replace(/[$, ]/g, '')))
    .refine((n) => n >= 100, 'A customs bond is for $100 or more.').refine((n) => n < 1_000_000_000, 'Check the amount.'),
  effectiveOn: day('Enter the date it took effect.').refine((d) => d.getUTCFullYear() >= 1950 && daysBetween(today(), d) <= 730, 'Check the year.'),
  terminatedOn: z.preprocess((v) => v || null, day('Enter a date.').refine((d) => daysBetween(today(), d) <= 730, 'Check the year.').nullable()),
  usedFor: text(255),
}).superRefine((b, ctx) => {
  if (b.type === 'CONTINUOUS' && b.terminatedOn && b.terminatedOn < b.effectiveOn) ctx.addIssue({ code: 'custom', path: ['terminatedOn'], message: 'This is before it took effect.' });
}).transform((b) => ({ ...b, terminatedOn: b.type === 'CONTINUOUS' ? b.terminatedOn : null, usedFor: b.type === 'SINGLE' ? b.usedFor : null }));
export type BondInput = z.output<typeof bondSchema>;

type Status = 'active' | 'ending' | 'upcoming' | 'single' | 'ended';
export function bondStatus({ type, effectiveOn, terminatedOn }: Pick<ClientBond, 'type' | 'effectiveOn' | 'terminatedOn'>, on = today()): Status {
  if (type === 'SINGLE') return 'single';
  if (terminatedOn && terminatedOn < on) return 'ended';
  if (effectiveOn > on) return 'upcoming';
  return terminatedOn ? 'ending' : 'active';
}

const ORDER: Record<Status, number> = { active: 0, ending: 0, upcoming: 1, single: 2, ended: 3 };

function view(b: ClientBond, _client: Owner, files: RecordFile[]) {
  return {
    id: b.id, version: b.version, numberId: b.numberId, type: b.type, activity: b.activity, suretyCode: b.suretyCode, bondNumber: b.bondNumber, amount: b.amount,
    effectiveOn: asDay(b.effectiveOn), terminatedOn: b.terminatedOn && asDay(b.terminatedOn), usedFor: b.usedFor, status: bondStatus(b),
    files: files.map((f) => ({ id: f.id, fileName: f.fileName, size: f.fileSizeBytes })),
  };
}

const refused = (message: string): Answer => ({ httpStatus: 422, body: { error: message, code: 'INVALID', issues: [{ field: 'bond.numberId', message }] } });
/** By its last four digits. */
async function numberOf(db: Db, id: string | null) {
  const row = id && await db.clientImporterNumber.findUnique({ where: { id }, select: { number: true } });
  return row ? maskNumber(row.number) : null;
}

export const bonds = clientRecords<ClientBond, BondInput, ReturnType<typeof view>>({
  entity: 'bond', table: 'client_bonds', one: 'bond', many: 'bonds', what: 'Bond',
  rows: (db) => db.clientBond as never,
  newestFirst: [{ effectiveOn: 'desc' }, { createdAt: 'desc' }],
  arrange: (shown) => shown.sort((a, b) => ORDER[a.status] - ORDER[b.status]),
  view,
  facts: async (b, db) => ({ importerNumber: await numberOf(db, b.numberId), type: b.type, activity: b.activity, suretyCode: b.suretyCode, amount: b.amount, effectiveOn: asDay(b.effectiveOn), terminatedOn: b.terminatedOn && asDay(b.terminatedOn) }),
  async refuse(db, clientId, { numberId }, before) {
    // It can still be corrected and ended when nobody knows which number to choose.
    if (numberId === null) return before && before.numberId === null ? null : refused(NO_NUMBER);
    if (await db.clientImporterNumber.findFirst({ where: { id: numberId, clientId }, select: { id: true } })) return null;
    return refused('This number is not on the client any more. Reload the page and choose another.');
  },
});
