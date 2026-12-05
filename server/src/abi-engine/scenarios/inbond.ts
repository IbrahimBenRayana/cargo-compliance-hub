/**
 * In-bond certification scenarios (091-097), docs/specs/native-inbond.md
 * "Cert scenarios (Phase 1)".
 *
 * CBP has not published its in-bond test list yet, so these are the steps
 * any in-bond test needs: add, then the events the entry type allows
 * (INB-56: 61 arrives, 62 arrives then exports, 63 only exports), a whole
 * delete, a transfer of liability and a diversion request. Each Generate
 * emits ONE batch (one application id per batch): a QP batch for an add or
 * delete, a WP batch for an event. Like 090, the step is derived from every
 * attached response: the next step follows the last ACCEPTED step for the
 * current in-bond number, a rejected step is retried, and after the final
 * step is accepted the cycle starts again with the add.
 *
 * Carrier, bonded carrier id, FIRMS code and the in-bond number range come
 * from the cert params card, because CBP names them.
 */
import type { Scenario } from './aeBase.js';
import type { CertParams } from './params.js';
import type { ValidationIssue } from '../validate/entrySummary.js';
import { buildBatch, parseBatch, scenarioTag } from '../envelope/batch.js';
import { RecordCodecError } from '../records/codec.js';
import { formatInbondNumber, computeInbondCheckDigit } from '../inbond/checkDigit.js';
import {
  buildInbond,
  buildInbondEvent,
  type InbondAddInput,
  type InbondEntryType,
  type InbondEventAction,
} from '../inbond/builder.js';
import { parseInbondResponseBatch, parseInbondEventResponseBatch } from '../inbond/responseParser.js';

// ── In-bond numbers ────────────────────────────────────────

/** 091 to 097 draw serials base+1 .. base+7; inbondNumberNext moves the block by 10. */
const SCENARIO_OFFSETS: Record<string, number> = {
  '091': 1, '092': 2, '093': 3, '094': 4, '095': 5, '096': 6, '097': 7,
};

/**
 * The 9-digit in-bond number a scenario uses: the 8-digit serial
 * base + scenarioOffset + 10 * next, zero padded, then the MOD-7 check
 * digit (WP10 Note 2, INB-56). The operator bumps inbondNumberNext on the
 * params card to draw fresh numbers.
 */
export function certInbondNumber(
  params: Pick<CertParams, 'inbondNumberBase' | 'inbondNumberNext'>,
  scenarioId: string,
): string {
  const offset = SCENARIO_OFFSETS[scenarioId];
  if (offset === undefined) throw new Error(`scenario ${scenarioId} has no in-bond number offset`);
  issueIf(!/^[0-9]{8}$/.test(params.inbondNumberBase), 'inbondNumberBase', `the in-bond number base must be 8 digits, got '${params.inbondNumberBase}'`);
  issueIf(!Number.isInteger(params.inbondNumberNext) || params.inbondNumberNext < 0, 'inbondNumberNext', `the in-bond number counter must be a whole number of zero or more, got ${params.inbondNumberNext}`);
  const serial = Number(params.inbondNumberBase) + offset + 10 * params.inbondNumberNext;
  const serial8 = String(serial).padStart(8, '0');
  issueIf(serial8.length > 8, 'inbondNumberNext', `the in-bond serial ${serial8} no longer fits in 8 digits; lower the counter or use a new base`);
  return formatInbondNumber(serial8);
}

function issueIf(condition: boolean, field: string, message: string): void {
  if (condition) throw new RecordCodecError([{ record: 'CertParams', field, message }]);
}

/** The params the in-bond scenarios cannot run without, checked up front. */
function requireInbondParams(params: CertParams, needsFirms: boolean): void {
  issueIf(!/^[A-Z0-9]{2,4}$/i.test(params.inbondCarrierCode), 'inbondCarrierCode', 'set the in-bond carrier SCAC CBP named for the test on the params card');
  issueIf(params.inbondBondedCarrierId.trim() === '', 'inbondBondedCarrierId', 'set the bonded carrier id CBP named for the test on the params card');
  if (needsFirms) {
    issueIf(!/^[A-Z0-9]{4}$/i.test(params.inbondFirmsCode), 'inbondFirmsCode', 'set the FIRMS code CBP named for the test on the params card');
  }
}

