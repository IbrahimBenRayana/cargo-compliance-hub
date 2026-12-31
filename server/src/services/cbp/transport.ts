/**
 * The process-wide CBP transport: the configured binding (mock or the
 * mq-bridge), wrapped in the environment guard. Every component that talks
 * to CBP uses this one instance, so the guard can never be bypassed.
 */
import { env } from '../../config/env.js';
import { createTransport } from '../../abi-engine/transport/index.js';
import { guardTransport, type GuardedTransport } from './guardedTransport.js';

export const cbpTransport: GuardedTransport = guardTransport(
  createTransport({
    ABI_TRANSPORT: env.ABI_TRANSPORT,
    MQIPT_BRIDGE_URL: env.MQIPT_BRIDGE_URL,
    MQIPT_BRIDGE_TOKEN: env.MQIPT_BRIDGE_TOKEN,
  }),
  { environment: env.CBP_ENVIRONMENT },
);

/**
 * The ACE Air Manifest queue pair (docs/specs/air-ams-native.md), behind the
 * same environment guard: on the ABI bridge, or on its own one when
 * MQIPT_AIR_BRIDGE_URL is set. Only used while AIR_AMS_NATIVE is on; queue
 * names live in the bridge's env.
 */
export const cbpAirTransport: GuardedTransport = guardTransport(
  createTransport(
    {
      ABI_TRANSPORT: env.ABI_TRANSPORT,
      MQIPT_BRIDGE_URL: env.MQIPT_BRIDGE_URL,
      MQIPT_AIR_BRIDGE_URL: env.MQIPT_AIR_BRIDGE_URL,
      MQIPT_BRIDGE_TOKEN: env.MQIPT_BRIDGE_TOKEN,
    },
    'air',
  ),
  { environment: env.CBP_ENVIRONMENT },
);

/** The Document Image System queue pair on the ABI bridge (docs/specs/dis.md). Never used while DIS_NATIVE is off. */
export const cbpDisTransport: GuardedTransport = guardTransport(
  createTransport(
    { ABI_TRANSPORT: env.ABI_TRANSPORT, MQIPT_BRIDGE_URL: env.MQIPT_BRIDGE_URL, MQIPT_BRIDGE_TOKEN: env.MQIPT_BRIDGE_TOKEN },
    'dis',
  ),
  { environment: env.CBP_ENVIRONMENT },
);

/** Inputs for certTrafficGate / certTrafficAllowed. */
export const cbpTrafficConfig = {
  transport: env.ABI_TRANSPORT,
  environment: env.CBP_ENVIRONMENT,
} as const;
