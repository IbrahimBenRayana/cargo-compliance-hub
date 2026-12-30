/** What a release sent before its summary (cargo_releases) means for sending anything else about the entry. */
import type { Prisma } from '@prisma/client';
import { prisma } from '../../config/database.js';
import { summaryAfter, type ReleaseState } from './releaseLifecycle.js';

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

/** Why the summary cannot go, or null. Certified, it would ask CBP for the same release twice. */
export async function heldByRelease(abiDocumentId: string, db: Db = prisma): Promise<string | null> {
  const release = await db.cargoRelease.findUnique({ where: { abiDocumentId } });
  if (!release) return null;
  const after = summaryAfter(release as ReleaseState);
  if (!after.ok) return after.reason;
  if (!after.certify) return 'CBP already has the release of this entry. Sending its summary on its own is not available yet.';
  return (await cbpTookRelease(release.id, db)) ? TAKEN_AFTER_ALL : null;
}
export const releaseFirst = (error: string) => ({ httpStatus: 409, body: { error, code: 'RELEASE_FIRST' } });
