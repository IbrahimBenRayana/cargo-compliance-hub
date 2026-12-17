/**
 * FTZ withdrawal in-bond certification scenarios (106-111), following
 * CBP's third in-bond test list (Dec 15 2026):
 *
 *   Trade: a QP adding 13 bills over six in-bonds, all FTZ withdrawals,
 *          under the bonded carrier CBP named: bills 1-3 on IB1 (61),
 *          4-5 on IB2 (62), 6-7 on IB3 (62), 8-9 on IB4 (62), 10-11 on
 *          IB5 (62), 12-13 on IB6 (63)
 *   Trade: delete IB1 from bill 1 (B); delete IB2 whole (D); arrive IB1
 *          (1); arrive and export IB3 (1, 5); export IB4 by bill 8 (6),
 *          arrive it by bill 9 (2), export it by container on bill 9 (7);
 *          arrive IB5 by container on bill 10 (3), divert it (Z), arrive
 *          it at the new destination (1); export IB6 by container (7)
 *
 * 106 to 111 are in-bonds 1 to 6. A withdrawal is always QP-Long with QP72
 * marks: the bonded carrier's SCAC is the QP10 carrier, the zone's FIRMS
 * code the QP20 importing carrier and QP20 FTZ FIRMS code, MOT 30, foreign port of lading 99999. The
 * in-bonds move to the FIRMS port CBP gave for arrivals; in-bond 5 is
 * diverted to the warehouse port and arrives there under its FIRMS code;
 * the IE leaves from the zone's port. Every bill has its own container so
 * the container events (3, 7) have one to name. No conveyance arrival by
 * CBP is needed: the goods are already in the zone. Each Generate sends
 * the next step after the last accepted one, like the ocean scenarios.
 */
import type { Scenario } from './aeBase.js';
import type { CertParams } from './params.js';
import { buildBatch, scenarioTag } from '../envelope/batch.js';
import { RecordCodecError } from '../records/codec.js';
import { formatInbondNumber } from '../inbond/checkDigit.js';
import {
  buildInbond,
  buildInbondEvent,
  type InbondAddInput,
  type InbondEntryType,
  type InbondEventAction,
} from '../inbond/builder.js';
import { acceptedInbondSteps, eventDateTime } from './inbond.js';

function issueIf(condition: boolean, field: string, message: string): void {
  if (condition) throw new RecordCodecError([{ record: 'CertParams', field, message }]);
}

// ── Numbers, bills, containers ─────────────────────────────

/** In-bond index (1-6) and bill count per scenario, as CBP listed them. */
const LAYOUT: Record<string, { offset: number; firstBol: number; bills: number }> = {
  '106': { offset: 1, firstBol: 1, bills: 3 },
  '107': { offset: 2, firstBol: 4, bills: 2 },
  '108': { offset: 3, firstBol: 6, bills: 2 },
  '109': { offset: 4, firstBol: 8, bills: 2 },
  '110': { offset: 5, firstBol: 10, bills: 2 },
  '111': { offset: 6, firstBol: 12, bills: 2 },
};

function layoutOf(scenarioId: string) {
  const layout = LAYOUT[scenarioId];
  if (!layout) throw new Error(`scenario ${scenarioId} is not an FTZ in-bond scenario`);
  return layout;
}

/** The 9-digit in-bond number: FTZ base + offset + 10 * the shared counter, then the MOD-7 check digit. */
export function certFtzInbondNumber(
  params: Pick<CertParams, 'inbondFtzNumberBase' | 'inbondNumberNext'>,
  scenarioId: string,
): string {
  const { offset } = layoutOf(scenarioId);
  issueIf(!/^[0-9]{8}$/.test(params.inbondFtzNumberBase), 'inbondFtzNumberBase', `the FTZ in-bond number base must be 8 digits, got '${params.inbondFtzNumberBase}'`);
  const serial8 = String(Number(params.inbondFtzNumberBase) + offset + 10 * params.inbondNumberNext).padStart(8, '0');
  issueIf(serial8.length > 8, 'inbondNumberNext', `the FTZ in-bond serial ${serial8} no longer fits in 8 digits; lower the counter or use a new base`);
  return formatInbondNumber(serial8);
}

