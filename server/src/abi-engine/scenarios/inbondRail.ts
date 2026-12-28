/**
 * Rail sub-leg in-bond certification scenarios (112-118), following CBP's
 * fourth in-bond test list (Dec 17 2026):
 *
 *   CBP:   seven rail bills on file, each already arrived at its in-bond
 *          destination on a paperless 'V' in-bond
 *   Trade: a QP adding a subsequent in-bond to each bill under the rail
 *          carrier's bonded id: IB1 type 61, IB2 type 63, IB3 to IB7 type
 *          62 (IB3 nominating four second notify parties, IB4 and IB5 for
 *          the full bill quantity)
 *   Trade: delete IB1 from bill 1 (QP B); IB2 export (5); IB3 arrive (1),
 *          export (5); IB4 arrive by bill (2), export by bill (6); IB5
 *          arrive by bill (2), export by container (7); IB6 divert (Z),
 *          arrive at the new destination (1), export (5); IB7 transfer
 *          liability to the second bonded carrier (A), arrive (1), export (5)
 *
 * 112 to 118 are sub-legs 1 to 7. Every add is QP-Short (the bills are on
 * file): QP10, QP30 carrying the prior in-bond number (INB-27), and QP32.
 * No QP20: for a QP-Short it is sent for Air only (INB-12, INB-26). No
 * quantity means the full bill quantity. Destinations follow the ocean
 * list: the IT to Chicago, the T&Es to the FIRMS code's port, IB6 first to
 * Houston and then diverted there, and the IE leaves from where the bills
 * arrived. Each Generate sends the next step after the last accepted one.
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

// ── Numbers and bills ──────────────────────────────────────

const RAIL_IDS = ['112', '113', '114', '115', '116', '117', '118'];

function legOf(scenarioId: string): number {
  const index = RAIL_IDS.indexOf(scenarioId);
  if (index < 0) throw new Error(`scenario ${scenarioId} is not a rail sub-leg scenario`);
  return index; // 0-based: sub-leg 1 is 0
}

/** The 9-digit in-bond number: rail base + sub-leg + 10 * the shared counter, then the MOD-7 check digit. */
export function certRailInbondNumber(
  params: Pick<CertParams, 'inbondRailNumberBase' | 'inbondNumberNext'>,
  scenarioId: string,
): string {
  const offset = legOf(scenarioId) + 1;
  issueIf(!/^[0-9]{8}$/.test(params.inbondRailNumberBase), 'inbondRailNumberBase', `the rail in-bond number base must be 8 digits, got '${params.inbondRailNumberBase}'`);
  const serial8 = String(Number(params.inbondRailNumberBase) + offset + 10 * params.inbondNumberNext).padStart(8, '0');
  issueIf(serial8.length > 8, 'inbondNumberNext', `the rail in-bond serial ${serial8} no longer fits in 8 digits; lower the counter or use a new base`);
  return formatInbondNumber(serial8);
}

export interface RailBill {
  issuerCode: string;
  billNumber: string;
  /** The paperless in-bond the bill arrived on (QP30 57-68). */
  previousInBondNumber: string;
}

/** CBP's rail bills, "SCACBILL/PRIOR" comma separated, spaces around the slash tolerated. */
export function certRailBills(params: Pick<CertParams, 'inbondRailBills'>): RailBill[] {
  return params.inbondRailBills
    .split(',')
    .map((entry) => entry.trim().toUpperCase())
    .filter((entry) => entry.length > 0)
    .map((entry) => {
      const [bill, prior = ''] = entry.split('/').map((s) => s.trim());
      return { issuerCode: bill.slice(0, 4), billNumber: bill.slice(4), previousInBondNumber: prior };
    });
}

function railSnps(params: CertParams): string[] {
  return params.inbondRailSnpCodes.split(',').map((s) => s.trim().toUpperCase()).filter((s) => s.length > 0);
}

// ── Steps ──────────────────────────────────────────────────

type Step =
  | { kind: 'add' }
  /** QP10 'B' + QP30 'D' on the bill; QT echoes 'B'. */
  | { kind: 'deleteFromBill' }
  | { kind: 'event'; action: InbondEventAction; atDiversionPort?: boolean };

function stepKey(step: Step): string {
  if (step.kind === 'add') return 'QP:A';
  if (step.kind === 'deleteFromBill') return 'QP:B';
  return `WP:${step.action}`;
}

function nextStepIndex(steps: Step[], accepted: string[]): number {
  for (let i = accepted.length - 1; i >= 0; i -= 1) {
    const index = steps.findIndex((s) => stepKey(s) === accepted[i]);
    if (index >= 0) return index + 1;
  }
  return 0;
}

// ── Payloads ───────────────────────────────────────────────

const IT_DESTINATION = '3901'; // Chicago: the IT 61 is deleted, never arrived
const PRE_DIVERSION_DESTINATION = '5301'; // Houston: sub-leg 6 before its diversion
const FOREIGN_PORT = '57035'; // Shanghai (Schedule K), as in the earlier lists
/** Where the transfer of liability happens: Port Huron (3802), where the prior in-bonds arrived. */
const TRANSFER_CITY = { cityName: 'PORT HURON', stateCode: 'MI' };
const DIVERTED_SCENARIO = '117';
const SNP_SCENARIO = '114';

