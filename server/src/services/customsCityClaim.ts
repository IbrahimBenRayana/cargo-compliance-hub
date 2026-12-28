/**
 * CustomsCity has no transmission row to hold an ISF while it is on its way.
 * So the ISF itself is marked, before anything leaves: until it is released
 * nobody can edit, delete, cancel or send it again. The reaper releases what a
 * crash left behind; it knows it from a native send by this marker.
 */
import type { Filing, Prisma } from '@prisma/client';
import { prisma } from '../config/database.js';
import logger from '../config/logger.js';
import { othersOnBill, sameBillRefusal, typedReason, type Bill } from './cbp/sameBill.js';
import { CHANGED_WHILE_SENDING } from './editRecord.js';

export const AT_CUSTOMSCITY = 'CC';
export const BEING_SENT = { error: 'This ISF is being sent. Wait until that is done, then try again.', code: 'ISF_ALREADY_PENDING' };

type Refusal = { httpStatus: number; body: Record<string, unknown> };

/** Null when the ISF is ours to send. `also` is written together with the claim. */
export async function claimIsf(
  filing: Filing, by: { userId: string; bills?: Bill[]; duplicateReason?: unknown }, also?: (tx: Prisma.TransactionClient) => Promise<unknown>,
): Promise<Refusal | null> {
  if (filing.pendingAction) return { httpStatus: 409, body: BEING_SENT };
  const reason = typedReason(by.duplicateReason);
  return prisma.$transaction(async (tx) => {
    const others = await othersOnBill(tx, 'filing', filing, by.bills ?? []);
    if (others.length > 0 && !reason) return sameBillRefusal('ISF', others);
    const { count } = await tx.filing.updateMany({
      where: { id: filing.id, version: filing.version, status: filing.status, pendingAction: null }, data: { pendingAction: AT_CUSTOMSCITY },
    });
    if (count === 0) return { httpStatus: 409, body: CHANGED_WHILE_SENDING };
    if (others.length > 0) await keepReason(tx, 'filing', filing, by.userId, reason!, others);
    await also?.(tx);
    return null;
  });
}

export const releaseIsf = (id: string) => prisma.filing.updateMany({ where: { id, pendingAction: AT_CUSTOMSCITY }, data: { pendingAction: null } });

/** Written before anything leaves. Until a certain answer replaces it, it says for which bills something may have arrived (sameBill.ts). */
export const onItsWay = (bills: Bill[], payload: unknown) => ({ requestPayload: { bills, payload } as unknown as Prisma.InputJsonValue });

/** CustomsCity's certain answer, over the note above. Written together with what it means for the record: a crash in between must not leave a record that looks as if nothing went out. */
export const answered = (db: Prisma.TransactionClient, logId: string, payload: unknown, result: { status: number; data?: unknown; validationErrors?: unknown[]; latencyMs?: number }) =>
  db.submissionLog.update({
    where: { id: logId },
    data: { requestPayload: payload as Prisma.InputJsonValue, responseStatus: result.status, responseBody: (result.validationErrors ?? result.data) as Prisma.InputJsonValue, latencyMs: result.latencyMs },
  });

/** Never throws: the record must be let go of whatever happens to this note. */
export const leftUnknown = async (logId: string, error: string): Promise<void> => {
  try {
    await prisma.submissionLog.update({ where: { id: logId }, data: { errorMessage: error } });
  } catch (err) {
    logger.error({ err, logId }, 'Could not note that the result of a send is unknown');
  }
};

/** CustomsCity's answer, when it is one: a server error or an unreadable answer says nothing about what arrived. */
export function certain<T extends { status: number; persisted?: boolean; validationErrors?: unknown[] }>(result: T): T {
  if (result.status >= 500 || result.status === 408 || (result.persisted === false && !result.validationErrors && result.status < 400)) {
    throw new Error(`No clear answer from the filing system (HTTP ${result.status})`);
  }
  return result;
}

export const UNKNOWN_RESULT = 'We got no clear answer, so this may have reached CBP or not. Find out before you send it again.';

/** Kept however the send ends. */
export function keepReason(tx: Prisma.TransactionClient, entityType: 'filing' | 'abi_document', record: { id: string; orgId: string }, userId: string, reason: string, others: Array<{ id: string }>) {
  return tx.auditLog.create({
    data: { orgId: record.orgId, userId, action: `${entityType}.same_bill_sent`, entityType, entityId: record.id, newValue: { sameBill: { reason, others: others.map((o) => o.id) } } },
  });
}
