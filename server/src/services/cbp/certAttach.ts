/**
 * Certification-console response attach: CBP echoes "SCENARIO nnn" in the
 * B-record user data of every scenario response, so a batch is attached to
 * that scenario's newest open transmission, parsed with the scenario's
 * application parser, and given a verdict status. Used by the cert console
 * and by the inbound dispatcher (native go-live D1: one queue consumer).
 */
import { prisma } from '../../config/database.js';
import type { InboundHandler } from './dispatcher.js';
import { SCENARIO_INDEX } from '../../abi-engine/scenarios/index.js';
import { parseAeResponseBatch } from '../../abi-engine/ae/responseParser.js';
import { parseCwResponseBatch, parseCjResponseBatch } from '../../abi-engine/index.js';
import { parseAdCvdResponseBatch } from '../../abi-engine/apps/adcvd/responseParser.js';
import { parseQuotaResponseBatch } from '../../abi-engine/apps/quota/responseParser.js';
import { parseTibResponseBatch } from '../../abi-engine/apps/tib/responseParser.js';
import { parseEsQueryResponseBatch } from '../../abi-engine/apps/esQuery/responseParser.js';
import { parseUcNotificationBatch } from '../../abi-engine/apps/uc/parser.js';
import {
  parseInbondResponseBatch,
  parseInbondEventResponseBatch,
  parseInbondStatusBatch,
} from '../../abi-engine/inbond/responseParser.js';
import { envelopeKeys } from './inbound.js';

export const RESPONSE_PARSERS: Record<string, (lines: string[]) => unknown> = {
  AE: parseAeResponseBatch,
  CW: parseCwResponseBatch,
  CJ: parseCjResponseBatch,
  AD: parseAdCvdResponseBatch,
  QA: parseQuotaResponseBatch,
  TE: parseTibResponseBatch,
  EQ: parseEsQueryResponseBatch,
  UC: parseUcNotificationBatch,
  // In-bond responses are keyed by the RESPONSE application: one in-bond
  // scenario sends QP and WP batches, answered by QT and WT (NS notices).
  QT: parseInbondResponseBatch,
  WT: parseInbondEventResponseBatch,
  NS: parseInbondStatusBatch,
};

/**
 * Parser for a response batch: the batch's own application id when we have
 * a parser for it (QT/WT/NS), else the scenario's application (AE answers
 * under AE's parser, and so on).
 */
export function responseParserFor(
  scenarioApplication: string | undefined,
  batch: string[]
): ((lines: string[]) => unknown) | undefined {
  const own = envelopeKeys(batch).application;
  if (own && RESPONSE_PARSERS[own]) return RESPONSE_PARSERS[own];
  return scenarioApplication ? RESPONSE_PARSERS[scenarioApplication] : undefined;
}

/** QT/WT verdicts come from the parsed accept/reject messages, not narrative text. */
function inbondVerdictOf(batch: string[]): 'accepted' | 'rejected' | null {
  const app = envelopeKeys(batch).application;
  if (app !== 'QT' && app !== 'WT') return null;
  try {
    const parsed = app === 'QT' ? parseInbondResponseBatch(batch) : parseInbondEventResponseBatch(batch);
    const results = 'inBonds' in parsed ? parsed.inBonds : parsed.events;
    if (parsed.batchRejected || parsed.structureRejects.length > 0) return 'rejected';
    if (results.length === 0) return null;
    return results.every((r) => r.accepted) ? 'accepted' : 'rejected';
  } catch {
    return null;
  }
}

// Every scenario response batch echoes "SCENARIO nnn" in its B-record
// user-data — CBP's own correlation mechanism (the test doc offers it for
// exactly this). Attach the batch to that scenario's newest transmitted
// transmission, run the application parser, and set the lifecycle status
// from the verdict codes.
export function scenarioTagOf(batch: string[]): string | null {
  for (const line of batch) {
    if (line.startsWith('B')) {
      const m = line.slice(59, 80).match(/SCENARIO\s+(\d{3})/);
      if (m) return m[1];
    }
  }
  return null;
}

export function verdictStatusOf(batch: string[]): 'accepted' | 'rejected' | 'conditional' {
  const inbond = inbondVerdictOf(batch);
  if (inbond) return inbond;
  const text = batch.join('\n');
  if (/E1A[I ]?995|SUMMARY HAS BEEN ADDED|SUMMARY HAS BEEN REPLACED/.test(text)) return 'accepted';
  if (/TRANSACTION DATA REJECTED|BATCH REJECTED/.test(text)) return 'rejected';
  return 'conditional';
}

export async function attachBatch(batch: string[]): Promise<{ scenarioId: string; transmissionId: string; status: string } | null> {
  const scenarioId = scenarioTagOf(batch);
  if (!scenarioId) return null;
  const transmission = await prisma.certTransmission.findFirst({
    where: { scenarioId, status: { in: ['transmitted', 'rejected', 'conditional'] } },
    orderBy: { createdAt: 'desc' },
  });
  if (!transmission) return null;
  const scenario = SCENARIO_INDEX.get(scenarioId);
  const parser = responseParserFor(scenario?.application, batch);
  let responseParsed: unknown;
  try {
    responseParsed = parser ? parser(batch) : undefined;
  } catch {
    responseParsed = undefined; // raw text still attaches; parse failure is visible in the console
  }
  // A transmission can draw several batches (an ISF SN verdict, then an SA
  // advisory). Append rather than overwrite so the verdict is never lost, and
  // don't let an unrecognised follow-up batch downgrade an earlier verdict.
  const text = batch.join('\n');
  const existing = transmission.responseText;
  if (existing?.includes(text)) return { scenarioId, transmissionId: transmission.id, status: transmission.status };
  const verdict = verdictStatusOf(batch);
  const status = existing && verdict === 'conditional' ? transmission.status : verdict;
  await prisma.certTransmission.update({
    where: { id: transmission.id },
    data: {
      responseText: existing ? `${existing}\n${text}` : text,
      responseParsed: responseParsed === undefined ? undefined : JSON.parse(JSON.stringify(responseParsed)),
      status,
    },
  });
  return { scenarioId, transmissionId: transmission.id, status };
}


/** Dispatcher handler: claims scenario-tagged CERT responses for the cert console. */
export const certInboundHandler: InboundHandler = async (row) => {
  const attached = await attachBatch(row.lines);
  return attached ? { entityType: 'cert_transmission', entityId: attached.transmissionId } : null;
};
