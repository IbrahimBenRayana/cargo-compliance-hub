/**
 * The one CBP queue consumer (native go-live spec D1): pull (browse, store,
 * ack) then dispatch, for the environment this server is declared for.
 * Concurrent callers (the cron tick, the cert console's "Check for
 * responses", an inline query waiting for its reply) join a single run, so
 * the queue is never read twice at once.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { prisma } from '../../config/database.js';
import { env } from '../../config/env.js';
import logger from '../../config/logger.js';
import { cbpTransport, cbpAirTransport, cbpDisTransport, cbpTrafficConfig } from './transport.js';
import { pullInbound, type InboundEnvironment, type PullResult } from './inbound.js';
import { DIS_APPLICATION, dispatchPending, type DispatchResult, type InboundHandler } from './dispatcher.js';
import { certInboundHandler } from './certAttach.js';
import { taggedTransmissionHandler, businessKeyHandler, inbondStatusHandler } from './transmissionHandlers.js';
import { currencyRateHandler } from './currency.js';
import { manifestQueryHandler } from './nativeManifestQuery.js';
import { airAmsHandler, airEnvelopeKeys } from './airAmsVerdicts.js';
import { disEnvelopeKeys, disHandler } from '../dis/answers.js';
import type { AnswersRead } from './unanswered.js';
import { readStoredStatements, statementHandler } from './statements.js';

export function inboundEnvironment(): InboundEnvironment {
  if (cbpTrafficConfig.transport === 'mock') return 'MOCK';
  return cbpTrafficConfig.environment === 'PROD' ? 'PROD' : 'CERT';
}

/**
 * Handlers per environment, first claim wins: replies to our manifest
 * queries, our other tagged transmissions, in-bond status notifications by
 * in-bond number, then cert-console scenarios (CERT only), then CBP's
 * statements (PF, MS), then unsolicited messages by ISF transaction / entry
 * number.
 */
function handlersFor(environment: InboundEnvironment): InboundHandler[] {
  return environment === 'PROD'
    ? [manifestQueryHandler, taggedTransmissionHandler, inbondStatusHandler, currencyRateHandler, statementHandler, businessKeyHandler]
    : [manifestQueryHandler, taggedTransmissionHandler, inbondStatusHandler, certInboundHandler, currencyRateHandler, statementHandler, businessKeyHandler];
}

export interface InboundRun {
  pull: PullResult;
  dispatch: DispatchResult;
  /** ACE Air Manifest queue, only while AIR_AMS_NATIVE is on (docs/specs/air-ams-native.md). */
  air?: { pull?: PullResult; dispatch?: DispatchResult; error?: string };
  /** Document Image System queue, while DIS_NATIVE is on or once something was sent (docs/specs/dis.md). */
  dis?: { pull?: PullResult; dispatch?: DispatchResult; error?: string };
}

/**
 * The air queue is read after the ABI queue and can never fail the ABI run:
 * until CBP assigns our Air AMS queues the bridge answers 503, which is
 * reported here and nowhere else.
 */
async function processAir(environment: InboundEnvironment): Promise<InboundRun['air']> {
  if (env.AIR_AMS_NATIVE === 'off') return undefined;
  const out: NonNullable<InboundRun['air']> = {};
  try {
    out.pull = await pullInbound({ transport: cbpAirTransport, environment, keysOf: airEnvelopeKeys });
  } catch (err) {
    out.error = err instanceof Error ? err.message : String(err);
  }
  out.dispatch = await dispatchAir(environment);
  return out;
}

/** As the air queue: it can never fail the ABI run. Switched off, it still reads the answers to what was sent. */
async function processDis(environment: InboundEnvironment): Promise<InboundRun['dis']> {
  if (env.DIS_NATIVE === 'off' && !(await prisma.cbpTransmission.findFirst({ where: { application: DIS_APPLICATION, environment }, select: { id: true } }))) return undefined;
  const out: NonNullable<InboundRun['dis']> = {};
  try {
    out.pull = await pullInbound({ transport: cbpDisTransport, environment, keysOf: disEnvelopeKeys });
  } catch (err) {
    out.error = err instanceof Error ? err.message : String(err);
    // Until CBP opens the queues that is expected, every minute.
    if (!out.error.includes('not configured')) logger.error({ err, environment }, '[CBP] Could not read the answers about documents (DIS)');
  }
  out.dispatch = await dispatchDis(environment);
  return out;
}

