/**
 * ACE Air Manifest answers (docs/specs/air-ams-native.md): CBP's FSN, FSI,
 * FER and FSC applied to the house air waybills we filed.
 *
 * CAMIR-Air has no correlation tag, so each message is matched on its AWB
 * line (PPP-SSSSSSSS-HAWB) to the latest non-failed air transmission in the
 * same environment. Which transmission a message answers:
 *   - FER 999 answers our latest FSQ; any other FER our latest FRI/FRC/FRX
 *   - FSC answers our latest FSQ when there is one (FSC/10 may be unsolicited)
 *   - FSN / FSI are dispositions on the bill, linked to the latest message
 * One stored row can hold several messages (CBP answers FSQ/05 with a run of
 * FSC), so every message in it is applied, all in one transaction.
 *
 * With no tag, an answer landing during a send cannot be told apart from one
 * to the message before it, and the one being sent may never leave. It stays
 * pending in the dispatcher until the send is settled, and so does every later
 * answer for the same master air waybill: applied out of order, an older one
 * would have the last word.
 *
 * Keys beyond the house PPP-SSSSSSSS-HAWB:
 *   - simple and master bills: PPP-SSSSSSSS (the "-M" flag is not part of it)
 *   - an FER rejecting an FDM names the flight (AWB 000-YYYYMMDD-flight, ERF
 *     line carrier/flight/date, DEP Note 1): matched on FDM-{carrier}{flight}-{date}
 *   - each FSC/10 answering an FSQ/06 names one house; when no transmission has
 *     that house key, it belongs to the FSQ/06 sent for its master
 * Cert messages (airAmsCert.ts) have no bill: CBP's answer settles the
 * transmission and is kept on the inbound row.
 */
import type { CbpTransmission, Prisma } from '@prisma/client';
import { recordAnswer } from '../history/answers.js';
import { prisma } from '../../config/database.js';
import { readMessages, isSmi } from '../../abi-engine/airAms/codec.js';
import { parseCamirMessage, type CamirMessage } from '../../abi-engine/airAms/parser.js';
import { awbKey } from '../../abi-engine/airAms/awb.js';
import { departureKey } from '../../abi-engine/airAms/builder.js';
import {
  applyAirEffect,
  classifyAirMessage,
  type AirEffect,
  type HouseState,
  type HouseStatus,
} from '../../abi-engine/airAms/status.js';
import { NotYetError, type InboundMatch, type InboundRow } from './dispatcher.js';
import { isChange, latestSend } from './latestSend.js';

export const AIR_ENTITY = 'air_house_waybill';
/** Cert messages (services/cbp/airAmsCert.ts): a transmission with no bill behind it. */
export const AIR_CERT_ENTITY = 'air_cert_message';
const AIR_ENTITIES = [AIR_ENTITY, AIR_CERT_ENTITY];

/** The application of a stored air row nobody can read; without one it would count as an ABI row. */
export const AIR_UNREADABLE = 'AIR';

/** Application (the first message's SMI) for a stored air row; air rows carry no tag. */
export function airEnvelopeKeys(lines: string[], text?: string): { application?: string; userDataTag?: string } {
  const first = readMessages(text ?? lines.join('\n'))[0]?.lines[0];
  return { application: first && isSmi(first) ? first : AIR_UNREADABLE, userDataTag: undefined };
}

function transmissionKinds(effect: AirEffect, msg: CamirMessage): string[] | undefined {
  if (effect.kind === 'query_rejected') return ['FSQ'];
  if (effect.kind === 'rejected' || effect.kind === 'warnings') return ['FRI', 'FRC', 'FRX', 'FXI', 'FXC', 'FXX', 'FSN', 'FDM'];
  if (msg.smi === 'FSC') return ['FSQ'];
  return undefined;
}

async function findTransmission(db: Prisma.TransactionClient, environment: string, key: string, applications?: string[]) {
  const base = { awbKey: key, environment, status: { not: 'FAILED' }, entityType: { in: AIR_ENTITIES } };
  if (applications) {
    const tx = await db.cbpTransmission.findFirst({
      where: { ...base, application: { in: applications } },
      orderBy: { createdAt: 'desc' },
    });
    if (tx) return tx;
  }
  return latestSend({ awbKey: key, environment, entityType: { in: AIR_ENTITIES } }, db);
}