// ── Steps ──────────────────────────────────────────────────

type Step =
  | { kind: 'add' }
  | { kind: 'delete' }
  | { kind: 'event'; action: InbondEventAction };

/** The response key a step produces when CBP accepts it. */
function stepKey(step: Step): string {
  if (step.kind === 'add') return 'QP:A';
  if (step.kind === 'delete') return 'QP:D';
  return `WP:${step.action}`;
}

/**
 * Accepted step keys for one in-bond number, oldest first, from the whole
 * response history. A text can hold several envelopes, so each one is
 * parsed on its own. The envelope's own application id picks the parser:
 * QT and WT both open with a '10' record, so trying the QT parser on a WT
 * envelope would misread an accepted arrival as an accepted delete.
 * Anything else (NS notices, unparseable text) is ignored.
 */
export function acceptedInbondSteps(history: string[], inBondNumber: string): string[] {
  const accepted: string[] = [];
  for (const text of history) {
    const envelopes: string[][] = [];
    for (const line of text.split(/\r?\n/).filter((l) => l.length > 0)) {
      if (line.startsWith('A') || envelopes.length === 0) envelopes.push([]);
      envelopes[envelopes.length - 1].push(line);
    }
    for (const envelope of envelopes) {
      try {
        const appId = parseBatch(envelope).appId?.trim();
        if (appId === 'QT') {
          for (const r of parseInbondResponseBatch(envelope).inBonds) {
            if (r.accepted && r.inBondNumber?.trim() === inBondNumber) accepted.push(`QP:${r.actionCode?.trim()}`);
          }
        } else if (appId === 'WT') {
          for (const e of parseInbondEventResponseBatch(envelope).events) {
            if (e.accepted && e.inBondNumber?.trim() === inBondNumber) accepted.push(`WP:${e.actionCode?.trim()}`);
          }
        }
      } catch {
        continue; // not an in-bond response envelope
      }
    }
  }
  return accepted;
}

/** The step after the last accepted one; nothing accepted (or a finished cycle) means the add. */
function nextStepIndex(steps: Step[], accepted: string[]): number {
  for (let i = accepted.length - 1; i >= 0; i -= 1) {
    const index = steps.findIndex((s) => stepKey(s) === accepted[i]);
    if (index >= 0) return (index + 1) % steps.length;
  }
  return 0;
}

// ── Payloads ───────────────────────────────────────────────

/** Domestic ports the scenarios move to (Schedule D). */
const IT_DESTINATION = '3901'; // Chicago
const TE_EXPORT_PORT = '5301'; // Houston
const DIVERSION_PORT = '2809'; // San Francisco: differs from every destination above
/** Schedule K foreign port, as in the builder's own QP-Long fixture. */
const FOREIGN_PORT = '57069';

/** YYYYMMDD applicability date as WP20 YYMMDD. */
const yymmdd = (date: string) => date.slice(2, 8);
/** YYYYMMDD applicability date as QP20 MMDDYY. */
const mmddyy = (date: string) => `${date.slice(4, 8)}${date.slice(2, 4)}`;

/** Bill number unique per scenario and per number block: MCL + id + serial tail (12). */
function billNumberFor(scenarioId: string, inBondNumber: string): string {
  return `MCL${scenarioId}${inBondNumber.slice(2, 8)}`;
}

/** ISO 6346 check digit, so the container number is well formed. */
function containerNumberFor(scenarioId: string): string {
  const body = `MCLU${scenarioId.padStart(6, '0')}`;
  const letterValue = (c: string) => {
    let v = 10;
    for (let code = 65; code < c.charCodeAt(0); code += 1) {
      v += 1;
      if (v % 11 === 0) v += 1;
    }
    return v;
  };
  let sum = 0;
  for (const [i, c] of [...body].entries()) {
    const value = /[0-9]/.test(c) ? Number(c) : letterValue(c);
    sum += value * 2 ** i;
  }
  return `${body}${(sum % 11) % 10}`;
}

function destinationFor(entryType: InbondEntryType, params: CertParams): string {
  if (entryType === '61') return IT_DESTINATION;
  if (entryType === '62') return TE_EXPORT_PORT;
  return params.districtPortOfEntry; // 63 IE: arrival port (builder note, INB-20)
}