const dispatchDis = (environment: InboundEnvironment) => dispatchPending({ environment, handlers: [disHandler], scope: 'dis' });

function dispatchAir(environment: InboundEnvironment): Promise<DispatchResult> {
  const waiting = new Set<string>();
  return dispatchPending({ environment, handlers: [(row) => airAmsHandler(row, waiting)], scope: 'air' });
}

/** Handles what is stored, without reading the queue: after a restore (settleRestore.ts). */
export async function dispatchStored(environment: InboundEnvironment): Promise<void> {
  await dispatchPending({ environment, handlers: handlersFor(environment), scope: 'abi' });
  await dispatchAir(environment);
  await dispatchDis(environment);
}

/** Whether everything CBP had answered was read: only then does silence mean CBP has not answered. */
export function answersRead(run: InboundRun | null): AnswersRead {
  const emptied = (pull?: PullResult) => !!pull && pull.emptied && pull.unreadable === 0;
  return { abi: emptied(run?.pull), air: emptied(run?.air?.pull), dis: emptied(run?.dis?.pull) };
}

let running: Promise<InboundRun> | null = null;

/** Statements that came before statements were read, or while held: read again once after each start. */
let storedStatementsRead = false;
async function readStoredStatementsOnce(environment: InboundEnvironment): Promise<void> {
  if (storedStatementsRead) return;
  storedStatementsRead = true;
  try {
    const out = await readStoredStatements(environment);
    if (out.read) logger.info({ environment, ...out }, '[CBP] Read statements stored earlier');
  } catch (err) {
    storedStatementsRead = false;
    logger.error({ err, environment }, '[CBP] Could not read statements stored earlier; will retry');
  }
}

export function processInbound(opts?: { timeoutMs?: number }): Promise<InboundRun> {
  if (running) return running;
  const environment = inboundEnvironment();
  running = (async () => {
    // What is stored is handled even while the queue cannot be read; whoever called still hears that it could not.
    const handleStored = async () => ({
      dispatch: await dispatchPending({ environment, handlers: handlersFor(environment), scope: 'abi' }),
      air: await processAir(environment),
      dis: await processDis(environment),
    });
    let pull: PullResult;
    try {
      pull = await pullInbound({ transport: cbpTransport, environment, timeoutMs: opts?.timeoutMs ?? 0 });
    } catch (err) {
      await handleStored().catch((alsoErr) => logger.error({ err: alsoErr, environment }, '[CBP] Could not handle stored messages either'));
      throw err;
    }
    const { dispatch, air, dis } = await handleStored();
    await readStoredStatementsOnce(environment);
    return { pull, dispatch, ...(air && { air }), ...(dis && { dis }) };
  })().finally(() => {
    running = null;
  });
  return running;
}

/**
 * Wait (up to timeoutMs) for a stored response received since `since` that
 * matches, pulling from the queue while waiting. Returns every batch stored
 * since `since`, so callers can show related advisories too.
 */
export async function awaitInbound(opts: {
  since: Date;
  matches: (row: { application: string | null; userDataTag: string | null; rawText: string }) => boolean;
  timeoutMs: number;
}): Promise<{ found: boolean; batches: string[][] }> {
  const deadline = Date.now() + opts.timeoutMs;
  const environment = inboundEnvironment();
  for (;;) {
    const { pull } = await processInbound({ timeoutMs: Math.min(2000, Math.max(0, deadline - Date.now())) });
    const rows = await prisma.cbpInboundMessage.findMany({
      where: { environment, receivedAt: { gte: opts.since } },
      orderBy: { receivedAt: 'asc' },
      select: { application: true, userDataTag: true, rawText: true },
    });
    const found = rows.some(opts.matches);
    if (found || Date.now() >= deadline) {
      return { found, batches: rows.map((r) => r.rawText.split('\n')) };
    }
    // A message left on the queue makes the next look return at once.
    if (pull.received > pull.acked) await sleep(1000);
  }
}
