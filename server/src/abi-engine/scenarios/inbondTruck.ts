/**
 * Truck in-bond certification scenarios (099-105), following CBP's second
 * in-bond test list (Dec 15 2026), after the ocean list (091-098):
 *
 *   Trade: a QP-Long adding seven in-bonds to seven truck bills we create
 *          (issuer = the truck SCAC CBP named), under the truck bonded
 *          carrier: IB1 type 61, IB2 type 63 (multiple description lines),
 *          IB3 to IB5 type 62, IB6 type 61, IB7 type 62
 *   Trade: a QP deleting in-bond 1 from bill 1
 *
 * 099 to 105 are in-bonds 1 to 7. Unlike the ocean list, no bill is on
 * file: each add carries the conveyance (QP20) and the whole bill (QP40 to
 * QP71), which creates it. A truck from Toronto entering at Detroit; the
 * IT and T&E in-bonds go to the FIRMS code's port so any later arrival is
 * valid there, and the IE is exported from Detroit. Each Generate sends
 * the next step after the last accepted one, like the ocean scenarios.
 */
import type { Scenario } from './aeBase.js';
import type { CertParams } from './params.js';
import { buildBatch, scenarioTag } from '../envelope/batch.js';
import { RecordCodecError } from '../records/codec.js';
import { formatInbondNumber } from '../inbond/checkDigit.js';
import { buildInbond, type InbondAddInput, type InbondCargoLine, type InbondEntryType } from '../inbond/builder.js';
import { acceptedInbondSteps, eventDateTime } from './inbond.js';

/** 099 to 105 draw serials base+1 .. base+7 from the truck base; the shared counter moves the block by 10. */
const TRUCK_OFFSETS: Record<string, number> = {
  '099': 1, '100': 2, '101': 3, '102': 4, '103': 5, '104': 6, '105': 7,
};

function issueIf(condition: boolean, field: string, message: string): void {
  if (condition) throw new RecordCodecError([{ record: 'CertParams', field, message }]);
}

/** The 9-digit in-bond number of a truck scenario (8-digit serial + MOD-7 check digit). */
export function certTruckInbondNumber(
  params: Pick<CertParams, 'inbondTruckNumberBase' | 'inbondNumberNext'>,
  scenarioId: string,
): string {
  const offset = TRUCK_OFFSETS[scenarioId];
  if (offset === undefined) throw new Error(`scenario ${scenarioId} is not a truck in-bond scenario`);
  issueIf(!/^[0-9]{8}$/.test(params.inbondTruckNumberBase), 'inbondTruckNumberBase', `the truck in-bond number base must be 8 digits, got '${params.inbondTruckNumberBase}'`);
  const serial8 = String(Number(params.inbondTruckNumberBase) + offset + 10 * params.inbondNumberNext).padStart(8, '0');
  issueIf(serial8.length > 8, 'inbondNumberNext', `the truck in-bond serial ${serial8} no longer fits in 8 digits; lower the counter or use a new base`);
  return formatInbondNumber(serial8);
}

/** The truck bill we create for a scenario: the truck SCAC, and 'T' + the in-bond number, so a new number is a new bill. */
export function certTruckBill(params: CertParams, scenarioId: string): { issuerCode: string; billNumber: string } {
  return {
    issuerCode: params.inbondTruckCarrierCode.trim().toUpperCase(),
    billNumber: `T${certTruckInbondNumber(params, scenarioId)}`,
  };
}

/** Our choices; CBP named only the SCAC and the bonded carrier. */
const PORT_OF_ARRIVAL = '3801'; // Detroit (Schedule D)
const FOREIGN_PORT_OF_LADING = '01535'; // Toronto, ONT (Schedule K)
const FOREIGN_DESTINATION = '57035'; // Shanghai (Schedule K), as in the ocean list
const PIECES = 100;

/** Description lines: in-bond 2 has several (CBP asked for it); the sum of piece counts is the bill quantity. */
function descriptionsFor(scenarioId: string): InbondCargoLine[] {
  if (scenarioId === '100') {
    return [
      { pieceCount: PIECES, description: 'WOODEN FURNITURE, KNOCKED DOWN', manifestUnitCode: 'CTN' },
      { description: 'DINING CHAIRS AND TABLES' },
      { description: 'PACKED IN CARTONS, NOT HAZARDOUS' },
    ];
  }
  return [{ pieceCount: PIECES, description: 'WOODEN FURNITURE, KNOCKED DOWN', manifestUnitCode: 'CTN' }];
}

function destinationFor(entryType: InbondEntryType, params: CertParams): string {
  return entryType === '63' ? PORT_OF_ARRIVAL : params.inbondFirmsPort;
}

