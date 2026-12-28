/**
 * A copy outside this server of what must survive losing it: each message to
 * CBP before it leaves, each message from CBP before it is taken off CBP's
 * queue, and each entry number we assign. The nightly backup alone could lose
 * a day of these. When a copy cannot be saved the caller stops.
 *
 * Copies go where the nightly backup goes (docs/ops/OFFSITE_BACKUP.md), with a
 * token that can only add files, encrypted so that only the holder of the
 * private key can read them: this server cannot.
 *
 * Copies are numbered without gaps, one at a time, and the storage refuses a
 * name it has. The number moves on only when its copy is stored. A number that
 * is taken can be a copy of ours we did not hear back about; it is passed over
 * once. Otherwise, or twice in a row, the database is older than the storage:
 * it was restored. That is written down, and everything stays stopped until a
 * person has settled what was sent since the backup (settleRestore.ts), also when it was two
 * lost answers in a row: from here the two look the same. One server process per database is assumed.
 */
import { createHash } from 'node:crypto';
import { createMessage, encrypt, readKey, type Key } from 'openpgp';
import { prisma } from '../config/database.js';
import { env } from '../config/env.js';
import logger from '../config/logger.js';
import type { AbiTransportKind, CbpEnvironment } from './cbp/environment.js';
import { tellStaff } from './cbp/failingMessages.js';

export interface OffsiteCopyConfig {
  on: boolean;
  /** Switched off by a person: a restored database still stops everything. */
  switchedOff?: boolean;
  /** Container address. */
  url: string;
  /** Add-only token, without the leading "?". */
  token: string;
  /** This server's folder: prod or staging. */
  prefix: string;
  /** Armored public key, in base64 so it fits on one settings line. */
  publicKey: string;
}

export class OffsiteCopyError extends Error {
  readonly code = 'OFFSITE_COPY_FAILED';
  constructor(readonly reason: string, readonly restored = false) {
    super(`The off-site copy could not be saved: ${reason}`);
    this.name = 'OffsiteCopyError';
  }

  /** What a customer reads; `nothing` says what did not happen. */
  forCustomer(nothing: string): string {
    return this.restored
      ? `${nothing}: our team must check our records first. They have been told, and trying again will not help before that.`
      : `${nothing}: we could not save our safety copy. Our team has been told. Please try again in a few minutes.`;
  }
}

/** On in production unless switched off there; elsewhere only when switched on. */
export function offsiteCopyOn(setting: 'on' | 'off' | undefined, cfg: { transport: AbiTransportKind; environment: CbpEnvironment }): boolean {
  return setting ? setting === 'on' : cfg.transport === 'mqipt' && cfg.environment === 'PROD';
}

/** `data` can be a function, so that what it reads is only read when copies are on. */
export type OffsiteCopy = (kind: 'sent' | 'received' | 'entry-number', data: Data | (() => Promise<Data>)) => Promise<void>;
type Data = Record<string, unknown>;

/** The numbering, kept in the database (OffsiteCopyState). */
export interface CopyNumbers {
  /** Says a copy under the next number is about to start; returns how things stood before that. */
  start: () => Promise<{ number: number; maybeStored: boolean; skippedOne: boolean; restored: boolean }>;
  /** That number holds this copy, or (skipped) an earlier one. */
  used: (number: number, skipped: boolean) => Promise<void>;
  /** The storage said no: nothing was stored now, whatever was unclear before. */
  refused: (maybeStored: boolean) => Promise<void>;
  /** This database is older than the storage. */
  restored: () => Promise<void>;
  isRestored: () => Promise<boolean>;
}

interface Parts {
  numbers: CopyNumbers;
  onFailure: (err: OffsiteCopyError) => void;
  timeoutMs?: number;
}

/** What Azure says about a name it has: to a token that may only add, without that limit, and once protected. */
const NAME_TAKEN = new Set(['UnauthorizedBlobOverwrite', 'BlobAlreadyExists', 'BlobImmutableDueToPolicy']);
const RESTORED = 'this database is older than the off-site copies';
/** On top of the timeout: the slowest upload we wait for. */
const BYTES_PER_MS = 500;

