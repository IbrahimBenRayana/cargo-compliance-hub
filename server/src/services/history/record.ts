/**
 * The history of who did what (docs/specs/activity-history.md). Written in the
 * transaction of the change: without its row the change does not happen. The
 * database adds the time and the person's name, and refuses to change a row.
 */
import type { Prisma } from '@prisma/client';
import { prisma } from '../../config/database.js';
import type { ApiRequest } from '../../middleware/apiKeyAuth.js';
import type { AuthRequest } from '../../middleware/auth.js';
import logger from '../../config/logger.js';
import { getRequestMeta } from '../auditLog.js';
import { masked } from '../clients/clientRecords.js';
import type { Change } from './changes.js';

/** STAFF: our own people, on the pages only they have. SYSTEM: nobody asked for it, or CBP answered. */
export interface HistoryActor {
  orgId: string;
  /** With a key: whoever made the key. */
  userId: string | null;
  via: 'APP' | 'API' | 'STAFF' | 'SYSTEM';
  apiKeyId?: string;
  ipAddress?: string;
  userAgent?: string;
}

export const actorOf = (req: AuthRequest): Person => ({ orgId: req.user!.orgId, userId: req.user!.id, via: 'APP', ...getRequestMeta(req) });
/** One of our own people, on another company. */
export const staffActorOf = (req: AuthRequest, orgId: string): Person => ({ ...actorOf(req), orgId, via: 'STAFF' });
export const keyActorOf = (req: ApiRequest): Person => ({ orgId: req.apiContext!.orgId, userId: req.apiContext!.actorUserId, via: 'API', apiKeyId: req.apiContext!.keyId, ...getRequestMeta(req) });
export const systemActor = (orgId: string): HistoryActor => ({ orgId, userId: null, via: 'SYSTEM' });

/** Somebody signed in, or a key somebody made. */
export type Person = HistoryActor & { userId: string };

export interface HistoryEvent {
  action: string;
  entityType: string;
  entityId: string | null;
  /** Never a password or a key, nor an importer number without its dashes: only with them it is recognised, and shortened. */
  details?: Prisma.InputJsonObject;
  changes?: { list: Change[]; more: number };
}

export async function record(tx: Prisma.TransactionClient, by: HistoryActor, { action, entityType, entityId, details, changes }: HistoryEvent): Promise<void> {
  const newValue = { ...masked(details), ...(changes && { changes: changes.list as unknown as Prisma.InputJsonArray, ...(changes.more > 0 && { more: changes.more }) }) };
  await tx.auditLog.create({
    data: {
      ...by, action, entityType, entityId,
      ...(Object.keys(newValue).length > 0 && { newValue }),
    },
  });
}

/** For what is done already and cannot be taken back: a failure here must not say that it was not. */
export const recordDone = (by: HistoryActor, event: HistoryEvent): Promise<void> =>
  record(prisma, by, event).catch((err) => logger.error({ err, action: event.action, orgId: by.orgId }, '[History] Something was done, and could not be recorded'));
