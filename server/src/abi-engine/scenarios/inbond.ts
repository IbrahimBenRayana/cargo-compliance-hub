/**
 * In-bond certification scenarios (091-098), following CBP's in-bond test
 * list (Dec 15 2026):
 *
 *   CBP:   seven ocean bills on file, no in-bonds (port of unlading 4601)
 *   Trade: a QP adding one in-bond to each bill, under the bonded carrier
 *          CBP named: IB1 type 61, IB2 type 63, IB3 to IB7 type 62
 *          (IB4 and IB5 for the full bill quantity)
 *   CBP:   arrive the conveyance
 *   Trade: IB2 export (5); IB3 arrive (1), export (5); IB4 and IB5 arrive
 *          by bill (2), export by bill (6); IB6 divert (Z), arrive at the
 *          new destination (1), export (5); IB7 transfer liability to the
 *          second bonded carrier (A), arrive (1), export (5)
 *
 * 091 to 097 are in-bonds 1 to 7; 098 is the client-side bad check digit.
 * Each Generate emits ONE batch (one application id per batch): a QP batch
 * for the add, a WP batch for an event. The step follows the last ACCEPTED
 * step for the current in-bond (by number, or by bill for the by-bill
 * actions 2 and 6, whose WT echoes the bill), a rejected step is retried,
 * and once every step is accepted Generate refuses until the in-bond
 * number counter is bumped. The operator waits for CBP to arrive the
 * conveyance between the adds and the events.
 *
 * Every add is QP-Short: the bills are on file, so no conveyance and no
 * bill details, for the full bill quantity. The bills, carriers, bonded
 * ids, FIRMS code, arrival port and in-bond number range come from the
 * cert params card.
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

/** 091 to 098 draw serials base+1 .. base+8; inbondNumberNext moves the block by 10. */
const SCENARIO_OFFSETS: Record<string, number> = {
  '091': 1, '092': 2, '093': 3, '094': 4, '095': 5, '096': 6, '097': 7, '098': 8,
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

// ── Params ─────────────────────────────────────────────────

/** The seven bills CBP put on file, in CBP's order. */
function certBills(params: CertParams): string[] {
  return params.inbondBills.split(/[\s,]+/).map((b) => b.trim().toUpperCase()).filter((b) => b.length > 0);
}

/** The bill CBP put on file for a scenario: 091 is in-bond 1, 097 in-bond 7. */
function billFor(params: CertParams, scenarioId: string): { issuerCode: string; billNumber: string } {
  const bill = certBills(params)[Number(scenarioId) - 91];
  return { issuerCode: bill.slice(0, 4), billNumber: bill.slice(4) };
}

/** The params a scenario cannot run without, checked up front. */
function requireInbondParams(params: CertParams, steps: Step[], entryType: InbondEntryType): void {
  issueIf(!/^[A-Z0-9]{2,4}$/i.test(params.inbondCarrierCode), 'inbondCarrierCode', 'set the in-bond carrier CBP named for the test on the params card');
  issueIf(params.inbondBondedCarrierId.trim() === '', 'inbondBondedCarrierId', 'set the bonded carrier id CBP named for the test on the params card');
  const bills = certBills(params);
  issueIf(
    bills.length !== 7 || bills.some((b) => !/^[A-Z0-9]{5,16}$/.test(b)),
    'inbondBills',
    `set the seven bills CBP put on file (issuer SCAC and bill number, comma separated) on the params card; got ${bills.length}`,
  );
  if (entryType === '63') {
    issueIf(!/^[0-9]{4}$/.test(params.inbondArrivalPort), 'inbondArrivalPort', 'set the port the bills were manifested to (Schedule D) on the params card');
  }
  if (steps.some((s) => s.kind === 'event' && ARRIVALS.has(s.action))) {
    issueIf(!/^[A-Z0-9]{4}$/i.test(params.inbondFirmsCode), 'inbondFirmsCode', 'set the FIRMS code for arrivals on the params card');
  }
  if (entryType === '62') {
    issueIf(!/^[0-9]{4}$/.test(params.inbondFirmsPort), 'inbondFirmsPort', "set the FIRMS code's port (Schedule D) on the params card: T&E in-bonds go there");
  }
  if (steps.some((s) => s.kind === 'event' && s.action === 'A')) {
    issueIf(!/^[A-Z0-9]{2,4}$/i.test(params.inbondTransferCarrierCode), 'inbondTransferCarrierCode', 'set the carrier taking liability in the transfer on the params card');
    issueIf(params.inbondTransferBondedCarrierId.trim() === '', 'inbondTransferBondedCarrierId', 'set the bonded carrier id taking liability in the transfer on the params card');
  }
}

// ── Steps ──────────────────────────────────────────────────

const ARRIVALS = new Set<InbondEventAction>(['1', '2']);
const BY_BILL = new Set<InbondEventAction>(['2', '6']);

type Step =
  | { kind: 'add' }
  /** atDiversionPort: the arrival after an accepted diversion is at the new destination. */
  | { kind: 'event'; action: InbondEventAction; atDiversionPort?: boolean };

/** The response key a step produces when CBP accepts it. */
function stepKey(step: Step): string {
  return step.kind === 'add' ? 'QP:A' : `WP:${step.action}`;
}

/**
 * Accepted step keys for one in-bond, oldest first, from the whole
 * response history. A text can hold several envelopes, so each one is
 * parsed on its own. The envelope's own application id picks the parser:
 * QT and WT both open with a '10' record, so trying the QT parser on a WT
 * envelope would misread an accepted arrival as an accepted delete.
 * By-bill events (2, 6) echo the bill rather than the in-bond number, so
 * they count by bill, but only after this number's add was accepted: a
 * bill keeps its old answers when the counter moves to a new number.
 * With keyByBill, a by-bill step's key also names the bill (WP:2:ISSUERBILL).
 * Anything else (NS notices, unparseable text) is ignored.
 */
export function acceptedInbondSteps(
  history: string[],
  inBondNumber: string,
  bill?: { issuerCode: string; billNumber: string } | Array<{ issuerCode: string; billNumber: string }>,
  options: { keyByBill?: boolean } = {},
): string[] {
  const bills = bill === undefined ? [] : Array.isArray(bill) ? bill : [bill];
  const accepted: string[] = [];
  let added = false;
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
            if (!r.accepted || r.inBondNumber?.trim() !== inBondNumber) continue;
            const action = r.actionCode?.trim();
            accepted.push(`QP:${action}`);
            if (action === 'A') added = true;
          }
        } else if (appId === 'WT') {
          for (const e of parseInbondEventResponseBatch(envelope).events) {
            if (!e.accepted) continue;
            const action = e.actionCode?.trim() ?? '';
            const byNumber = e.inBondNumber?.trim() === inBondNumber;
            const byBill =
              added &&
              BY_BILL.has(action as InbondEventAction) &&
              bills.some((b) => e.billIssuerCode?.trim() === b.issuerCode && e.billNumber?.trim() === b.billNumber);
            if (!byNumber && !byBill) continue;
            // keyByBill tells two by-bill steps with the same action apart (FTZ 109 arrives bill 8, then bill 9).
            const billKey = options.keyByBill && BY_BILL.has(action as InbondEventAction) ? `:${e.billIssuerCode?.trim() ?? ''}${e.billNumber?.trim() ?? ''}` : '';
            accepted.push(`WP:${action}${billKey}`);
          }
        }
      } catch {
        continue; // not an in-bond response envelope
      }
    }
  }
  return accepted;
}