/** ISO 6346 letter values: A=10 upward, skipping multiples of 11. */
const LETTER_VALUES: Record<string, number> = (() => {
  const values: Record<string, number> = {};
  let v = 10;
  for (const letter of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
    if (v % 11 === 0) v += 1;
    values[letter] = v;
    v += 1;
  }
  return values;
})();

/** ISO 6346 check digit of a 10-character owner code + serial (e.g. CSQU305438 → 3). */
export function containerCheckDigit(first10: string): number {
  let sum = 0;
  for (let i = 0; i < 10; i += 1) {
    const c = first10[i];
    sum += (/[0-9]/.test(c) ? Number(c) : LETTER_VALUES[c]) * 2 ** i;
  }
  return (sum % 11) % 10;
}

export interface FtzBill {
  issuerCode: string;
  billNumber: string;
  containerNumber: string;
  /** CBP's bill number in its list (1-13). */
  bol: number;
}

/** Container owner prefix for our test equipment (ISO 6346: three letters + 'U'). */
const CONTAINER_OWNER = 'MCLU';

/**
 * The bills of an in-bond: the zone FIRMS code as issuer, and 'F' + the
 * in-bond number + the bill's place on CBP's list, so a new number is a new
 * bill. Each sits in its own container.
 */
export function certFtzBills(params: CertParams, scenarioId: string): FtzBill[] {
  const { firstBol, bills } = layoutOf(scenarioId);
  const inBondNumber = certFtzInbondNumber(params, scenarioId);
  const issuerCode = params.inbondFtzFirmsCode.trim().toUpperCase();
  return Array.from({ length: bills }, (_, k) => {
    const bol = firstBol + k;
    const first10 = `${CONTAINER_OWNER}${inBondNumber.slice(3, 8)}${k + 1}`;
    return {
      issuerCode,
      billNumber: `F${inBondNumber}${String(bol).padStart(2, '0')}`,
      containerNumber: `${first10}${containerCheckDigit(first10)}`,
      bol,
    };
  });
}

// ── Steps ──────────────────────────────────────────────────

type Step =
  | { kind: 'add' }
  /** QP10 'B' + QP30 'D' for the first bill; QT echoes 'B'. */
  | { kind: 'deleteFromFirstBill' }
  /** A lone QP10 'D'; QT echoes 'D'. */
  | { kind: 'deleteWhole' }
  /** bill: index into the in-bond's bills, for by-bill and container events. */
  | { kind: 'event'; action: InbondEventAction; bill?: number; atWarehouse?: boolean };

/** By-bill events (2, 6) key on their bill too, so arrive by bill 8 and arrive by bill 9 are two steps. */
function stepKey(step: Step, bills: FtzBill[]): string {
  if (step.kind === 'add') return 'QP:A';
  if (step.kind === 'deleteFromFirstBill') return 'QP:B';
  if (step.kind === 'deleteWhole') return 'QP:D';
  if (step.action === '2' || step.action === '6') {
    const bill = bills[step.bill ?? 0];
    return `WP:${step.action}:${bill.issuerCode}${bill.billNumber}`;
  }
  return `WP:${step.action}`;
}

function nextStepIndex(steps: Step[], bills: FtzBill[], accepted: string[]): number {
  for (let i = accepted.length - 1; i >= 0; i -= 1) {
    const index = steps.findIndex((s) => stepKey(s, bills) === accepted[i]);
    if (index >= 0) return index + 1;
  }
  return 0;
}

// ── Payloads ───────────────────────────────────────────────

const FOREIGN_DESTINATION = '57035'; // Shanghai (Schedule K), as in the earlier lists
const PIECES = 100;

function destinationFor(entryType: InbondEntryType, params: CertParams): string {
  return entryType === '63' ? params.inbondFtzPort : params.inbondFirmsPort;
}

