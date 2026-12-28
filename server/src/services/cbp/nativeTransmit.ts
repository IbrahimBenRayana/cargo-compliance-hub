/**
 * Exactly-once transmission to CBP (native go-live 1.7; audit ENG-12, BPR-06).
 *
 * 1. Allocate the transmission id and its correlation tag, and build the wire
 *    with the tag in the B-record user data (CBP echoes it back). Claim the
 *    record, store the row as QUEUED and write who sent it to the audit log in
 *    one database transaction, before anything is sent: a claimed record always
 *    has its transmission, and nothing leaves without an audit entry.
 * 2. Save a copy outside this server (services/offsiteCopy.ts); without it
 *    nothing is sent. Mark the send as begun, then send. Success -> SENT with the MQ MsgId.
 *    A row that never began can be undone safely if we crash (stuckSends).
 *    An answer can land before the send returns, so these writes only move a
 *    row that is still QUEUED and never overwrite CBP's verdict.
 * 3. Failure is classified, never retried here:
 *    - FAILED: provably never left (environment guard refusal, bridge
 *      unreachable, no connection to CBP, queue refused it), so the record goes back to what it was in the same
 *      transaction (unsentRollback) and may be sent again;
 *    - UNKNOWN: it may have reached CBP. A blind retry could file twice, so
 *      the outcome is settled from CBP's response or by a person.
 */
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '../../config/database.js';
import logger from '../../config/logger.js';
import type { AbiTransport } from '../../abi-engine/transport/contract.js';
import { CbpEnvironmentMismatchError, CbpTransportUnavailableError } from './guardedTransport.js';
import { BRIDGE_REFUSED } from '../../abi-engine/transport/mqiptTransport.js';
import { copyOffsite, OffsiteCopyError } from '../offsiteCopy.js';
import { readRecord } from './recordCopy.js';
import { undoUnsent, withRetry, type PriorState } from './unsentRollback.js';

/** B-record user data is 21 characters: "MCL" + 18 hex of the transmission id. */
export function correlationTag(transmissionId: string): string {
  return `MCL${transmissionId.replace(/-/g, '').slice(0, 18).toUpperCase()}`;
}

function provablyNotSent(err: unknown): boolean {
  if (err instanceof CbpEnvironmentMismatchError || err instanceof CbpTransportUnavailableError) return true;
  // MqiptTransport: fetch rejected before any request reached the bridge.
  // MqiptTransport: the bridge or the queue manager said the message was not taken.
  return err instanceof Error && (err.message.startsWith('mq-bridge unreachable') || err.message.startsWith(BRIDGE_REFUSED));
}

export interface NativeTransmitInput {
  transport: Pick<AbiTransport, 'send'>;
  orgId: string | null;
  environment: 'CERT' | 'PROD' | 'MOCK';
  application: string;
  action?: string;
  entityType: string;
  entityId: string;
  filerCode: string;
  entryNumber?: string;
  isfTransactionNumber?: string;
  inbondNumber?: string;
  reference?: string;
  /** ACE Air Manifest: PPP-SSSSSSSS-HAWB, the key CBP's air answers are matched on. */
  awbKey?: string;
  /** Build the complete batch with this tag as the B-record user data. */
  buildWire: (userDataTag: string) => string[];
  /**
   * How to take the record for this send; left out by queries and test
   * messages, which change no record. `take` runs in the transaction that
   * stores the row and returns false when someone else has the record; nothing
   * is stored or sent then. `prior` is what the record goes back to if the
   * send never leaves. `audit` says who is sending, and what else to keep; how
   * the send ended is on the transmission.
   */
  claim?: {
    take: (tx: Prisma.TransactionClient, transmissionId: string) => Promise<boolean>;
    prior: PriorState;
    /** What the record says as it is sent, when CBP's version of it is kept. */
    sent?: unknown;
    audit: { userId: string; action: string; details?: Record<string, unknown> };
  };
}

export interface NativeTransmitResult {
  id: string;
  userDataTag: string;
  /** NOT_CLAIMED: the record was already taken; nothing was stored or sent. */
  status: 'SENT' | 'FAILED' | 'UNKNOWN' | 'NOT_CLAIMED';
  mqMessageId?: string;
  lastError?: string;
  /** What to tell the customer, when the usual words for a send that never left are not enough. */
  message?: string;
}

/** Bookkeeping after a send: CBP has the filing, so an error here is logged and never reported as a failed send. */
export async function afterSend(transmissionId: string, record: () => Promise<unknown>): Promise<void> {
  try {
    await record();
  } catch (err) {
    logger.error({ err, transmissionId }, '[CBP] Sent or possibly sent, but the follow-up could not be recorded');
  }
}

