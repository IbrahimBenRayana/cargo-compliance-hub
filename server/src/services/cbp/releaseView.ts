/** A release sent before its summary, as the entry pages show it. The rules stay here; the screens only read the answers. */
import type { Prisma } from '@prisma/client';
import type { AbiDocumentBody } from '../abi/types.js';
import { canGiveUp, isLive, locksEntry, shownStatus, type ReleaseState } from './releaseLifecycle.js';
import { workingDaysLeft } from './summaryDue.js';

export const RELEASE_FIELDS = {
  id: true, status: true, cbpState: true, pendingAction: true, entryNumber: true, lastError: true,
  acceptedAt: true, givenUpAt: true, releaseDate: true, summaryDue: true, acceptedVersion: true,
} satisfies Prisma.CargoReleaseSelect;

type Row = Prisma.CargoReleaseGetPayload<{ select: typeof RELEASE_FIELDS }>;

export function releaseView(row: Row | null, now = new Date()) {
  if (!row) return null;
  const r = row as Row & ReleaseState;
  const { acceptedVersion, ...shown } = row;
  const held = (acceptedVersion as { payload?: Partial<AbiDocumentBody> } | null)?.payload;
  return {
    ...shown,
    status: shownStatus(r),
    /** The entry is on the release-first path. */
    live: isLive(r),
    /** Number, type and port cannot change now. */
    locksEntry: locksEntry(r),
    /** What CBP accepted it with: an entry changed since can only go back to that. */
    entryType: held?.entryType ?? null,
    portOfEntry: held?.location?.portOfEntry ?? null,
    canGiveUp: canGiveUp(r),
    /** Working days until the summary is due; negative once late. */
    summaryDaysLeft: row.summaryDue ? workingDaysLeft(row.summaryDue, now) : null,
  };
}