/** The FTZ withdrawal add: QP-Long for every bill, the zone's FIRMS code throughout. */
export function certFtzInbondAdd(params: CertParams, scenarioId: string, entryType: InbondEntryType, now?: Date): InbondAddInput {
  const firms = params.inbondFtzFirmsCode.trim().toUpperCase();
  const { date } = eventDateTime(params, now);
  return {
    kind: 'add',
    entryType,
    inBondNumber: certFtzInbondNumber(params, scenarioId),
    // The bonded carrier's SCAC; the zone FIRMS may stand in for it (INB-18) but CBP gave a carrier.
    carrierCode: params.inbondFtzCarrierCode.trim().toUpperCase(),
    usPortOfDestination: destinationFor(entryType, params),
    portOfForeignDestination: entryType === '61' ? undefined : FOREIGN_DESTINATION,
    valueDollars: 25000 * layoutOf(scenarioId).bills,
    bondedCarrierId: params.inbondFtzBondedCarrierId.trim(),
    ftzWithdrawal: true,
    btaIndicator: 'N',
    conveyance: {
      importingCarrierCode: firms,
      importMotCode: '30', // FTZ moves use truck (INB-24)
      voyageFlightTripNumber: date.slice(2, 6), // at least one character for FTZ withdrawals
      portOfArrival: params.inbondFtzPort,
      ftzFirmsCode: firms,
    },
    bills: certFtzBills(params, scenarioId).map((bill, i) => ({
      sequenceNumber: String(i + 1).padStart(4, '0'),
      issuerCode: bill.issuerCode,
      billNumber: bill.billNumber,
      // Filers must list themselves to receive NS notifications (INB-29).
      secondaryNotifyParties: [`${params.districtPortOfEntry}${params.filerCode}`],
      // The withdrawal's shipment reference (QP33 CR, INB-30), as CBP expects on warehouse and zone moves.
      references: [{ qualifier: 'CR', value: `WD${bill.billNumber}` }],
      details: {
        foreignPortOfLading: '99999', // FTZ/warehouse withdrawals only (INB-34)
        manifestQuantity: PIECES,
        manifestUnits: 'CTN',
        weight: 2000,
        weightUnit: 'KG',
        foreignShipper: { name: 'MCL CERT TEST SHIPPER', addressLine1: '100 TEST AVENUE', addressLine2: 'TORONTO ON M5V 1A1' },
        consignee: { name: 'MCL CERT TEST CONSIGNEE', addressLine1: '200 TEST STREET', addressLine2: 'ATLANTA GA 30301' },
        containers: [
          {
            containerNumber: bill.containerNumber,
            cargo: [
              {
                commodities: [{ htsNumber: '9403608081', valueDollars: 25000, weight: 2000, weightUnit: 'KG' }],
                // The paper 7512 description, line for line. The first QP71
                // carries the container total and the later lines embed their
                // own counts (QP71 Note 1, INB-47..48).
                descriptions: [
                  { pieceCount: PIECES, description: `${PIECES} CTNS WOODEN FURNITURE, KNOCKED DOWN`, manifestUnitCode: 'CTN' },
                  { description: '60 CTNS DINING CHAIRS, SOLID OAK' },
                  { description: '40 CTNS DINING TABLES, SOLID OAK' },
                ],
                marksAndNumbers: [`MCL CERT ${bill.billNumber}`], // mandatory on withdrawals (INB-48)
              },
            ],
          },
        ],
      },
    })),
  };
}