/** The step after the last accepted one; nothing accepted means the add; past the end means done. */
function nextStepIndex(steps: Step[], accepted: string[]): number {
  for (let i = accepted.length - 1; i >= 0; i -= 1) {
    const index = steps.findIndex((s) => stepKey(s) === accepted[i]);
    if (index >= 0) return index + 1;
  }
  return 0;
}

// ── Payloads ───────────────────────────────────────────────

/**
 * Destinations (Schedule D). CBP left them to us but gave FIRMS codes by
 * port, so every in-bond that arrives (the T&E 62s) goes to the FIRMS
 * code's port, and in-bond 6 starts elsewhere and is diverted there.
 */
const IT_DESTINATION = '3901'; // Chicago: the IT 61 is never arrived in the test
const PRE_DIVERSION_DESTINATION = '5301'; // Houston: in-bond 6 before its diversion
/** Schedule K foreign destination for the 62 and 63 exports. */
const FOREIGN_PORT = '57035'; // Shanghai
/** Where the transfer of liability happens: the port the bills arrived at. */
const TRANSFER_CITY = { cityName: 'NEWARK', stateCode: 'NJ' };

/** YYYYMMDD applicability date as WP20 YYMMDD. */
const yymmdd = (date: string) => date.slice(2, 8);

/**
 * WP20 event date (YYMMDD) and time (HHMMSS): the run clock in New York
 * time, where the test bills arrived, so CBP sees events after the in-bond
 * exists; without a clock, the applicability date at 10:00 (dry runs).
 */