function destinationFor(entryType: InbondEntryType, params: CertParams, scenarioId: string): string {
  if (entryType === '61') return IT_DESTINATION;
  if (entryType === '62') return scenarioId === DIVERTED_SCENARIO ? PRE_DIVERSION_DESTINATION : params.inbondFirmsPort;
  return params.inbondRailArrivalPort;
}

/** The sub-leg add: QP-Short on the bill CBP put on file, naming the in-bond it arrived on. */
export function certRailInbondAdd(params: CertParams, scenarioId: string, entryType: InbondEntryType): InbondAddInput {
  const bill = certRailBills(params)[legOf(scenarioId)];
  const ownSnp = `${params.districtPortOfEntry}${params.filerCode}`;
  return {
    kind: 'add',
    entryType,
    inBondNumber: certRailInbondNumber(params, scenarioId),
    carrierCode: params.inbondRailCarrierCode.trim().toUpperCase(),
    usPortOfDestination: destinationFor(entryType, params, scenarioId),
    portOfForeignDestination: entryType === '61' ? undefined : FOREIGN_PORT,
    valueDollars: 25000,
    bondedCarrierId: params.inbondRailBondedCarrierId.trim(),
    btaIndicator: 'N', // 63 must be 'N' (INB-22); the test cargo is not FDA goods
    bills: [
      {
        sequenceNumber: '0001',
        issuerCode: bill.issuerCode,
        billNumber: bill.billNumber,
        previousInBondNumber: bill.previousInBondNumber,
        // Sub-leg 3 nominates the four parties CBP named (ours among them); the rest name us (INB-29).
        secondaryNotifyParties: scenarioId === SNP_SCENARIO ? railSnps(params) : [ownSnp],
      },
    ],
  };
}

function eventLines(params: CertParams, scenarioId: string, entryType: InbondEntryType, step: Extract<Step, { kind: 'event' }>, now?: Date): string[] {
  const { action } = step;
  const inBondNumber = certRailInbondNumber(params, scenarioId);
  const bill = certRailBills(params)[legOf(scenarioId)];
  const base = { action, entryType, ...eventDateTime(params, now) };
  const byBill = { billIssuerCode: bill.issuerCode, billNumber: bill.billNumber };
  const firmsCode = params.inbondFirmsCode.trim().toUpperCase();
  const arrivalPort = step.atDiversionPort ? params.inbondFirmsPort : destinationFor(entryType, params, scenarioId);
  switch (action) {
    case '1':
      return buildInbondEvent({ ...base, inBondNumber, port: arrivalPort, firmsCode });
    case '2':
      return buildInbondEvent({ ...base, ...byBill, port: arrivalPort, firmsCode });
    case '5':
      return buildInbondEvent({ ...base, inBondNumber });
    case '6':
      return buildInbondEvent({ ...base, ...byBill });
    case '7': {
      const containerNumber = params.inbondRailContainerNumber.trim().toUpperCase();
      issueIf(containerNumber === '', 'inbondRailContainerNumber', 'set the container on rail bill 5 on the params card: the export by container (7) names it');
      return buildInbondEvent({ ...base, inBondNumber, ...byBill, containerNumber });
    }
    case 'A':
      return buildInbondEvent({
        ...base,
        inBondNumber,
        inBondCarrierCode: params.inbondRailTransferCarrierCode.trim().toUpperCase(),
        bondedCarrierId: params.inbondRailTransferBondedCarrierId.trim(),
        ...TRANSFER_CITY,
      });
    case 'Z':
      return buildInbondEvent({ ...base, inBondNumber, port: params.inbondFirmsPort, bondedCarrierId: params.inbondRailBondedCarrierId.trim() });
    default:
      throw new Error(`rail in-bond scenarios do not send action ${action}`);
  }
}

