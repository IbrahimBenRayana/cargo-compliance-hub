/**
 * A client's powers of attorney and their files. Nothing is ever erased: a
 * broker must keep them until revoked, and for years after (19 CFR 111.23(b)).
 * Nothing here tells CBP anything.
 */
import type { ClientPowerOfAttorney } from '@prisma/client';
import { z } from 'zod';
import { clientRecords, day, pastDay, text, type Owner, type RecordFile } from './clientRecords.js';
import type { Actor, Answer } from './clients.js';
import { fiveYearsOn } from '../documents/keepUntil.js';
import { asDay, lastDay, statusOf } from './powerDates.js';

export const powerSchema = z.object({
  kind: z.enum(['GENERAL', 'LIMITED'], { errorMap: () => ({ message: 'Choose what it covers.' }) }),
  scope: text(500),
  signerName: z.string().trim().min(1, 'Enter who signed it.').max(255),
  signerTitle: text(255),
  signedOn: pastDay('Enter the date it was signed.').refine((d) => d.getUTCFullYear() >= 1950, 'Check the year.'),
  expiresOn: z.preprocess((v) => v || null, day('Enter a date.').nullable()),
}).superRefine((p, ctx) => {
  if (p.expiresOn && p.expiresOn < p.signedOn) ctx.addIssue({ code: 'custom', path: ['expiresOn'], message: 'This is before it was signed.' });
  if (p.kind === 'LIMITED' && !p.scope) ctx.addIssue({ code: 'custom', path: ['scope'], message: 'Say what it covers.' });
}).transform((p) => ({ ...p, scope: p.kind === 'LIMITED' ? p.scope : null }));
export type PowerInput = z.output<typeof powerSchema>;

export const revokeSchema = z.object({ version: z.number().int(), revokedOn: pastDay('Enter the date it was revoked.'), note: text(500) });

const REVOKED: Answer = { httpStatus: 409, body: { error: 'This power of attorney was revoked, so it can no longer be changed.', code: 'REVOKED' } };
const ORDER = { valid: 0, ending: 0, unsure: 1, expired: 2, revoked: 2 };

function view(p: ClientPowerOfAttorney, { legalForm }: Owner, files: RecordFile[]) {
  const last = lastDay(p, legalForm);
  return {
    id: p.id, version: p.version, kind: p.kind, scope: p.scope, signerName: p.signerName, signerTitle: p.signerTitle,
    signedOn: asDay(p.signedOn), expiresOn: p.expiresOn && asDay(p.expiresOn), revokedOn: p.revokedOn && asDay(p.revokedOn), revokedNote: p.revokedNote,
    status: statusOf(p, legalForm), keepUntil: p.revokedOn && asDay(fiveYearsOn(p.revokedOn)), lastDay: last && asDay(last.on), twoYearLimit: !!last?.twoYearLimit,
    files: files.map((f) => ({ id: f.id, fileName: f.fileName, size: f.fileSizeBytes, revocation: f.documentType === 'poa_revocation' })),
  };
}

export const powers = clientRecords<ClientPowerOfAttorney, PowerInput, ReturnType<typeof view>>({
  entity: 'power_of_attorney', table: 'client_powers_of_attorney', one: 'power', many: 'powers', what: 'Power of attorney',
  rows: (db) => db.clientPowerOfAttorney as never,
  newestFirst: [{ signedOn: 'desc' }, { createdAt: 'desc' }],
  arrange: (shown) => shown.sort((a, b) => ORDER[a.status] - ORDER[b.status]),
  view,
  facts: (p) => ({ signedOn: asDay(p.signedOn), expiresOn: p.expiresOn && asDay(p.expiresOn) }),
  closed: (p) => (p.revokedOn ? REVOKED : null),
  documentType: (p, file) => (p.revokedOn && file.revocation ? 'poa_revocation' : 'power_of_attorney'),
});

export const revokePower = (actor: Actor, clientId: string, id: string, { version, revokedOn, note }: z.output<typeof revokeSchema>) =>
  powers.change(actor, clientId, id, version, 'revoked', (p) => {
    if (p.revokedOn && asDay(p.revokedOn) === asDay(revokedOn) && p.revokedNote === note) return { same: true };
    const early = 'This is before it was signed.';
    if (revokedOn < p.signedOn) return { refuse: { httpStatus: 422, body: { error: early, code: 'INVALID', issues: [{ field: 'revokedOn', message: early }] } } };
    return { data: { revokedOn, revokedNote: note }, facts: { revokedOn: asDay(revokedOn) } };
  });