export function eventDateTime(params: CertParams, now?: Date): { date: string; time: string } {
  if (!now) return { date: yymmdd(params.applicabilityDate), time: '100000' };
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York', year: '2-digit', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).formatToParts(now).map((p) => [p.type, p.value]),
  );
  return { date: `${parts.year}${parts.month}${parts.day}`, time: `${parts.hour}${parts.minute}${parts.second}` };
}

function destinationFor(entryType: InbondEntryType, params: CertParams, scenarioId: string): string {
  if (entryType === '61') return IT_DESTINATION;
  if (entryType === '62') return scenarioId === DIVERTED_SCENARIO ? PRE_DIVERSION_DESTINATION : params.inbondFirmsPort;
  return params.inbondArrivalPort; // 63 IE: exported from where it arrived (INB-20)
}

/** In-bond 6: diverted to the FIRMS code's port. */
const DIVERTED_SCENARIO = '096';

/**
 * A QP-Short add (INB-27): the bill is on file, so only the bill and our
 * own second notify party; no in-bond quantity means the full bill
 * quantity, which CBP asked for on IB4 and IB5.
 */
export function certInbondAdd(params: CertParams, scenarioId: string, entryType: InbondEntryType, inBondNumber: string): InbondAddInput {
  return {
    kind: 'add',
    entryType,
    inBondNumber,
    carrierCode: params.inbondCarrierCode.toUpperCase(),
    usPortOfDestination: destinationFor(entryType, params, scenarioId),
    // Schedule K for 62/63, blank for 61 (INB-20).
    portOfForeignDestination: entryType === '61' ? undefined : FOREIGN_PORT,
    valueDollars: 25000,
    bondedCarrierId: params.inbondBondedCarrierId,
    // 63 must be 'N' (QP10 Note 3, INB-22); the test cargo is not FDA goods.
    btaIndicator: 'N',
    bills: [
      {
        sequenceNumber: '0001',
        ...billFor(params, scenarioId),
        // Filers must list themselves to receive NS notifications (INB-29).
        secondaryNotifyParties: [`${params.districtPortOfEntry}${params.filerCode}`],
      },
    ],
  };
}

function eventLines(params: CertParams, scenarioId: string, entryType: InbondEntryType, inBondNumber: string, step: Extract<Step, { kind: 'event' }>, now?: Date): string[] {
  const { action } = step;
  const base = { action, entryType, ...eventDateTime(params, now) };
  const byNumber = { ...base, inBondNumber };
  const byBill = (() => {
    const bill = billFor(params, scenarioId);
    return { ...base, billIssuerCode: bill.issuerCode, billNumber: bill.billNumber };
  })();
  const firmsCode = params.inbondFirmsCode.toUpperCase();
  const arrivalPort = step.atDiversionPort ? params.inbondFirmsPort : destinationFor(entryType, params, scenarioId);
  switch (action) {
    case '1': // arrival by in-bond number, at the FIRMS location (INB-55)
      return buildInbondEvent({ ...byNumber, port: arrivalPort, firmsCode });
    case '2': // arrival by bill
      return buildInbondEvent({ ...byBill, port: arrivalPort, firmsCode });
    case '5': // export by in-bond number
      return buildInbondEvent(byNumber);
    case '6': // export by bill
      return buildInbondEvent(byBill);
    case 'A': // transfer of liability to the second carrier (INB-57)
      return buildInbondEvent({
        ...byNumber,
        inBondCarrierCode: params.inbondTransferCarrierCode.toUpperCase(),
        bondedCarrierId: params.inbondTransferBondedCarrierId,
        ...TRANSFER_CITY,
      });
    case 'Z': // diversion request: the NEW destination port (INB-57)
      return buildInbondEvent({ ...byNumber, port: params.inbondFirmsPort, bondedCarrierId: params.inbondBondedCarrierId });
    default:
      throw new Error(`in-bond scenarios do not send action ${action}`);
  }
}

