/** What a release sent before its summary (cargo_releases) means for sending anything else about the entry. */
import type { Prisma } from '@prisma/client';
import { prisma } from '../../config/database.js';
import type { AbiDocumentBody } from '../abi/types.js';
import { ANSWERED_AFTER_ALL } from './airAmsVerdicts.js';
import { changesReleaseKey, leavesReleaseKey } from './releaseDifferences.js';
import { locksEntry, summaryAfter, type ReleaseState } from './releaseLifecycle.js';

type Db = Prisma.TransactionClient;

/**
 * Sends CBP took, or may have taken, whatever our records made of them since:
 * one we took for never sent or not received can be answered after all. Only
 * for a record with nothing waiting: a send of it that still says SENT is then
 * one we no longer count on. Not one that CBP cancelled since.
 */
const taken = (where: Prisma.CbpTransmissionWhereInput, db: Db) => db.cbpTransmission.count({
  where: {
    ...where,
    OR: [
      { status: { in: ['SENT', 'ACCEPTED', 'CONDITIONAL', 'UNKNOWN'] } },
      { inbound: { some: { application: { in: ['SX', 'AX'] }, parsed: { path: ['verdict'], equals: 'ACCEPTED' } } } },
      { inbound: { some: { application: { in: ['SO', 'UC'] } } } },
      { status: 'NOT_RECEIVED', inbound: { some: { application: { in: ['SX', 'AX'] }, NOT: { parsed: { path: ['verdict'], equals: 'REJECTED' } } } } },
      // Answered under our tag, in a message that could not be placed.
      { status: 'NOT_RECEIVED', lastError: ANSWERED_AFTER_ALL, inbound: { none: { application: { in: ['SX', 'AX'] }, parsed: { path: ['verdict'], equals: 'REJECTED' } } } },
    ],
    NOT: { inbound: { some: { application: 'SO', parsed: { path: ['notices'], array_contains: [{ code: '23' }] } } } },
  },
});

/** CBP took a send of this release that nothing on it shows: the entry was filed together since, or the notice was unclear. */
export const cbpTookRelease = async (releaseId: string, db: Db = prisma): Promise<boolean> =>
  (await taken({ entityType: 'cargo_release', entityId: releaseId }, db)) > 0;

/** The same for a summary, under whatever number it went: a release of its own would be a second one for the same goods. */
export const cbpTookSummary = async (abiDocumentId: string, db: Db = prisma): Promise<boolean> =>
  (await taken({ entityType: 'abi_document', entityId: abiDocumentId }, db)) > 0;
export const SUMMARY_TAKEN = 'CBP answered an earlier send of this entry together with its release, so it may have the release already. A separate one cannot go. Contact MyCargoLens support.';
export const TAKEN_AFTER_ALL = 'CBP has, or may have, a separate release of this entry that our records do not show. Nothing more can be sent until MyCargoLens support has checked it. Contact us.';

const TWO_NUMBERS = 'CBP has a release of this entry, and has or may have another one under a different entry number. Nothing more can be sent until MyCargoLens support has checked it. Contact us.';

export type BeforeSummary =
  /** `released`: the entry's data as CBP accepted it in a release of its own; the summary then must not ask for release again. */
  | { ok: true; released: AbiDocumentBody | null }
  | { ok: false; reason: string };

/** What a release sent before it means for this summary. */
export async function releaseBefore(abiDocumentId: string, db: Db = prisma): Promise<BeforeSummary> {
  const release = await db.cargoRelease.findUnique({ where: { abiDocumentId } });
  if (!release) return { ok: true, released: null };
  // Certified, it would ask CBP for the same release twice.
  if (release.cbpState === 'NOT_ON_FILE' && !release.pendingAction && await cbpTookRelease(release.id, db)) return { ok: false, reason: TAKEN_AFTER_ALL };
  if (release.cbpState === 'ON_FILE' && (await taken({ entityType: 'cargo_release', entityId: release.id, entryNumber: { not: release.entryNumber } }, db)) > 0) return { ok: false, reason: TWO_NUMBERS };
  const after = summaryAfter(release as ReleaseState);
  if (!after.ok) return after;
  if (!after.certify) return { ok: true, released: (release.acceptedVersion as { payload?: unknown } | null)?.payload as AbiDocumentBody ?? {} as AbiDocumentBody };
  return { ok: true, released: null };
}

/** The same for the CustomsCity route, which always asks for release. */
export async function heldByRelease(abiDocumentId: string, db: Db = prisma): Promise<string | null> {
  const before = await releaseBefore(abiDocumentId, db);
  if (!before.ok) return before.reason;
  return before.released ? 'CBP already has the release of this entry, and the legacy filing route cannot send a summary on its own. Contact MyCargoLens support.' : null;
}
export const releaseFirst = (error: string) => ({ httpStatus: 409, body: { error, code: 'RELEASE_FIRST' } });

/**
 * Whether an edit moves the entry away from what CBP knows its release by,
 * while it has or may have it. Going back to that is always possible: after a
 * rejection the entry may have been changed, and then CBP had it after all. In
 * the edit's own transaction, with the entry locked.
 */
export async function editBreaksRelease(db: Db, abiDocumentId: string, was: unknown, now: unknown): Promise<boolean> {
  if (!changesReleaseKey(was as AbiDocumentBody, now as AbiDocumentBody)) return false;
  const release = await db.cargoRelease.findUnique({ where: { abiDocumentId } });
  if (!release || !locksEntry(release as ReleaseState)) return false;
  const waiting = release.pendingAction && release.lastTransmissionId
    ? await db.cbpTransmission.findUnique({ where: { id: release.lastTransmissionId }, select: { payloadSnapshot: true } }) : null;
  const { payload } = ((waiting ? waiting.payloadSnapshot : release.acceptedVersion) ?? {}) as { payload?: AbiDocumentBody };
  return leavesReleaseKey(payload, was as AbiDocumentBody, now as AbiDocumentBody);
}
export const RELEASE_LOCKED = {
  error: 'Not saved. CBP has, or may have, a release under this entry number, so the entry number, entry type and port of entry cannot be changed now.',
  code: 'RELEASE_LOCKED',
};