/**
 * CBP wrote about this waybill after our staff had found that it did not have
 * a send for it. `lastError` tells unanswered.ts to alert them: the stored row
 * can be filed under one waybill only, and an air refusal does not say which
 * of two sends it refuses.
 */
export const ANSWERED_AFTER_ALL = 'CBP wrote about this after it was marked as not received.';

async function markAnsweredAfterAll(db: Prisma.TransactionClient, tx: CbpTransmission) {
  // A message about a change says nothing about a filing long before it, nor one about a query.
  const application = tx.application === 'FSQ' ? 'FSQ' : isChange(tx) ? { in: ['FRC', 'FRX'] } : { not: 'FSQ' };
  await db.cbpTransmission.updateMany({
    where: { awbKey: tx.awbKey, environment: tx.environment, entityType: tx.entityType, status: 'NOT_RECEIVED', createdAt: { lte: tx.createdAt }, application },
    data: { lastError: ANSWERED_AFTER_ALL },
  });
}

/** The key a message is matched on: the AWB line, or for an FER on an FDM the flight it names. */
export function correlationKey(msg: CamirMessage): string | null {
  if (msg.smi === 'FER' && (!msg.awb || msg.awb.prefix === '000')) {
    const f = msg.erf;
    return f?.carrier && f.flight && f.date ? departureKey(f.carrier, f.flight, f.date) : null;
  }
  return msg.awb ? awbKey(msg.awb) : null;
}

/** Settle the transmission a message answers, never overwriting an earlier verdict. */
async function settle(db: Prisma.TransactionClient, transmissionId: string, effect: AirEffect) {
  const verdict = transmissionVerdict(effect);
  if (!verdict) return;
  // A notice about the bill (FSN, FSI) is no answer to a question, and does not show that a change to a bill CBP already had arrived.
  const notice = effect.kind === 'disposition';
  await db.cbpTransmission.updateMany({
    where: {
      id: transmissionId,
      status: { in: ['SENT', 'UNKNOWN'] },
      ...(notice && { NOT: [{ application: 'FSQ' }, { status: 'UNKNOWN', application: { in: ['FRC', 'FRX'] } }] }),
    },
    data: { status: verdict, respondedAt: new Date() },
  });
}

/** Our verdict on the transmission a message answers, for the transmissions list. */
function transmissionVerdict(effect: AirEffect): 'ACCEPTED' | 'REJECTED' | 'CONDITIONAL' | null {
  switch (effect.kind) {
    case 'rejected':
    case 'query_rejected':
      return 'REJECTED';
    case 'warnings':
      return 'CONDITIONAL';
    case 'condition':
    case 'disposition':
      return 'ACCEPTED';
    default:
      return null;
  }
}

function eventFields(msg: CamirMessage, effect: AirEffect) {
  switch (effect.kind) {
    case 'rejected':
    case 'warnings':
    case 'query_rejected': {
      const head = msg.errors[0];
      return {
        code: head?.code ?? null,
        description: effect.kind === 'rejected' ? 'CBP rejected the message' : effect.kind === 'warnings' ? 'Accepted with warnings' : 'CBP rejected the status query',
        detail: { errors: msg.errors },
      };
    }
    case 'disposition':
      return {
        code: effect.csn.action,
        description: effect.text,
        pieces: Number.isFinite(effect.csn.pieces) ? effect.csn.pieces : null,
        cbpTime: `${effect.csn.date}${effect.csn.time}`.slice(0, 9),
        entryType: effect.csn.entryType ?? null,
        entryNumber: effect.csn.entryNumber ?? null,
        remarks: effect.csn.remarks?.slice(0, 60) ?? null,
        detail: { kind: effect.dispositionKind, arrival: msg.arrivals[0] ?? null },
      };
    case 'condition':
      return { code: effect.code, description: effect.description, detail: { text: effect.text, onFile: msg.onFile ?? null } };
    default:
      return { code: null, description: effect.reason, detail: null };
  }
}

