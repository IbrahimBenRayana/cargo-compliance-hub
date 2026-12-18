/**
 * Native ACE Air Manifest send (docs/specs/air-ams-native.md): FRI, FRC,
 * FRX and FSQ for a house air waybill, through our own engine and the air
 * queue pair on our MQ connection. Never through any third-party gateway.
 *
 *   1. switches: AIR_AMS_NATIVE rollout; never CBP production until CBP
 *      certifies us (AIR_AMS_PROD_ENABLED); never pretend from a production
 *      server with no CBP connection
 *   2. the bill's state allows the action (airAms/status allowedHouseActions)
 *   3. filer identity: the client's own ABI filer code with our service
 *      center approved, and the originator CBP assigned them
 *   4. build; engine issues come back as a 422 with fields and CBP codes
 *   5. atomic claim (status -> SENDING) for FRI/FRC/FRX
 *   6. transmitNative: FAILED rolls back; SENT and UNKNOWN wait for CBP
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../../config/database.js';
import { env } from '../../config/env.js';
import {
  AirAmsValidationError,
  buildFri,
  buildFrc,
  buildFrx,
  buildFsq,
  type Amendment,
  type BuiltAirMessage,
  type HouseWaybillInput,
} from '../../abi-engine/airAms/builder.js';
import { cbpAirAddress, wrapTypeB, CRLF } from '../../abi-engine/airAms/codec.js';
import { allowedHouseActions, stateOnSent, type HouseAction, type HouseState, type HouseStatus } from '../../abi-engine/airAms/status.js';
import { seesRollout } from '../rollout.js';
import { loadOrgCbpConfig, resolveAirAmsFiler } from './filerIdentity.js';
import { transmitNative } from './nativeTransmit.js';
import { cbpAirTransport, cbpTrafficConfig } from './transport.js';
import { AIR_ENTITY } from './airAmsVerdicts.js';

export interface AirOutcome {
  httpStatus: number;
  body: Record<string, unknown>;
}

export interface AirCaller {
  waybillId: string;
  orgId: string;
  userId: string;
  isPlatformAdmin: boolean;
}

/** The house data the app stores in AirHouseWaybill.payload. */
export type HousePayload = Omit<HouseWaybillInput, 'mawb' | 'hawb'>;

interface StoredBill {
  id: string;
  orgId: string;
  mawbPrefix: string;
  mawbSerial: string;
  hawbNumber: string;
  status: string;
  aceRecord: boolean;
  lastAction: string | null;
  payload: unknown;
  carrierDetail: unknown;
}

interface CarrierDetail {
  ccl?: { airport: string; carrier: string } | null;
  arrival?: { carrier: string; flight: string; date: string; partRef?: string } | null;
  permitToProceed?: { airport: string; date: string } | null;
}

/** Whether air filing is switched on for this user at all (routes answer 404 when not). */
export function airAmsVisible(isPlatformAdmin: boolean): boolean {
  return seesRollout(env.AIR_AMS_NATIVE, isPlatformAdmin);
}

function switchRefusal(isPlatformAdmin: boolean): AirOutcome | null {
  if (!seesRollout(env.AIR_AMS_NATIVE, isPlatformAdmin)) {
    return { httpStatus: 403, body: { error: 'Air manifest filing is not switched on for your account.', code: 'AIR_AMS_NATIVE_OFF' } };
  }
  if (cbpTrafficConfig.environment === 'PROD' && !env.AIR_AMS_PROD_ENABLED) {
    return { httpStatus: 503, body: { error: 'Air manifest filing is not yet certified by CBP for production.', code: 'AIR_AMS_NOT_CERTIFIED' } };
  }
  if (cbpTrafficConfig.transport === 'mock' && env.NODE_ENV === 'production') {
    return { httpStatus: 503, body: { error: 'This server is not connected to CBP yet.', code: 'CBP_NOT_CONNECTED' } };
  }
  return null;
}

function transportEnvironment(): 'CERT' | 'PROD' | 'MOCK' {
  if (cbpTrafficConfig.transport === 'mock') return 'MOCK';
  return cbpTrafficConfig.environment === 'PROD' ? 'PROD' : 'CERT';
}

/**
 * The builder input for a stored bill. Once the carrier has reported the
 * cargo control location and flight (FSC/10), every later message must
 * carry them (Line Identifiers, CCL Note 1), so they override what was keyed.
 */
export function houseInputOf(bill: Pick<StoredBill, 'mawbPrefix' | 'mawbSerial' | 'hawbNumber' | 'payload' | 'carrierDetail'>): HouseWaybillInput {
  const payload = (bill.payload ?? {}) as HousePayload;
  const carrier = (bill.carrierDetail ?? {}) as CarrierDetail;
  return {
    ...payload,
    mawb: { prefix: bill.mawbPrefix, serial: bill.mawbSerial },
    hawb: bill.hawbNumber,
    ...(carrier.ccl && carrier.arrival ? { ccl: carrier.ccl, arrival: carrier.arrival } : {}),
    ...(carrier.permitToProceed ? { permitToProceed: carrier.permitToProceed } : {}),
  };
}

export interface SendOptions {
  amendment?: Amendment;
  fsqCode?: string;
}

