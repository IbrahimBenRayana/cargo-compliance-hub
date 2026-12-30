/** What a release sent before its summary (cargo_releases) means for sending anything else about the entry. */
import type { Prisma } from '@prisma/client';
import { prisma } from '../../config/database.js';
import type { AbiDocumentBody } from '../abi/types.js';
import { changesReleaseKey } from './releaseDifferences.js';
import { locksEntry, summaryAfter, type ReleaseState } from './releaseLifecycle.js';

type Db = Prisma.TransactionClient;

/**
 * CBP accepted a send of this release, whatever our record says of it: one we
 * took for never sent or not received can be answered after all. Our staff are
 * told (unanswered.ts); until they settle it, nothing more may go.
 */
export async function cbpTookRelease(releaseId: string, db: Db = prisma): Promise<boolean> {
  const accepted = { application: 'SX', parsed: { path: ['verdict'], equals: 'ACCEPTED' } };
  return (await db.cbpTransmission.count({
    where: { entityType: 'cargo_release', entityId: releaseId, OR: [{ status: 'ACCEPTED' }, { inbound: { some: accepted } }] },
  })) > 0;
}
export const TAKEN_AFTER_ALL = 'CBP accepted this release, though we had recorded otherwise. Nothing more can be sent until MyCargoLens support has checked it. Contact us.';

export type BeforeSummary =
  /** `released`: the entry's data as CBP accepted it in a release of its own; the summary then must not ask for release again. */
  | { ok: true; released: AbiDocumentBody | null }
  | { ok: false; reason: string };

/** What a release sent before it means for this summary. `adding`: CBP has no summary yet. */
export async function releaseBefore(abiDocumentId: string, adding: boolean, db: Db = prisma): Promise<BeforeSummary> {
  const release = await db.cargoRelease.findUnique({ where: { abiDocumentId } });
  if (!release) return { ok: true, released: null };
  const after = summaryAfter(release as ReleaseState);
  if (!after.ok) return after;
  if (!after.certify) return { ok: true, released: (release.acceptedVersion as { payload?: unknown } | null)?.payload as AbiDocumentBody ?? {} as AbiDocumentBody };
  // Certified, it would ask CBP for the same release twice.
  if (adding && await cbpTookRelease(release.id, db)) return { ok: false, reason: TAKEN_AFTER_ALL };
  return { ok: true, released: null };
}

/** The same for the CustomsCity route, which always asks for release. */
export async function heldByRelease(abiDocumentId: string, db: Db = prisma): Promise<string | null> {
  const before = await releaseBefore(abiDocumentId, true, db);
  if (!before.ok) return before.reason;
  return before.released ? 'CBP already has the release of this entry, and the legacy filing route cannot send a summary on its own. Contact MyCargoLens support.' : null;
}
export const releaseFirst = (error: string) => ({ httpStatus: 409, body: { error, code: 'RELEASE_FIRST' } });

/** Whether an edit changes what CBP knows the release by, while it has or may have it. In the edit's own transaction, with the entry locked. */
export async function editBreaksRelease(db: Db, abiDocumentId: string, was: unknown, now: unknown): Promise<boolean> {
  return changesReleaseKey(was as AbiDocumentBody, now as AbiDocumentBody)
    && locksEntry(await db.cargoRelease.findUnique({ where: { abiDocumentId } }) as ReleaseState | null);
}
export const RELEASE_LOCKED = {
  error: 'Not saved. CBP has, or may have, a release under this entry number, so the entry number, entry type and port of entry cannot be changed now.',
  code: 'RELEASE_LOCKED',
};