/** Carrier detail from an FSC/10 (or any FSC/FSN with a CCL), kept so amendments can carry it (CCL Note 1). */
function carrierDetailFrom(msg: CamirMessage): Record<string, unknown> | null {
  if (!msg.ccl) return null;
  const arrival = msg.onFile?.arrivals[0] ?? msg.arrivals[0];
  const wbl = msg.onFile?.waybill;
  return {
    ccl: { airport: msg.ccl.airport, carrier: msg.ccl.operator },
    arrival: arrival ? { carrier: arrival.carrier, flight: arrival.flight, date: arrival.date, partRef: arrival.partRef } : null,
    permitToProceed: wbl?.permitToProceedAirport && wbl.permitToProceedDate
      ? { airport: wbl.permitToProceedAirport, date: wbl.permitToProceedDate }
      : null,
  };
}

/** Leaves the row pending; the dispatcher offers it again on its next run. */
class StillSendingError extends NotYetError {}
class AlreadyAppliedError extends Error {}
/** An answer that keeps failing must not hold back its shipment for good. */
const HOLDS_BACK_MS = 60 * 60_000;
const stillSending = (key: string) => new StillSendingError(`A message for ${key} is still being sent; this answer waits until it is settled`);

/** Apply one parsed message to one bill. Exported for tests. */
export async function applyAirMessage(db: Prisma.TransactionClient, input: {
  waybillId: string;
  transmissionId: string;
  inboundMessageId: string;
  msg: CamirMessage;
}): Promise<{ status: HouseStatus; effect: AirEffect } | null> {
  const bill = await db.airHouseWaybill.findUnique({ where: { id: input.waybillId } });
  if (!bill) return null;
  if (bill.status === 'SENDING') throw stillSending(bill.hawbNumber);
  const effect = classifyAirMessage(input.msg);
  const prev: HouseState = {
    status: bill.status as HouseStatus,
    aceRecord: bill.aceRecord,
    lastAction: (bill.lastAction as HouseState['lastAction']) ?? null,
  };
  const next = applyAirEffect(prev, effect);
  const carrierDetail = carrierDetailFrom(input.msg);
  const errors = effect.kind === 'rejected' || effect.kind === 'warnings' ? input.msg.errors : undefined;

  const updated = await db.airHouseWaybill.updateMany({
    where: { id: bill.id, status: bill.status, lastTransmissionId: bill.lastTransmissionId },
    data: {
      status: next.status,
      aceRecord: next.aceRecord,
      ...(errors ? { lastErrors: errors as unknown as object } : {}),
      ...(effect.kind === 'disposition' ? { lastDisposition: effect.csn.action.slice(0, 2) } : {}),
      ...(carrierDetail ? { carrierDetail: carrierDetail as object } : {}),
    },
  });
  if (updated.count === 0) throw stillSending(bill.hawbNumber); // claimed since we read it
  // Found not to have left since it was matched: the bill is back on the message before, so match again.
  const matched = await db.cbpTransmission.findUnique({ where: { id: input.transmissionId }, select: { status: true } });
  if (matched?.status === 'FAILED' || matched?.status === 'NOT_RECEIVED') throw stillSending(bill.hawbNumber);
  const fields = eventFields(input.msg, effect);
  await db.airWaybillEvent.create({
    data: {
      waybillId: bill.id,
      kind: String(input.msg.smi).slice(0, 3),
      inboundMessageId: input.inboundMessageId,
      transmissionId: input.transmissionId,
      ...fields,
      detail: (fields.detail ?? undefined) as object | undefined,
    },
  });

  await settle(db, input.transmissionId, effect);
  await recordAnswer(db, { messageId: input.inboundMessageId, application: String(input.msg.smi), entityType: AIR_ENTITY, entityId: bill.id, transmissionId: input.transmissionId, verdict: effect.kind.toUpperCase(), says: effect.kind === 'disposition' ? [effect.text] : effect.kind === 'condition' ? [effect.description] : 'errors' in effect ? effect.errors.map((e) => e.text ?? e.code) : [] });
  return { status: next.status, effect };
}

/** What has to stay in order: the master air waybill, which its houses' answers can also arrive under. */
function orderKey(msg: CamirMessage): string | null {
  return msg.awb && msg.awb.prefix !== '000' ? awbKey({ prefix: msg.awb.prefix, serial: msg.awb.serial }) : correlationKey(msg);
}

/**
 * Dispatcher handler for rows from the air receive queue (dispatch scope
 * 'air'). `waiting` holds what earlier rows of the same run are waiting for.
 */