export function createOffsiteCopy(config: OffsiteCopyConfig, { numbers, onFailure, timeoutMs = 10_000 }: Parts): OffsiteCopy {
  let key: Promise<Key> | undefined;

  /** Undefined when it was stored; what we heard otherwise. */
  const put = async (number: number, body: Uint8Array): Promise<{ taken?: true; refused?: string; unclear?: string } | undefined> => {
    let res: Response;
    try {
      res = await fetch(`${config.url}/${config.prefix}/log/${String(number).padStart(10, '0')}.gpg?${config.token}`, {
        method: 'PUT',
        headers: { 'x-ms-version': '2023-11-03', 'x-ms-blob-type': 'BlockBlob', 'if-none-match': '*', 'content-md5': createHash('md5').update(body).digest('base64') },
        body: Buffer.from(body),
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs + Math.ceil(body.length / BYTES_PER_MS)),
      });
      await res.arrayBuffer();
    } catch (err) {
      // Its message can hold the address, and the token with it.
      return { unclear: (err as { cause?: { code?: string } }).cause?.code ?? (err as Error).name };
    }
    if (res.status === 201) return undefined;
    const code = res.headers.get('x-ms-error-code') ?? '';
    if (NAME_TAKEN.has(code)) return { taken: true };
    const answer = `HTTP ${res.status} ${code}`.trim();
    return res.status >= 500 || res.status === 429 ? { unclear: answer } : { refused: answer };
  };

  const save = async (kind: string, data: Record<string, unknown>): Promise<void> => {
    if (!config.url || !config.token || !config.prefix || !config.publicKey) throw new OffsiteCopyError('its settings are missing');
    key ??= readKey({ armoredKey: Buffer.from(config.publicKey, 'base64').toString() });
    const encryptionKeys = await key.catch(() => { throw new OffsiteCopyError('its public key cannot be read'); });

    for (let unanswered = 0; ;) {
      const { number, maybeStored, skippedOne, restored } = await numbers.start();
      if (restored) throw new OffsiteCopyError(RESTORED, true);
      const text = JSON.stringify({ ...data, kind, number, savedAt: new Date().toISOString() });
      const body = await encrypt({ message: await createMessage({ text }), encryptionKeys, format: 'binary' }) as Uint8Array;
      const problem = await put(number, body);
      if (!problem) return numbers.used(number, false);
      if (problem.taken) {
        if (!maybeStored || skippedOne) {
          await numbers.restored();
          throw new OffsiteCopyError(RESTORED, true);
        }
        await numbers.used(number, true); // ours, from a try we did not hear back about; it may hold something else
      } else if (problem.refused) {
        await numbers.refused(maybeStored);
        throw new OffsiteCopyError(`the storage refused it, ${problem.refused}`);
      } else if (++unanswered === 2) {
        throw new OffsiteCopyError(`no answer from the storage, ${problem.unclear}`);
      }
    }
  };

  let line: Promise<unknown> = Promise.resolve();
  let failed: { at: number; err: OffsiteCopyError } | undefined;

  return async (kind, data) => {
    if (!config.on) {
      if (config.switchedOff && await numbers.isRestored()) throw new OffsiteCopyError(RESTORED, true);
      return;
    }
    const cameAt = performance.now();
    const turn = line.then(async () => {
      // Whoever waited behind a failure hears it now, not after a timeout of their own.
      if (failed && failed.at >= cameAt) throw failed.err;
      try {
        await save(kind, typeof data === 'function' ? await data() : data);
      } catch (err) {
        const failure = err instanceof OffsiteCopyError ? err : new OffsiteCopyError(`unexpected ${(err as Error).name}`);
        failed = { at: performance.now(), err: failure };
        onFailure(failure);
        throw failure;
      }
    });
    line = turn.catch(() => {});
    return turn;
  };
}

const TELL_AGAIN_AFTER_MS = 60 * 60_000;
/** Per kind: the advice for one is dangerous for the other. */
const toldAt = { failing: 0, restored: 0 };

export function reportFailure(err: OffsiteCopyError): void {
  logger.error({ reason: err.reason, restored: err.restored }, '[Offsite] A copy could not be saved');
  const about = err.restored ? 'restored' : 'failing';
  if (Date.now() - toldAt[about] < TELL_AGAIN_AFTER_MS) return;
  toldAt[about] = Date.now();
  const [subject, what] = err.restored
    ? ['Filing is stopped: this database looks restored from a backup', 'Off-site copies exist that this database does not know about, so it is probably older than they are. Do NOT switch the copies off, whatever an earlier email said: first settle what was sent to CBP since that backup, or a filing could go out twice. If nobody restored this database, it can also be that the storage saved two copies in a row and we never heard back. The way out is the same: docs/ops/OFFSITE_BACKUP.md.']
    : ['Filing is stopped: the off-site copy cannot be saved', 'Until this is solved nothing is sent to CBP, no entry number is assigned, and answers from CBP stay on its queue. If the storage stays down, OFFSITE_COPY=off in the server settings and a restart lets filing go on without copies. Never do that on a server that was just restored from a backup.'];
  const tellLater = () => { toldAt[about] = 0; };
  void tellStaff(subject, what, [err.reason]).then((sent) => { if (!sent) tellLater(); }).catch(tellLater);
}

const only = { where: { id: 1 } };

export const copyNumbers: CopyNumbers = {
  start: () => prisma.$transaction(async (tx) => {
    const before = await tx.offsiteCopyState.findUniqueOrThrow(only);
    if (!before.restoredAt && !before.maybeStored) await tx.offsiteCopyState.update({ ...only, data: { maybeStored: true } });
    return { number: before.nextNumber, maybeStored: before.maybeStored, skippedOne: before.skippedOne, restored: before.restoredAt !== null };
  }),
  used: async (number, skippedOne) => { await prisma.offsiteCopyState.update({ ...only, data: { nextNumber: number + 1, maybeStored: false, skippedOne } }); },
  refused: async (maybeStored) => { await prisma.offsiteCopyState.update({ ...only, data: { maybeStored } }); },
  restored: async () => { await prisma.offsiteCopyState.update({ ...only, data: { restoredAt: new Date(), maybeStored: false } }); },
  isRestored: async () => (await prisma.offsiteCopyState.findUniqueOrThrow(only)).restoredAt !== null,
};

export const copyOffsite: OffsiteCopy = createOffsiteCopy(
  {
    on: offsiteCopyOn(env.OFFSITE_COPY, { transport: env.ABI_TRANSPORT, environment: env.CBP_ENVIRONMENT }),
    switchedOff: env.OFFSITE_COPY === 'off',
    url: env.OFFSITE_COPY_URL, token: env.OFFSITE_COPY_TOKEN, prefix: env.OFFSITE_COPY_PREFIX, publicKey: env.OFFSITE_COPY_PUBLIC_KEY,
  },
  { numbers: copyNumbers, onFailure: reportFailure },
);