/** A QP-Long add that also creates the truck bill (QP20 + QP30..QP71). */
export function certTruckInbondAdd(params: CertParams, scenarioId: string, entryType: InbondEntryType, now?: Date): InbondAddInput {
  const carrier = params.inbondTruckCarrierCode.trim().toUpperCase();
  const { date } = eventDateTime(params, now); // YYMMDD in New York time
  return {
    kind: 'add',
    entryType,
    inBondNumber: certTruckInbondNumber(params, scenarioId),
    carrierCode: carrier,
    usPortOfDestination: destinationFor(entryType, params),
    portOfForeignDestination: entryType === '61' ? undefined : FOREIGN_DESTINATION,
    valueDollars: 25000,
    bondedCarrierId: params.inbondTruckBondedCarrierId.trim(),
    btaIndicator: 'N',
    conveyance: {
      importingCarrierCode: carrier,
      importMotCode: '30', // truck
      countryCode: 'CA',
      conveyanceName: `${carrier} TRUCK ${date.slice(2, 6)}`,
      voyageFlightTripNumber: date.slice(2, 6), // NNNN: MMDD of the trip
      portOfArrival: PORT_OF_ARRIVAL,
      estimatedDateOfArrival: `${date.slice(2, 6)}${date.slice(0, 2)}`, // MMDDYY
    },
    bills: [
      {
        sequenceNumber: '0001',
        ...certTruckBill(params, scenarioId),
        // Filers must list themselves to receive NS notifications (INB-29).
        secondaryNotifyParties: [`${params.districtPortOfEntry}${params.filerCode}`],
        details: {
          foreignPortOfLading: FOREIGN_PORT_OF_LADING,
          manifestQuantity: PIECES,
          manifestUnits: 'CTN',
          weight: 2000,
          weightUnit: 'KG',
          foreignShipper: { name: 'MCL CERT TEST SHIPPER', addressLine1: '100 TEST AVENUE', addressLine2: 'TORONTO ON M5V 1A1' },
          consignee: { name: 'MCL CERT TEST CONSIGNEE', addressLine1: '200 TEST STREET', addressLine2: 'ATLANTA GA 30301' },
          containers: [
            {
              containerNumber: 'NC', // freight in the trailer, not containerized
              cargo: [
                {
                  commodities: [{ htsNumber: '9403608081', valueDollars: 25000, weight: 2000, weightUnit: 'KG' }],
                  descriptions: descriptionsFor(scenarioId),
                  marksAndNumbers: [`MCL CERT T${certTruckInbondNumber(params, scenarioId)}`], // QP72 is mandatory on QP-Long (INB-48)
                },
              ],
            },
          ],
        },
      },
    ],
  };
}

type Step = { kind: 'add' } | { kind: 'deleteFromBill' };
/** QT echoes the QP10 action: 'A' for an add, 'B' for a delete from bills. */
const stepKey = (step: Step) => (step.kind === 'add' ? 'QP:A' : 'QP:B');

function nextStepIndex(steps: Step[], accepted: string[]): number {
  for (let i = accepted.length - 1; i >= 0; i -= 1) {
    const index = steps.findIndex((s) => stepKey(s) === accepted[i]);
    if (index >= 0) return index + 1;
  }
  return 0;
}

function requireTruckParams(params: CertParams, entryType: InbondEntryType): void {
  issueIf(!/^[A-Z0-9]{2,4}$/i.test(params.inbondTruckCarrierCode.trim()), 'inbondTruckCarrierCode', 'set the truck SCAC CBP named on the params card');
  issueIf(params.inbondTruckBondedCarrierId.trim() === '', 'inbondTruckBondedCarrierId', 'set the truck bonded carrier id CBP named on the params card');
  if (entryType !== '63') {
    issueIf(!/^[0-9]{4}$/.test(params.inbondFirmsPort), 'inbondFirmsPort', "set the FIRMS code's port (Schedule D) on the params card: truck IT and T&E in-bonds go there");
  }
}

const NOTES =
  "From CBP's truck in-bond test list (Dec 15 2026). Each add creates its truck bill (QP-Long). Each Generate reads every attached QT " +
  'and sends the next step for this in-bond: a rejected step is sent again, and once every step is accepted Generate stops. The truck SCAC, ' +
  'bonded carrier and number base come from the params card; query each new number in CERT before the first send.';

function truckScenario(id: string, title: string, entryType: InbondEntryType, steps: Step[]): Scenario {
  return {
    id,
    title,
    application: 'QP',
    kind: 'transmit',
    notes: `Steps: ${steps.map((s) => (s.kind === 'add' ? 'add (QP-Long)' : 'delete from bill 1 (QP)')).join(', then ')}. ${NOTES}`,
    run: async (params, ctx) => {
      requireTruckParams(params, entryType);
      const inBondNumber = certTruckInbondNumber(params, id);
      const bill = certTruckBill(params, id);
      const history = ctx?.allResponseTexts ?? (ctx?.priorResponseText ? [ctx.priorResponseText] : []);
      const index = nextStepIndex(steps, acceptedInbondSteps(history, inBondNumber, bill));
      issueIf(
        index >= steps.length,
        'inbondNumberNext',
        `every step of in-bond ${inBondNumber} is accepted; bump the in-bond number counter on the params card to run it again`,
      );
      const transactionLines =
        steps[index].kind === 'add'
          ? buildInbond(certTruckInbondAdd(params, id, entryType, ctx?.now))
          : buildInbond({ kind: 'deleteBill', inBondNumber, bills: [{ sequenceNumber: '0001', ...bill }] });
      return buildBatch({
        sender: params.sender,
        appId: 'QP',
        blocks: [{ port: params.districtPortOfEntry, filerCode: params.filerCode, userData: scenarioTag(id), transactionLines }],
      });
    },
  };
}

const add: Step = { kind: 'add' };

export const INBOND_TRUCK_SCENARIOS: Scenario[] = [
  truckScenario('099', 'Truck in-bond 1, IT 61: add, delete from bill 1', '61', [add, { kind: 'deleteFromBill' }]),
  truckScenario('100', 'Truck in-bond 2, IE 63 (several description lines): add', '63', [add]),
  truckScenario('101', 'Truck in-bond 3, T&E 62: add', '62', [add]),
  truckScenario('102', 'Truck in-bond 4, T&E 62: add', '62', [add]),
  truckScenario('103', 'Truck in-bond 5, T&E 62: add', '62', [add]),
  truckScenario('104', 'Truck in-bond 6, IT 61: add', '61', [add]),
  truckScenario('105', 'Truck in-bond 7, T&E 62: add', '62', [add]),
];