const SCENARIO_NOTES =
  "From CBP's in-bond test list (Dec 15 2026). Send all seven adds first, then wait for CBP to arrive the conveyance before any event. " +
  'Each Generate reads every attached QT and WT response and sends the next step for this in-bond: a rejected step is sent again, ' +
  'and once every step is accepted Generate stops. Bills, carriers, bonded ids, FIRMS code and its port, arrival port and the in-bond number range ' +
  'come from the params card; bump the in-bond number counter there to start again on fresh numbers.';

function inbondScenario(id: string, title: string, entryType: InbondEntryType, steps: Step[]): Scenario {
  return {
    id,
    title,
    application: 'QP',
    kind: 'transmit',
    notes: `Steps: ${steps.map(describeStep).join(', then ')}. ${SCENARIO_NOTES}`,
    run: async (params, ctx) => {
      requireInbondParams(params, steps, entryType);
      const inBondNumber = certInbondNumber(params, id);
      const history = ctx?.allResponseTexts ?? (ctx?.priorResponseText ? [ctx.priorResponseText] : []);
      const index = nextStepIndex(steps, acceptedInbondSteps(history, inBondNumber, billFor(params, id)));
      issueIf(
        index >= steps.length,
        'inbondNumberNext',
        `every step of in-bond ${inBondNumber} is accepted; bump the in-bond number counter on the params card to run it again`,
      );
      const step = steps[index];
      const appId = step.kind === 'event' ? 'WP' : 'QP';
      const transactionLines =
        step.kind === 'add'
          ? buildInbond(certInbondAdd(params, id, entryType, inBondNumber))
          : eventLines(params, id, entryType, inBondNumber, step, ctx?.now);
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
  const names: Record<string, string> = {
    '1': step.atDiversionPort ? 'arrive at the new destination' : 'arrive',
    '2': 'arrive by bill',
    '5': 'export',
    '6': 'export by bill',
    A: 'transfer of liability',
    Z: 'diversion request',
  };
  return `${names[step.action]} (WP ${step.action})`;
}

/**
 * 098: an in-bond add whose number carries the wrong MOD-7 check digit.
 * Our builder refuses it before anything is sent (WP10 Note 2, INB-56;
 * the QP side always requires the plain MOD-7 digit).
 */
function badCheckDigitScenario(): Scenario {
  const id = '098';
  return {
    id,
    title: 'In-bond: bad check digit refused before sending',
    application: 'QP',
    kind: 'reject',
    notes:
      "Client-side reject: an in-bond add whose number has the wrong MOD-7 check digit. Our builder refuses it, nothing is sent, and the refusal is kept as evidence. Not part of CBP's test list.",
    run: async (params): Promise<ValidationIssue[]> => {
      issueIf(!/^[A-Z0-9]{2,4}$/i.test(params.inbondCarrierCode), 'inbondCarrierCode', 'set the in-bond carrier on the params card');
      const good = certInbondNumber(params, id);
      const wrongDigit = (computeInbondCheckDigit(good.slice(0, 8)) + 1) % 10;
      const bad = `${good.slice(0, 8)}${wrongDigit}`;
      try {
        buildInbond(certInbondAdd(params, '091', '61', bad));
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

const add: Step = { kind: 'add' };
const ev = (action: InbondEventAction, atDiversionPort?: boolean): Step => ({ kind: 'event', action, atDiversionPort });

export const INBOND_SCENARIOS: Scenario[] = [
  inbondScenario('091', 'In-bond 1, IT 61: add', '61', [add]),
  inbondScenario('092', 'In-bond 2, IE 63: add, export', '63', [add, ev('5')]),
  inbondScenario('093', 'In-bond 3, T&E 62: add, arrive, export', '62', [add, ev('1'), ev('5')]),
  inbondScenario('094', 'In-bond 4, T&E 62 (full bill): add, arrive by bill, export by bill', '62', [add, ev('2'), ev('6')]),
  inbondScenario('095', 'In-bond 5, T&E 62 (full bill): add, arrive by bill, export by bill', '62', [add, ev('2'), ev('6')]),
  inbondScenario('096', 'In-bond 6, T&E 62: add, divert, arrive at the new destination, export', '62', [add, ev('Z'), ev('1', true), ev('5')]),
  inbondScenario('097', 'In-bond 7, T&E 62: add, transfer liability, arrive, export', '62', [add, ev('A'), ev('1'), ev('5')]),
  badCheckDigitScenario(),
];