export async function airAmsHandler(row: InboundRow, waiting: Set<string> = new Set()): Promise<InboundMatch | null> {
  const messages = readMessages(row.lines.join('\n')).map((m) => parseCamirMessage(m.lines));
  const orderKeys = messages.map(orderKey).filter((k) => k !== null);
  try {
    const behind = orderKeys.find((k) => waiting.has(k));
    if (behind) throw stillSending(behind);
    return await applyRow(row, messages);
  } catch (err) {
    const recent = !row.receivedAt || Date.now() - row.receivedAt.getTime() < HOLDS_BACK_MS;
    if (err instanceof StillSendingError || (recent && !(err instanceof AlreadyAppliedError))) orderKeys.forEach((k) => waiting.add(k));
    throw err;
  }
}

function applyRow(row: InboundRow, messages: CamirMessage[]): Promise<InboundMatch | null> {
  return prisma.$transaction(async (db) => {
    const applied: Array<{ smi: string; awbKey: string; status: HouseStatus | 'CERT' | 'NOT_RECEIVED'; effect: AirEffect['kind'] }> = [];
    let first: InboundMatch | null = null;

    for (const msg of messages) {
      const key = correlationKey(msg);
      if (!key) continue;
      const effect = classifyAirMessage(msg);
      let tx = await findTransmission(db, row.environment, key, transmissionKinds(effect, msg));
      // FSC/10 for one house, answering the FSQ/06 sent for its master.
      if (!tx && msg.smi === 'FSC' && msg.awb?.hawb) {
        tx = await db.cbpTransmission.findFirst({
          where: { awbKey: awbKey({ prefix: msg.awb.prefix, serial: msg.awb.serial }), environment: row.environment, status: { not: 'FAILED' }, entityType: { in: AIR_ENTITIES }, application: 'FSQ' },
          orderBy: { createdAt: 'desc' },
        });
      }
      if (!tx?.entityId) continue;
      if (tx.status === 'QUEUED') throw stillSending(key);
      if (effect.kind === 'condition' && effect.onFile) {
        // CBP says it has the waybill: so it did receive the filing, when that is the last one we made.
        const filing = await latestSend({ awbKey: key, environment: row.environment, entityType: { in: AIR_ENTITIES } }, db);
        if (filing?.status === 'NOT_RECEIVED' && filing.application !== 'FSQ' && !isChange(filing)) await markAnsweredAfterAll(db, filing);
      }
      if (tx.status === 'NOT_RECEIVED') {
        // CBP answers a send our staff found it did not have: nothing changes, and they are alerted (unanswered.ts).
        await markAnsweredAfterAll(db, tx);
        applied.push({ smi: String(msg.smi), awbKey: key, status: 'NOT_RECEIVED', effect: effect.kind });
        first ??= { entityType: 'cbp_transmission', entityId: tx.id, transmissionId: tx.id };
        continue;
      }
      if (effect.kind === 'rejected') await markAnsweredAfterAll(db, tx); // it may refuse the earlier one
      if (tx.entityType === AIR_CERT_ENTITY) {
        await settle(db, tx.id, effect);
        applied.push({ smi: String(msg.smi), awbKey: key, status: 'CERT', effect: effect.kind });
        first ??= { entityType: AIR_CERT_ENTITY, entityId: tx.entityId, transmissionId: tx.id };
        continue;
      }
      const result = await applyAirMessage(db, { waybillId: tx.entityId, transmissionId: tx.id, inboundMessageId: row.id, msg });
      if (!result) continue;
      applied.push({ smi: String(msg.smi), awbKey: key, status: result.status, effect: result.effect.kind });
      first ??= { entityType: AIR_ENTITY, entityId: tx.entityId, transmissionId: tx.id };
    }
    if (!first) return null;
    const match = { ...(first as InboundMatch), parsed: { messages: applied } };
    // Marked here too, so an applied answer is never offered again and credited to a newer message.
    const marked = await db.cbpInboundMessage.updateMany({
      where: { id: row.id, dispatchedAt: null },
      data: { dispatchedAt: new Date(), matchedEntityType: match.entityType, matchedEntityId: match.entityId, transmissionId: match.transmissionId, parsed: match.parsed },
    });
    if (marked.count === 0) throw new AlreadyAppliedError('Another server already applied this answer');
    return match;
  }, { timeout: 60_000 }); // one row can hold an answer for every house of a master
}