function eventLines(params: CertParams, scenarioId: string, entryType: InbondEntryType, step: Extract<Step, { kind: 'event' }>, now?: Date): string[] {
  const { action } = step;
  const inBondNumber = certFtzInbondNumber(params, scenarioId);
  const bill = certFtzBills(params, scenarioId)[step.bill ?? 0];
  const base = { action, entryType, ...eventDateTime(params, now) };
  const byBill = { billIssuerCode: bill.issuerCode, billNumber: bill.billNumber };
  const arriveAt = step.atWarehouse
    ? { port: params.inbondWarehousePort, firmsCode: params.inbondWarehouseFirmsCode.trim().toUpperCase() }
    : { port: params.inbondFirmsPort, firmsCode: params.inbondFirmsCode.trim().toUpperCase() };
  switch (action) {
    case '1': // arrive by in-bond number
      return buildInbondEvent({ ...base, inBondNumber, ...arriveAt });
    case '2': // arrive by bill
      return buildInbondEvent({ ...base, ...byBill, ...arriveAt });
    case '3': // arrive by container on a bill
      return buildInbondEvent({ ...base, inBondNumber, ...byBill, containerNumber: bill.containerNumber, ...arriveAt });
    case '5': // export by in-bond number
      return buildInbondEvent({ ...base, inBondNumber });
    case '6': // export by bill
      return buildInbondEvent({ ...base, ...byBill });
    case '7': // export by container on a bill
      return buildInbondEvent({ ...base, inBondNumber, ...byBill, containerNumber: bill.containerNumber });
    case 'Z': // diversion: the NEW destination (INB-57)
      return buildInbondEvent({ ...base, inBondNumber, port: params.inbondWarehousePort, bondedCarrierId: params.inbondFtzBondedCarrierId.trim() });
    default:
      throw new Error(`FTZ in-bond scenarios do not send action ${action}`);
  }
}

function requireFtzParams(params: CertParams, entryType: InbondEntryType, steps: Step[]): void {
  issueIf(!/^[A-Z0-9]{4}$/i.test(params.inbondFtzFirmsCode.trim()), 'inbondFtzFirmsCode', "set the zone's FIRMS code CBP named on the params card");
  issueIf(!/^[0-9]{4}$/.test(params.inbondFtzPort), 'inbondFtzPort', "set the zone's port (Schedule D) on the params card");
  issueIf(params.inbondFtzBondedCarrierId.trim() === '', 'inbondFtzBondedCarrierId', 'set the FTZ bonded carrier id CBP named on the params card');
  issueIf(!/^[A-Z0-9]{4}$/i.test(params.inbondFtzCarrierCode.trim()), 'inbondFtzCarrierCode', "set the FTZ bonded carrier's SCAC CBP named on the params card");
  if (entryType !== '63') {
    issueIf(!/^[0-9]{4}$/.test(params.inbondFirmsPort), 'inbondFirmsPort', "set the FIRMS code's port (Schedule D) on the params card: the FTZ in-bonds go there");
  }
  const arrives = steps.some((s) => s.kind === 'event' && ['1', '2', '3'].includes(s.action) && !s.atWarehouse);
  if (arrives) issueIf(!/^[A-Z0-9]{4}$/i.test(params.inbondFirmsCode), 'inbondFirmsCode', 'set the FIRMS code for arrivals on the params card');
  if (steps.some((s) => s.kind === 'event' && (s.atWarehouse || s.action === 'Z'))) {
    issueIf(!/^[A-Z0-9]{4}$/i.test(params.inbondWarehouseFirmsCode.trim()), 'inbondWarehouseFirmsCode', "set the warehouse FIRMS code CBP named on the params card: in-bond 5 is diverted there");
    issueIf(!/^[0-9]{4}$/.test(params.inbondWarehousePort), 'inbondWarehousePort', "set the warehouse's port (Schedule D) on the params card");
  }
}

function describeStep(step: Step): string {
  if (step.kind === 'add') return 'add (QP-Long FTZ withdrawal)';
  if (step.kind === 'deleteFromFirstBill') return 'delete from the first bill (QP B)';
  if (step.kind === 'deleteWhole') return 'delete the whole in-bond (QP D)';
  const names: Record<string, string> = {
    '1': step.atWarehouse ? 'arrive at the new destination' : 'arrive',
    '2': 'arrive by bill',
    '3': 'arrive by container',
    '5': 'export',
    '6': 'export by bill',
    '7': 'export by container',
    Z: 'divert',
  };
  return `${names[step.action]} (WP ${step.action})`;
}

