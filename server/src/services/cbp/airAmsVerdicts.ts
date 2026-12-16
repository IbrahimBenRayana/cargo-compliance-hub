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
 * FSC), so every message in it is applied.
 */
import { prisma } from '../../config/database.js';
import { readMessages, isSmi } from '../../abi-engine/airAms/codec.js';
import { parseCamirMessage, type CamirMessage } from '../../abi-engine/airAms/parser.js';
import { awbKey } from '../../abi-engine/airAms/awb.js';
import {
  applyAirEffect,
  classifyAirMessage,
  type AirEffect,
  type HouseState,
  type HouseStatus,
} from '../../abi-engine/airAms/status.js';
import type { InboundHandler, InboundMatch } from './dispatcher.js';

export const AIR_ENTITY = 'air_house_waybill';

/** Application (the first message's SMI) for a stored air row; air rows carry no tag. */
export function airEnvelopeKeys(lines: string[], text?: string): { application?: string; userDataTag?: string } {
  const first = readMessages(text ?? lines.join('\n'))[0]?.lines[0];
  return { application: first && isSmi(first) ? first : undefined, userDataTag: undefined };
}

function transmissionKinds(effect: AirEffect, msg: CamirMessage): string[] | undefined {
  if (effect.kind === 'query_rejected') return ['FSQ'];
  if (effect.kind === 'rejected' || effect.kind === 'warnings') return ['FRI', 'FRC', 'FRX'];
  if (msg.smi === 'FSC') return ['FSQ'];
  return undefined;
}

async function findTransmission(environment: string, key: string, applications?: string[]) {
  const base = { awbKey: key, environment, status: { not: 'FAILED' }, entityType: AIR_ENTITY };
  if (applications) {
    const tx = await prisma.cbpTransmission.findFirst({
      where: { ...base, application: { in: applications } },
      orderBy: { createdAt: 'desc' },
    });
    if (tx) return tx;
  }
  return prisma.cbpTransmission.findFirst({ where: base, orderBy: { createdAt: 'desc' } });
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

/** Apply one parsed message to one bill. Exported for tests. */
export async function applyAirMessage(input: {
  waybillId: string;
  transmissionId: string;
  inboundMessageId: string;
  msg: CamirMessage;
}): Promise<{ status: HouseStatus; effect: AirEffect } | null> {
  const bill = await prisma.airHouseWaybill.findUnique({ where: { id: input.waybillId } });
  if (!bill) return null;
  const effect = classifyAirMessage(input.msg);
  const prev: HouseState = {
    status: bill.status as HouseStatus,
    aceRecord: bill.aceRecord,
    lastAction: (bill.lastAction as HouseState['lastAction']) ?? null,
  };
  const next = applyAirEffect(prev, effect);
  const carrierDetail = carrierDetailFrom(input.msg);
  const errors = effect.kind === 'rejected' || effect.kind === 'warnings' ? input.msg.errors : undefined;

  await prisma.airHouseWaybill.update({
    where: { id: bill.id },
    data: {
      status: next.status,
      aceRecord: next.aceRecord,
      ...(errors ? { lastErrors: errors as unknown as object } : {}),
      ...(effect.kind === 'disposition' ? { lastDisposition: effect.csn.action.slice(0, 2) } : {}),
      ...(carrierDetail ? { carrierDetail: carrierDetail as object } : {}),
    },
  });
  const fields = eventFields(input.msg, effect);
  await prisma.airWaybillEvent.create({
    data: {
      waybillId: bill.id,
      kind: String(input.msg.smi).slice(0, 3),
      inboundMessageId: input.inboundMessageId,
      transmissionId: input.transmissionId,
      ...fields,
      detail: (fields.detail ?? undefined) as object | undefined,
    },
  });

  const verdict = transmissionVerdict(effect);
  if (verdict) {
    // Only settle a transmission still waiting; never overwrite an earlier verdict.
    await prisma.cbpTransmission.updateMany({
      where: { id: input.transmissionId, status: { in: ['QUEUED', 'SENT', 'UNKNOWN'] } },
      data: { status: verdict, respondedAt: new Date() },
    });
  }
  return { status: next.status, effect };
}

/** Dispatcher handler for rows from the air receive queue (dispatch scope 'air'). */
export const airAmsHandler: InboundHandler = async (row) => {
  const messages = readMessages(row.lines.join('\n')).map((m) => parseCamirMessage(m.lines));
  const applied: Array<{ smi: string; awbKey: string; status: HouseStatus; effect: AirEffect['kind'] }> = [];
  let first: InboundMatch | null = null;

  for (const msg of messages) {
    if (!msg.awb) continue;
    const key = awbKey(msg.awb);
    const effect = classifyAirMessage(msg);
    const tx = await findTransmission(row.environment, key, transmissionKinds(effect, msg));
    if (!tx?.entityId) continue;
    const result = await applyAirMessage({ waybillId: tx.entityId, transmissionId: tx.id, inboundMessageId: row.id, msg });
    if (!result) continue;
    applied.push({ smi: String(msg.smi), awbKey: key, status: result.status, effect: result.effect.kind });
    first ??= { entityType: AIR_ENTITY, entityId: tx.entityId, transmissionId: tx.id };
  }
  return first ? { ...first, parsed: { messages: applied } } : null;
};
