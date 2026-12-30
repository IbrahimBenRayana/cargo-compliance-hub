/**
 * Air AMS certification sends (docs/specs/air-ams-native.md, "CERT console").
 *
 * CBP requires a service center to program and test every Air manifest
 * transmission, not only house bills. Staff compose any of them here (simple
 * and master FRI/FRC/FRX, express FXI/FXC/FXX, FDM, FSN from trade, FSQ) and
 * send it to CBP CERT on our own engine and air queue pair. There is no bill
 * behind a cert message: the CbpTransmission row is the record, CBP's answers
 * attach to it through the air inbound handler (airAmsVerdicts.ts).
 *
 * Never production: PROD refuses before anything is built, whatever
 * AIR_AMS_PROD_ENABLED says.
 */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { env } from '../../config/env.js';
import {
  AirAmsValidationError,
  buildFdm,
  buildFsq,
  buildTradeFsn,
  buildWaybillCancel,
  buildWaybillReport,
  type AirWaybillInput,
  type BuiltAirMessage,
  type DepartureInput,
  type QueryInput,
  type TradeStatusInput,
  type WaybillCancelInput,
} from '../../abi-engine/airAms/builder.js';
import { cbpAirAddress, wrapTypeB, CRLF } from '../../abi-engine/airAms/codec.js';
import { seesRollout } from '../rollout.js';
import { SIGMA_FILER_CODE, loadOrgCbpConfig } from './filerIdentity.js';
import { transmitNative } from './nativeTransmit.js';
import { AIR_CERT_ENTITY } from './airAmsVerdicts.js';
import { cbpAirTransport, cbpTrafficConfig } from './transport.js';

export { AIR_CERT_ENTITY };

export const CERT_SMIS = ['FRI', 'FRC', 'FRX', 'FXI', 'FXC', 'FXX', 'FDM', 'FSN', 'FSQ'] as const;
export type CertSmi = (typeof CERT_SMIS)[number];

const amendment = z.object({ code: z.string().max(2), explanation: z.string().max(40).optional() });

/** The shape is checked here; every CBP field rule is the builder's. */
export const certMessageSchema = z.object({
  smi: z.enum(CERT_SMIS),
  input: z.record(z.string(), z.unknown()),
  amendment: amendment.optional(),
});
export type CertMessage = z.infer<typeof certMessageSchema>;

export interface CertOutcome {
  httpStatus: number;
  body: Record<string, unknown>;
}

const isOutcome = (v: BuiltAirMessage | CertOutcome): v is CertOutcome => 'httpStatus' in v;

/** Build one cert message, or the reasons it cannot be built. `now` guards an FDM liftoff. */
export function buildCertMessage(msg: CertMessage, now: Date = new Date()): BuiltAirMessage | CertOutcome {
  const input = msg.input as unknown;
  try {
    switch (msg.smi) {
      case 'FRI':
      case 'FXI':
        return buildWaybillReport(msg.smi, input as AirWaybillInput);
      case 'FRC':
      case 'FXC':
        return buildWaybillReport(msg.smi, input as AirWaybillInput, msg.amendment ?? { code: '' });
      case 'FRX':
      case 'FXX':
        return buildWaybillCancel(msg.smi, { ...(input as WaybillCancelInput), amendment: msg.amendment ?? { code: '' } });
      case 'FDM':
        return buildFdm(input as DepartureInput, now);
      case 'FSN':
        return buildTradeFsn(input as TradeStatusInput);
      case 'FSQ':
        return buildFsq(input as QueryInput);
    }
  } catch (err) {
    if (err instanceof AirAmsValidationError) {
      return { httpStatus: 422, body: { error: 'The message has problems that CBP would reject.', code: 'AIR_AMS_DATA_INCOMPLETE', issues: err.issues } };
    }
    // A missing object (no mawb, no arrival) reaches the builder as a TypeError: the input's shape is wrong.
    if (err instanceof TypeError) {
      return { httpStatus: 400, body: { error: `The ${msg.smi} input is missing a required part: ${err.message}`, code: 'AIR_AMS_BAD_INPUT' } };
    }
    throw err;
  }
}

/** Where a cert send would go, or why it may not. */
export function certRefusal(isPlatformAdmin: boolean): CertOutcome | null {
  if (!isPlatformAdmin || !seesRollout(env.AIR_AMS_NATIVE, isPlatformAdmin)) {
    return { httpStatus: 403, body: { error: 'Air AMS certification sends are for MyCargoLens staff with air switched on.', code: 'AIR_AMS_NATIVE_OFF' } };
  }
  if (cbpTrafficConfig.environment === 'PROD') {
    return { httpStatus: 409, body: { error: 'Certification messages go to CBP CERT only; this server talks to production.', code: 'AIR_AMS_CERT_ONLY' } };
  }
  if (cbpTrafficConfig.transport === 'mock' && env.NODE_ENV === 'production') {
    return { httpStatus: 503, body: { error: 'This server is not connected to CBP yet.', code: 'CBP_NOT_CONNECTED' } };
  }
  return null;
}

/** Send one cert message under our own (staff) organization's Air AMS originator. */
export async function sendCertMessage(caller: { orgId: string; isPlatformAdmin: boolean }, msg: CertMessage): Promise<CertOutcome> {
  const refused = certRefusal(caller.isPlatformAdmin);
  if (refused) return refused;

  // CBP assigns a test originator; staff set it on our own organization in /admin CBP setup.
  const cfg = await loadOrgCbpConfig(caller.orgId);
  if (!cfg?.airAmsOriginator) {
    return {
      httpStatus: 409,
      body: { error: 'Set the Air AMS test originator on your own organization in /admin CBP setup first; nothing was sent.', code: 'AIR_AMS_NOT_CONFIGURED' },
    };
  }

  const built = buildCertMessage(msg);
  if (isOutcome(built)) return built;

  const environment = cbpTrafficConfig.transport === 'mock' ? 'MOCK' : 'CERT';
  const wire = wrapTypeB({ cbpAddress: cbpAirAddress('CERT'), originator: cfg.airAmsOriginator, lines: built.lines });
  const result = await transmitNative({
    transport: cbpAirTransport,
    orgId: caller.orgId,
    environment,
    application: built.smi,
    entityType: AIR_CERT_ENTITY,
    entityId: randomUUID(),
    filerCode: SIGMA_FILER_CODE,
    awbKey: built.awbKey,
    reference: `${built.smi} ${built.awbKey}`.slice(0, 35),
    buildWire: () => wire.split(CRLF),
    noClaim: 'certification',
  });

  if (result.status === 'FAILED' && result.lastError?.includes('air queues are not configured')) {
    return {
      httpStatus: 503,
      body: { error: 'CBP has not assigned our Air AMS queues yet; nothing was sent.', code: 'AIR_AMS_QUEUES_NOT_CONFIGURED', transmissionId: result.id },
    };
  }
  return {
    httpStatus: result.status === 'FAILED' ? 502 : 202,
    body: {
      transmissionId: result.id,
      transmissionStatus: result.status,
      smi: built.smi,
      awbKey: built.awbKey,
      lines: built.lines,
      warnings: built.warnings,
      ...(result.lastError ? { error: result.lastError } : {}),
    },
  };
}