/**
 * A QP-Long add (INB-10..12): the bill carries details, so the in-bond
 * creates its own bill for a non-automated carrier and needs no bill on
 * file in CERT. QP20 is required for QP-Long bills (INB-23).
 */
export function certInbondAdd(params: CertParams, scenarioId: string, entryType: InbondEntryType, inBondNumber: string): InbondAddInput {
  const carrier = params.inbondCarrierCode.toUpperCase();
  return {
    kind: 'add',
    entryType,
    inBondNumber,
    carrierCode: carrier,
    usPortOfDestination: destinationFor(entryType, params),
    // Schedule K for 62/63, blank for 61 (INB-20).
    portOfForeignDestination: entryType === '61' ? undefined : FOREIGN_PORT,
    valueDollars: 25000,
    bondedCarrierId: params.inbondBondedCarrierId,
    // Batteries are not FDA prior-notice goods; 63 must be 'N' (QP10 Note 3, INB-22).
    btaIndicator: 'N',
    conveyance: {
      importingCarrierCode: carrier,
      importMotCode: '11', // vessel, containerized
      countryCode: 'US',
      conveyanceName: 'MCL CERT VESSEL',
      voyageFlightTripNumber: scenarioId,
      portOfArrival: params.districtPortOfEntry,
      estimatedDateOfArrival: mmddyy(params.applicabilityDate),
    },
    bills: [
      {
        sequenceNumber: '0001',
        issuerCode: carrier,
        billNumber: billNumberFor(scenarioId, inBondNumber),
        // Filers must list themselves to receive NS notifications (INB-29).
        secondaryNotifyParties: [`${params.districtPortOfEntry}${params.filerCode}`],
        details: {
          foreignPortOfLading: FOREIGN_PORT,
          manifestQuantity: 10,
          manifestUnits: 'CTN',
          weight: 1250,
          weightUnit: 'KG',
          foreignShipper: { name: 'SHENZHEN BATTERY CO', addressLine1: '123 PUDONG AVE', addressLine2: 'SHANGHAI CN 200001' },
          consignee: { name: params.importerName, addressLine1: '100 MARKET ST', addressLine2: 'LOS ANGELES CA 90001' },
          containers: [
            {
              containerNumber: containerNumberFor(scenarioId),
              cargo: [
                {
                  // QP70 is mandatory for 62/63 (INB-11 Note 2); sent for every type.
                  commodities: [{ htsNumber: '850760', valueDollars: 25000, weight: 1200, weightUnit: 'KG' }],
                  descriptions: [{ pieceCount: 10, description: 'LITHIUM ION BATTERY PACKS', manifestUnitCode: 'CTN' }],
                  marksAndNumbers: [`MCL ${scenarioId}`],
                },
              ],
            },
          ],
        },
      },
    ],
  };
}

function eventLines(params: CertParams, entryType: InbondEntryType, inBondNumber: string, action: InbondEventAction): string[] {
  const base = {
    action,
    entryType,
    inBondNumber,
    date: yymmdd(params.applicabilityDate),
    time: '100000',
  };
  switch (action) {
    case '1': // arrival at the destination port, at the FIRMS location (INB-55)
      return buildInbondEvent({ ...base, port: destinationFor(entryType, params), firmsCode: params.inbondFirmsCode.toUpperCase() });
    case '5': // export of the whole in-bond
      return buildInbondEvent(base);
    case 'A': // transfer of liability (INB-57): SCAC, bonded id, city and state
      return buildInbondEvent({
        ...base,
        inBondCarrierCode: params.inbondCarrierCode.toUpperCase(),
        bondedCarrierId: params.inbondBondedCarrierId,
        cityName: 'LOS ANGELES',
        stateCode: 'CA',
      });
    case 'Z': // diversion request: the NEW destination port (INB-57)
      return buildInbondEvent({ ...base, port: DIVERSION_PORT, bondedCarrierId: params.inbondBondedCarrierId });
    default:
      throw new Error(`in-bond scenarios do not send action ${action}`);
  }
}

const SCENARIO_NOTES =
  "CBP's in-bond test list is not published yet; these are the steps any in-bond test needs. " +
  'Each Generate reads every attached QT and WT response and sends the next step for the current in-bond number: ' +
  'a rejected step is sent again, and after the last step is accepted the cycle starts over with the add. ' +
  'Carrier, bonded carrier id, FIRMS code and the in-bond number range come from the params card; ' +
  'bump the in-bond number counter there to start again on fresh numbers.';

