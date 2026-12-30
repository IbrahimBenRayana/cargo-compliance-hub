/** Sending a release before its summary, from the app: the same doors an entry goes through in abiWrite.ts, then the send itself. */
import { prisma } from '../config/database.js';
import { extractDenormFromPayload } from './abiDocumentMapper.js';
import type { SendAs } from './approvals/gate.js';
import { transmitReleaseNative } from './cbp/nativeRelease.js';
import type { Acknowledged } from './clients/readiness.js';
import { CHANGED_WHILE_SENDING, isStale, STALE_SEND } from './editRecord.js';
import { entryAccountRefusal } from './entryAccount.js';

export async function sendReleaseToCBP(params: {
  docId: string;
  orgId: string;
  userId: string;
  acknowledgeWarnings?: Acknowledged;
  duplicateReason?: unknown;
  /** The request: which version the screen showed (editRecord.ts). */
  opened?: unknown;
  /** How it is sent, for the broker's approvals (services/approvals/gate.ts). */
  sendAs?: SendAs;
}): Promise<{ httpStatus: number; body: Record<string, unknown> }> {
  const { docId, orgId, userId, acknowledgeWarnings, duplicateReason } = params;
  const doc = await prisma.abiDocument.findFirst({ where: { id: docId, orgId } });
  if (!doc) return { httpStatus: 404, body: { error: 'Entry not found' } };
  if (isStale(params.opened, doc)) return { httpStatus: 409, body: STALE_SEND };
  const unpaid = await entryAccountRefusal(orgId);
  if (unpaid) return unpaid;
  // Keep the list columns in step with the data that goes out.
  const { count } = await prisma.abiDocument.updateMany({ where: { id: doc.id, version: doc.version }, data: extractDenormFromPayload(doc.payload) });
  if (count === 0) return { httpStatus: 409, body: CHANGED_WHILE_SENDING };
  return transmitReleaseNative({ docId, orgId, userId, acknowledgeWarnings, duplicateReason, requireUsAttestation: true, checkedVersion: doc.version, sendAs: params.sendAs });
}