/** Build the message for an action, or the 422 that explains why it cannot be built. */
export function buildForAction(bill: Parameters<typeof houseInputOf>[0], action: HouseAction, opts: SendOptions): BuiltAirMessage | AirOutcome {
  const input = houseInputOf(bill);
  try {
    switch (action) {
      case 'FRI':
        return buildFri(input);
      case 'FRC':
        return buildFrc(input, opts.amendment ?? { code: '' });
      case 'FRX':
        return buildFrx({ mawb: input.mawb, hawb: input.hawb, ccl: input.ccl, arrival: input.arrival, amendment: opts.amendment ?? { code: '' } });
      case 'FSQ':
        return buildFsq({ mawb: input.mawb, hawb: input.hawb, code: opts.fsqCode ?? '05' });
    }
  } catch (err) {
    if (err instanceof AirAmsValidationError) {
      return {
        httpStatus: 422,
        body: { error: 'This house air waybill is missing required information.', code: 'AIR_AMS_DATA_INCOMPLETE', issues: err.issues },
      };
    }
    throw err;
  }
}

const isOutcome = (v: BuiltAirMessage | AirOutcome): v is AirOutcome => 'httpStatus' in v;

/** Send one CAMIR-Air message for a house bill. */
export async function transmitAirHouse(caller: AirCaller, action: HouseAction, opts: SendOptions = {}): Promise<AirOutcome> {
  const refused = switchRefusal(caller.isPlatformAdmin);
  if (refused) return refused;

  const bill = (await prisma.airHouseWaybill.findFirst({ where: { id: caller.waybillId, orgId: caller.orgId } })) as StoredBill | null;
  if (!bill) return { httpStatus: 404, body: { error: 'House air waybill not found.' } };

  const state: HouseState = {
    status: bill.status as HouseStatus,
    aceRecord: bill.aceRecord,
    lastAction: (bill.lastAction as HouseState['lastAction']) ?? null,
  };
  if (!allowedHouseActions(state).includes(action)) {
    return {
      httpStatus: 409,
      body: { error: `${action} cannot be sent while this bill is ${bill.status}.`, code: 'AIR_AMS_ACTION_NOT_ALLOWED', allowed: allowedHouseActions(state) },
    };
  }

  const cfg = await loadOrgCbpConfig(caller.orgId);
  const filer = resolveAirAmsFiler(cfg);
  if (!filer.ok) return { httpStatus: 409, body: { error: filer.message, code: filer.code } };
  if (!cfg?.airAmsOriginator) {
    return {
      httpStatus: 409,
      body: {
        error: 'Your Air AMS originator code is not set up yet. MyCargoLens adds it to your CBP setup once CBP assigns it; nothing was sent.',
        code: 'AIR_AMS_NOT_CONFIGURED',
      },
    };
  }

  const built = buildForAction(bill, action, opts);
  if (isOutcome(built)) return built;

  const environment = transportEnvironment();
  const cbpAddress = cbpAirAddress(environment === 'PROD' ? 'PROD' : 'CERT');
  const wire = wrapTypeB({ cbpAddress, originator: cfg.airAmsOriginator, lines: built.lines });

  // FRI/FRC/FRX change the bill: claim it so two clicks cannot send twice.
  const changesBill = action !== 'FSQ';
  if (changesBill) {
    const claimed = await prisma.airHouseWaybill.updateMany({
      where: { id: bill.id, status: bill.status },
      data: { status: 'SENDING' },
    });
    if (claimed.count === 0) return { httpStatus: 409, body: { error: 'This bill changed while sending; reload and try again.', code: 'AIR_AMS_CONFLICT' } };
  }

  const result = await transmitNative({
    transport: cbpAirTransport,
    orgId: caller.orgId,
    environment,
    application: built.smi,
    entityType: AIR_ENTITY,
    entityId: bill.id,
    filerCode: filer.filerCode,
    awbKey: built.awbKey,
    reference: `${bill.mawbPrefix}-${bill.mawbSerial}-${bill.hawbNumber}`.slice(0, 35),
    // CAMIR-Air has no field CBP echoes back; the tag stays our row key only.
    buildWire: () => wire.split(CRLF),
  });

  await prisma.airWaybillEvent.create({
    data: {
      waybillId: bill.id,
      kind: built.smi,
      code: action === 'FSQ' ? (opts.fsqCode ?? '05').padStart(2, '0') : opts.amendment?.code ?? null,
      description: result.status === 'FAILED' ? `Not sent: ${result.lastError ?? 'connection refused'}` : result.status === 'UNKNOWN' ? 'Sent; delivery not confirmed' : 'Sent to CBP',
      transmissionId: result.id,
      detail: { lines: built.lines, warnings: built.warnings } as unknown as Prisma.InputJsonValue,
    },
  });

  if (changesBill) {
    if (result.status === 'FAILED') {
      await prisma.airHouseWaybill.updateMany({ where: { id: bill.id, status: 'SENDING' }, data: { status: bill.status } });
    } else {
      const next = stateOnSent(state, action);
      await prisma.airHouseWaybill.updateMany({
        where: { id: bill.id, status: 'SENDING' },
        data: {
          status: next.status,
          aceRecord: next.aceRecord,
          lastAction: next.lastAction,
          lastTransmissionId: result.id,
          lastErrors: Prisma.DbNull,
          wireText: built.lines.join('\n'),
          sentAt: new Date(),
        },
      });
    }
  }

  if (result.status === 'FAILED' && result.lastError?.includes('air queues are not configured')) {
    return {
      httpStatus: 503,
      body: { error: 'CBP has not assigned our Air AMS queues yet; nothing was sent.', code: 'AIR_AMS_QUEUES_NOT_CONFIGURED', transmissionId: result.id },
    };
  }
  const httpStatus = result.status === 'FAILED' ? 502 : 202;
  return {
    httpStatus,
    body: {
      transmissionId: result.id,
      transmissionStatus: result.status,
      action: built.smi,
      warnings: built.warnings,
      ...(result.lastError ? { error: result.lastError } : {}),
    },
  };
}