function inbondScenario(id: string, title: string, entryType: InbondEntryType, steps: Step[]): Scenario {
  return {
    id,
    title,
    application: 'QP',
    kind: 'transmit',
    notes: `Steps: ${steps.map(describeStep).join(', then ')}. ${SCENARIO_NOTES}`,
    run: async (params, ctx) => {
      const needsFirms = steps.some((s) => s.kind === 'event' && s.action === '1');
      requireInbondParams(params, needsFirms);
      const inBondNumber = certInbondNumber(params, id);
      const history = ctx?.allResponseTexts ?? (ctx?.priorResponseText ? [ctx.priorResponseText] : []);
      const step = steps[nextStepIndex(steps, acceptedInbondSteps(history, inBondNumber))];
      const appId = step.kind === 'event' ? 'WP' : 'QP';
      const transactionLines =
        step.kind === 'add' ? buildInbond(certInbondAdd(params, id, entryType, inBondNumber))
        : step.kind === 'delete' ? buildInbond({ kind: 'delete', inBondNumber })
        : eventLines(params, entryType, inBondNumber, step.action);
      return buildBatch({
        sender: params.sender,
        appId,
        blocks: [{
          port: params.districtPortOfEntry,
          filerCode: params.filerCode,
          userData: scenarioTag(id),
          transactionLines,
        }],
      });
    },
  };
}

function describeStep(step: Step): string {
  if (step.kind === 'add') return 'add (QP)';
  if (step.kind === 'delete') return 'delete the whole in-bond (QP)';
  const names: Record<string, string> = { '1': 'arrive', '5': 'export', A: 'transfer of liability', Z: 'diversion request' };
  return `${names[step.action]} (WP ${step.action})`;
}

/**
 * 097: an in-bond add whose number carries the wrong MOD-7 check digit.
 * Our builder refuses it before anything is sent (WP10 Note 2, INB-56;
 * the QP side always requires the plain MOD-7 digit).
 */
function badCheckDigitScenario(): Scenario {
  const id = '097';
  return {
    id,
    title: 'In-bond: bad check digit refused before sending',
    application: 'QP',
    kind: 'reject',
    notes:
      "Client-side reject: an in-bond add whose number has the wrong MOD-7 check digit. Our builder refuses it, nothing is sent, and the refusal is kept as evidence. CBP's in-bond test list is not published yet; the number range comes from the params card.",
    run: async (params): Promise<ValidationIssue[]> => {
      requireInbondParams(params, false);
      const good = certInbondNumber(params, id);
      const wrongDigit = (computeInbondCheckDigit(good.slice(0, 8)) + 1) % 10;
      const bad = `${good.slice(0, 8)}${wrongDigit}`;
      try {
        buildInbond(certInbondAdd(params, id, '61', bad));
      } catch (err) {
        if (err instanceof RecordCodecError) {
          return err.issues.map((issue) => ({
            severity: 'F' as const,
            field: `${issue.record}.${issue.field}`,
            message: issue.message,
          }));
        }
        throw err;
      }
      throw new Error(`scenario ${id} was expected to be rejected client-side but built cleanly`);
    },
  };
}

export const INBOND_SCENARIOS: Scenario[] = [
  inbondScenario('091', 'In-bond IT 61: add, arrive', '61', [{ kind: 'add' }, { kind: 'event', action: '1' }]),
  inbondScenario('092', 'In-bond T&E 62: add, arrive, export', '62', [{ kind: 'add' }, { kind: 'event', action: '1' }, { kind: 'event', action: '5' }]),
  inbondScenario('093', 'In-bond IE 63: add, export', '63', [{ kind: 'add' }, { kind: 'event', action: '5' }]),
  inbondScenario('094', 'In-bond: add, delete the whole in-bond', '61', [{ kind: 'add' }, { kind: 'delete' }]),
  inbondScenario('095', 'In-bond: add, transfer of liability', '61', [{ kind: 'add' }, { kind: 'event', action: 'A' }]),
  inbondScenario('096', 'In-bond: add, diversion request', '62', [{ kind: 'add' }, { kind: 'event', action: 'Z' }]),
  badCheckDigitScenario(),
];