const NOTES =
  "From CBP's FTZ withdrawal in-bond list (Dec 15 2026). No conveyance arrival is needed. Each Generate reads every attached QT and WT " +
  'and sends the next step for this in-bond: a rejected step is sent again, and once every step is accepted Generate stops. The zone FIRMS code ' +
  'and port, the warehouse FIRMS code and port, the bonded carrier and the number base come from the params card; query each new number in CERT first.';

function ftzScenario(id: string, title: string, entryType: InbondEntryType, steps: Step[]): Scenario {
  return {
    id,
    title,
    application: 'QP',
    kind: 'transmit',
    notes: `Steps: ${steps.map(describeStep).join(', then ')}. ${NOTES}`,
    run: async (params, ctx) => {
      requireFtzParams(params, entryType, steps);
      const inBondNumber = certFtzInbondNumber(params, id);
      const bills = certFtzBills(params, id);
      const history = ctx?.allResponseTexts ?? (ctx?.priorResponseText ? [ctx.priorResponseText] : []);
      const index = nextStepIndex(steps, bills, acceptedInbondSteps(history, inBondNumber, bills, { keyByBill: true }));
      issueIf(
        index >= steps.length,
        'inbondNumberNext',
        `every step of in-bond ${inBondNumber} is accepted; bump the in-bond number counter on the params card to run it again`,
      );
      const step = steps[index];
      let appId = 'QP';
      let transactionLines: string[];
      if (step.kind === 'add') {
        transactionLines = buildInbond(certFtzInbondAdd(params, id, entryType, ctx?.now));
      } else if (step.kind === 'deleteFromFirstBill') {
        const [first] = bills;
        transactionLines = buildInbond({ kind: 'deleteBill', inBondNumber, bills: [{ sequenceNumber: '0001', issuerCode: first.issuerCode, billNumber: first.billNumber }] });
      } else if (step.kind === 'deleteWhole') {
        transactionLines = buildInbond({ kind: 'delete', inBondNumber });
      } else {
        appId = 'WP';
        transactionLines = eventLines(params, id, entryType, step, ctx?.now);
      }
      return buildBatch({
        sender: params.sender,
        appId,
        blocks: [{ port: params.districtPortOfEntry, filerCode: params.filerCode, userData: scenarioTag(id), transactionLines }],
      });
    },
  };
}

const add: Step = { kind: 'add' };
const ev = (action: InbondEventAction, bill?: number, atWarehouse?: boolean): Step => ({ kind: 'event', action, bill, atWarehouse });

export const INBOND_FTZ_SCENARIOS: Scenario[] = [
  ftzScenario('106', 'FTZ in-bond 1, IT 61 (bills 1-3): add, delete from bill 1, arrive', '61', [add, { kind: 'deleteFromFirstBill' }, ev('1')]),
  ftzScenario('107', 'FTZ in-bond 2, T&E 62 (bills 4-5): add, delete', '62', [add, { kind: 'deleteWhole' }]),
  ftzScenario('108', 'FTZ in-bond 3, T&E 62 (bills 6-7): add, arrive, export', '62', [add, ev('1'), ev('5')]),
  // Bill 8 arrives before it is exported: CBP CERT rejects an export dated before the arrival (166).
  ftzScenario('109', 'FTZ in-bond 4, T&E 62 (bills 8-9): add, arrive by bill 8, export by bill 8, arrive by bill 9, export by container on bill 9', '62', [add, ev('2', 0), ev('6', 0), ev('2', 1), ev('7', 1)]),
  ftzScenario('110', 'FTZ in-bond 5, T&E 62 (bills 10-11): add, arrive by container on bill 10, divert, arrive at the new destination', '62', [add, ev('3', 0), ev('Z'), ev('1', 0, true)]),
  ftzScenario('111', 'FTZ in-bond 6, IE 63 (bills 12-13): add, export by container on bill 12', '63', [add, ev('7', 0)]),
];