/** The messages from CBP whose effect the record does not show yet. Read before the record: one handled in between is applied twice, never lost. */
async function unhandled(environment: string): Promise<string[]> {
  const rows = await prisma.cbpInboundMessage.findMany({ where: { environment, dispatchedAt: null }, select: { mqMessageId: true }, distinct: ['mqMessageId'] });
  return rows.map((r) => r.mqMessageId);
}

class NotClaimed extends Error {}

const NEVER_STARTED = 'The send could not be started. Nothing was transmitted.';

export async function transmitNative(input: NativeTransmitInput): Promise<NativeTransmitResult> {
  const id = randomUUID();
  const userDataTag = correlationTag(id);
  const lines = input.buildWire(userDataTag);
  const row: Prisma.CbpTransmissionUncheckedCreateInput = {
    id,
    orgId: input.orgId,
    environment: input.environment,
    application: input.application,
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId,
    filerCode: input.filerCode,
    userDataTag,
    entryNumber: input.entryNumber,
    isfTransactionNumber: input.isfTransactionNumber,
    inbondNumber: input.inbondNumber,
    reference: input.reference,
    awbKey: input.awbKey,
    wireText: lines.join('\n'),
    ...(input.claim?.sent !== undefined && { payloadSnapshot: input.claim.sent as Prisma.InputJsonValue }),
    status: 'QUEUED',
  };

  const { claim } = input;
  try {
    await prisma.$transaction(async (tx) => {
      // Thrown, not returned: a claim refused halfway must leave no trace.
      if (claim && !(await claim.take(tx, id))) throw new NotClaimed();
      await tx.cbpTransmission.create({
        data: { ...row, sendProtocol: 2, ...(claim && { priorState: claim.prior as unknown as Prisma.InputJsonValue }) },
      });
      if (claim) {
        await tx.auditLog.create({
          data: {
            orgId: input.orgId, userId: claim.audit.userId, action: claim.audit.action,
            entityType: input.entityType, entityId: input.entityId,
            newValue: { transmissionId: id, filerCode: input.filerCode, ...claim.audit.details } as Prisma.InputJsonValue,
          },
        });
      }
    });
  } catch (err) {
    if (err instanceof NotClaimed) return { id, userDataTag, status: 'NOT_CLAIMED' };
    throw err;
  }

  try {
    // With the record as it is now: after a restore it can be put back, also one made after the backup.
    await copyOffsite('sent', async () => ({ ...row, priorState: claim?.prior ?? null, unhandled: await unhandled(input.environment), record: await readRecord(input.entityType, input.entityId) }));
  } catch (err) {
    if (!(err instanceof OffsiteCopyError)) throw err;
    const message = err.forCustomer('Nothing was sent to CBP');
    return { id, userDataTag, status: await undoUnsent(id, message), lastError: message, message };
  }

  // Only the caller that marks the send as begun may send. The sweeper
  // closes rows that never began, so the two can never both win.
  let begun = false;
  try {
    begun = (await prisma.cbpTransmission.updateMany({ where: { id, status: 'QUEUED', sendStartedAt: null }, data: { sendStartedAt: new Date() } })).count === 1;
  } catch (err) {
    logger.error({ err, transmissionId: id }, '[CBP] Could not mark a send as begun; not sending');
  }
  if (!begun) {
    await undoUnsent(id, NEVER_STARTED);
    return { id, userDataTag, status: 'FAILED', lastError: NEVER_STARTED };
  }

  let messageId: string;
  try {
    ({ messageId } = await input.transport.send(lines, { correlationId: userDataTag }));
  } catch (err) {
    const lastError = err instanceof Error ? err.message : String(err);
    if (provablyNotSent(err)) return { id, userDataTag, status: await undoUnsent(id, lastError), lastError };
    // CBP may have it: say so even if we cannot write it down yet (the sweeper will).
    await afterSend(id, () => withRetry(() => prisma.cbpTransmission.updateMany({ where: { id, status: 'QUEUED' }, data: { status: 'UNKNOWN', lastError } })));
    return { id, userDataTag, status: 'UNKNOWN', lastError };
  }

  // It left. A database error from here on must not read as a failed send.
  const sentAt = new Date();
  await afterSend(id, () => withRetry(async () => {
    const marked = await prisma.cbpTransmission.updateMany({
      where: { id, status: { in: ['QUEUED', 'UNKNOWN'] } },
      data: { status: 'SENT', mqMessageId: messageId, sentAt, lastError: null },
    });
    if (marked.count === 0) {
      await prisma.cbpTransmission.update({ where: { id }, data: { mqMessageId: messageId, sentAt } });
    }
  }));
  return { id, userDataTag, status: 'SENT', mqMessageId: messageId };
}