function requireRailParams(params: CertParams, scenarioId: string, steps: Step[]): void {
  const bills = certRailBills(params);
  issueIf(
    bills.length !== 7 || bills.some((b) => !/^[A-Z0-9]{5,16}$/.test(b.issuerCode + b.billNumber) || !/^[A-Z0-9]{9,12}$/.test(b.previousInBondNumber)),
    'inbondRailBills',
    `set CBP's seven rail bills on the params card as SCAC+bill/prior in-bond, comma separated; got ${bills.length}`,
  );
  issueIf(!/^[A-Z0-9]{2,4}$/i.test(params.inbondRailCarrierCode.trim()), 'inbondRailCarrierCode', 'set the rail in-bond carrier CBP named on the params card');
  issueIf(params.inbondRailBondedCarrierId.trim() === '', 'inbondRailBondedCarrierId', 'set the rail bonded carrier id CBP named on the params card');
  issueIf(!/^[0-9]{4}$/.test(params.inbondRailArrivalPort), 'inbondRailArrivalPort', 'set the port the rail bills arrived at (Schedule D) on the params card');
  issueIf(!/^[0-9]{4}$/.test(params.inbondFirmsPort), 'inbondFirmsPort', "set the FIRMS code's port (Schedule D) on the params card: the T&E sub-legs go there");
  if (steps.some((s) => s.kind === 'event' && (s.action === '1' || s.action === '2'))) {
    issueIf(!/^[A-Z0-9]{4}$/i.test(params.inbondFirmsCode), 'inbondFirmsCode', 'set the FIRMS code for arrivals on the params card');
  }
  if (scenarioId === SNP_SCENARIO) {
    const snps = railSnps(params);
    issueIf(snps.length === 0 || snps.length > 4, 'inbondRailSnpCodes', 'set the one to four second notify parties CBP named for sub-leg 3 on the params card');
  }
  if (steps.some((s) => s.kind === 'event' && s.action === 'A')) {
    issueIf(!/^[A-Z0-9]{2,4}$/i.test(params.inbondRailTransferCarrierCode.trim()), 'inbondRailTransferCarrierCode', 'set the carrier taking liability in the rail transfer on the params card');
    issueIf(params.inbondRailTransferBondedCarrierId.trim() === '', 'inbondRailTransferBondedCarrierId', 'set the bonded carrier id taking liability in the rail transfer on the params card');
  }
}

function describeStep(step: Step): string {
  if (step.kind === 'add') return 'add a subsequent in-bond (QP-Short)';
  if (step.kind === 'deleteFromBill') return 'delete from the bill (QP B)';
  const names: Record<string, string> = {
    '1': step.atDiversionPort ? 'arrive at the new destination' : 'arrive',
    '2': 'arrive by bill',
    '5': 'export',
    '6': 'export by bill',
    '7': 'export by container',
    A: 'transfer of liability',
    Z: 'divert',
  };
  return `${names[step.action]} (WP ${step.action})`;
}

const NOTES =
  "From CBP's rail sub-leg in-bond list (Dec 17 2026). The bills are already arrived on their prior in-bonds, so no conveyance arrival is needed. " +
  'Each Generate reads every attached QT and WT and sends the next step for this in-bond: a rejected step is sent again, and once every step is ' +
  'accepted Generate stops. The rail bills and prior in-bonds, carriers, bonded ids, notify parties, container and the number base come from the params card.';

function railScenario(id: string, title: string, entryType: InbondEntryType, steps: Step[]): Scenario {
  return {
    id,
    title,
    application: 'QP',
    kind: 'transmit',
    notes: `Steps: ${steps.map(describeStep).join(', then ')}. ${NOTES}`,
    run: async (params, ctx) => {
      requireRailParams(params, id, steps);
      const inBondNumber = certRailInbondNumber(params, id);
      const bill = certRailBills(params)[legOf(id)];
      const history = ctx?.allResponseTexts ?? (ctx?.priorResponseText ? [ctx.priorResponseText] : []);
      const index = nextStepIndex(steps, acceptedInbondSteps(history, inBondNumber, bill));
      issueIf(
        index >= steps.length,
        'inbondNumberNext',
        `every step of in-bond ${inBondNumber} is accepted; bump the in-bond number counter on the params card to run it again`,
      );
      const step = steps[index];
      let appId = 'QP';
      let transactionLines: string[];
      if (step.kind === 'add') {
        transactionLines = buildInbond(certRailInbondAdd(params, id, entryType));
      } else if (step.kind === 'deleteFromBill') {
        transactionLines = buildInbond({ kind: 'deleteBill', inBondNumber, bills: [{ sequenceNumber: '0001', issuerCode: bill.issuerCode, billNumber: bill.billNumber }] });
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
const ev = (action: InbondEventAction, atDiversionPort?: boolean): Step => ({ kind: 'event', action, atDiversionPort });

export const INBOND_RAIL_SCENARIOS: Scenario[] = [
  railScenario('112', 'Rail sub-leg 1, IT 61: add, delete from bill 1', '61', [add, { kind: 'deleteFromBill' }]),
  railScenario('113', 'Rail sub-leg 2, IE 63: add, export', '63', [add, ev('5')]),
  railScenario('114', 'Rail sub-leg 3, T&E 62 (four notify parties): add, arrive, export', '62', [add, ev('1'), ev('5')]),
  railScenario('115', 'Rail sub-leg 4, T&E 62 (full bill): add, arrive by bill, export by bill', '62', [add, ev('2'), ev('6')]),
  railScenario('116', 'Rail sub-leg 5, T&E 62 (full bill): add, arrive by bill, export by container', '62', [add, ev('2'), ev('7')]),
  railScenario('117', 'Rail sub-leg 6, T&E 62: add, divert, arrive at the new destination, export', '62', [add, ev('Z'), ev('1', true), ev('5')]),
  railScenario('118', 'Rail sub-leg 7, T&E 62: add, transfer liability, arrive, export', '62', [add, ev('A'), ev('1'), ev('5')]),
];
