/**
 * A client's customs bonds, as the broker typed them: CBP's own record decides.
 * A continuous bond renews every year by itself and lasts until it is
 * terminated (19 CFR 113.27), so it has a termination date and no expiry.
 */
import type { ClientBond } from '@prisma/client';
import { z } from 'zod';
import { clientRecords, day, text, type Owner, type RecordFile } from './clientRecords.js';
import { asDay, daysBetween, today } from './powerDates.js';

/** CBP's activity codes a client of a broker can have a bond for. */
const ACTIVITIES = ['1', '1A', '2', '3', '4', '16'] as const;
const pick = <T extends [string, ...string[]]>(values: T, message: string) => z.enum(values, { errorMap: () => ({ message }) });
const compact = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, '').toUpperCase() : v);
const AMOUNT = 'Enter the amount in whole dollars, such as 50,000.';
const NO_NUMBER = "Choose one of the client's importer numbers.";

export const bondSchema = z.object({
  numberId: z.string({ required_error: NO_NUMBER, invalid_type_error: NO_NUMBER }).uuid(NO_NUMBER),
  type: pick(['CONTINUOUS', 'SINGLE'], 'Choose which kind it is.'),
  activity: pick([...ACTIVITIES], 'Choose what it is for.'),
  suretyCode: z.preprocess(compact, z.string({ required_error: 'Enter the surety code.', invalid_type_error: 'Enter the surety code.' }).regex(/^[A-Z0-9]{3}$/, 'Surety codes are 3 characters.')),
  bondNumber: z.preprocess((v) => compact(v) || null, z.string().regex(/^[A-Z0-9-]{1,35}$/, 'Use only letters, digits and dashes.').nullable()),
  // A comma in the wrong place is a typing mistake, not a smaller amount.
  amount: z.preprocess((v) => String(compact(v) ?? ''), z.string().regex(/^\$?(\d{1,3}(,\d{3})+|\d+)(\.00)?$/, AMOUNT))
    .transform((v) => Number(v.replace(/[$,]/g, '')))
    .refine((n) => n >= 100, 'A customs bond is for $100 or more.').refine((n) => n < 1_000_000_000, 'Check the amount.'),
  effectiveOn: day('Enter the date it took effect.').refine((d) => d.getUTCFullYear() >= 1950 && daysBetween(today(), d) <= 730, 'Check the year.'),
  terminatedOn: z.preprocess((v) => v || null, day('Enter a date.').nullable()),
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

export const bonds = clientRecords<ClientBond, BondInput, ReturnType<typeof view>>({
  entity: 'bond', table: 'client_bonds', one: 'bond', many: 'bonds', what: 'Bond',
  rows: (db) => db.clientBond as never,
  newestFirst: [{ effectiveOn: 'desc' }, { createdAt: 'desc' }],
  arrange: (shown) => shown.sort((a, b) => ORDER[a.status] - ORDER[b.status]),
  view,
  facts: (b) => ({ type: b.type, activity: b.activity, suretyCode: b.suretyCode, amount: b.amount, effectiveOn: asDay(b.effectiveOn), terminatedOn: b.terminatedOn && asDay(b.terminatedOn) }),
  async refuse(db, clientId, { numberId }) {
    if (await db.clientImporterNumber.findFirst({ where: { id: numberId, clientId }, select: { id: true } })) return null;
    return { httpStatus: 422, body: { error: NO_NUMBER, code: 'INVALID', issues: [{ field: 'bond.numberId', message: NO_NUMBER }] } };
  },
});
