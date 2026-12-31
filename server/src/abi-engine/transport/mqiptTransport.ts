/**
 * MQIPT transport — HTTP client to the mq-bridge sidecar.
 *
 * The IBM MQ client libraries are glibc-only and cannot run in the Alpine
 * app image, so the actual MQ binding lives in a Debian sidecar container
 * (server/mq-bridge/) that owns the CBP trade-package credentials (CCDT
 * channel table, CMS keystore) and exposes a minimal internal HTTP API.
 * This class is a thin, dependency-free client for that API — it never
 * sees MQ specifics beyond the receipt/batch shapes of the contract.
 *
 * Config: MQIPT_BRIDGE_URL (internal Docker DNS, e.g. http://mq-bridge:8080)
 * and optional MQIPT_BRIDGE_TOKEN (shared-secret header, defense in depth
 * on top of network isolation).
 */
import type { AbiTransport, BrowsedMessage, BrowseResult, SendReceipt, TransportHealth } from './contract.js';

/** Error prefix for a send that provably never left: refused by the bridge or by the queue manager. */
export const BRIDGE_REFUSED = 'mq-bridge refused before sending';

/** How far a failed bridge call got (server/mq-bridge/app.js); older bridges do not say. */
type FailedPhase = 'request' | 'connect' | 'open' | 'put';
const MQCC_FAILED = 2;
/**
 * Put failures that mean the queue did not take the message. Every other one
 * stays unconfirmed: for 2009 (connection broken) IBM says the call may have
 * completed. Sources: ibm.com/docs/en/ibm-mq/9.4.x, "RC2051" and "RC2053",
 * and the MQPUT usage notes ("diagnosed synchronously") for 2030 and 2031.
 * "2010 (07DA)" for 2010: the client refuses a message larger than its channel allows.
 */
const PUT_NOT_TAKEN = new Set([
  2010, // MQRC_DATA_LENGTH_ERROR
  2030, // MQRC_MSG_TOO_BIG_FOR_Q
  2031, // MQRC_MSG_TOO_BIG_FOR_Q_MGR
  2051, // MQRC_PUT_INHIBITED
  2053, // MQRC_Q_FULL
]);

/** Only what the bridge says itself: a bare HTTP error proves nothing about a send. */
function neverLeft(failure: Record<string, unknown>): boolean {
  // The bridge refused the channel before touching MQ.
  if (failure.code === 'CHANNEL_NOT_CONFIGURED' || failure.code === 'UNKNOWN_CHANNEL') return true;
  const phase = failure.phase as FailedPhase | undefined;
  if (phase === 'request' || phase === 'connect' || phase === 'open') return true;
  return phase === 'put' && failure.completionCode === MQCC_FAILED && PUT_NOT_TAKEN.has(failure.reasonCode as number);
}

export interface MqiptConfig {
  /** Base URL of the mq-bridge sidecar (internal network only). */
  bridgeUrl: string;
  /** Shared secret sent as X-Bridge-Token when set. */
  token?: string;
  /**
   * Business queue pair on the bridge: abi (default), air, the ACE Air
   * Manifest pair (docs/specs/air-ams-native.md), or dis, the Document Image
   * System pair (docs/specs/dis.md). Air and DIS messages go as raw text:
   * the lines given to send() are joined with CRLF, byte for byte.
   */
  channel?: BridgeChannel;
}

export type BridgeChannel = 'abi' | 'air' | 'dis';

/** A DIS message can be 14 MB. Shorter than the 2 minutes after which a send counts as stuck. */
const DIS_SEND_TIMEOUT_MS = 90_000;

export class MqiptTransport implements AbiTransport {
  readonly kind = 'mqipt' as const;
  private readonly bridgeUrl: string;
  private readonly token?: string;
  readonly channel: BridgeChannel;

  constructor(config: MqiptConfig) {
    if (!config.bridgeUrl) {
      throw new Error(
        'MQIPT transport is not configured: MQIPT_BRIDGE_URL is required ' +
          '(the internal URL of the mq-bridge sidecar, e.g. http://mq-bridge:8080).'
      );
    }
    this.bridgeUrl = config.bridgeUrl.replace(/\/+$/, '');
    this.token = config.token;
    this.channel = config.channel ?? 'abi';
  }

  /** Channel field for request bodies; omitted for abi so older bridges are unaffected. */
  private get channelBody(): { channel?: BridgeChannel } {
    return this.channel === 'abi' ? {} : { channel: this.channel };
  }

  private async call<T>(method: 'GET' | 'POST', path: string, body?: unknown, timeoutMs = 30_000): Promise<T> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.token) headers['x-bridge-token'] = this.token;
    let res: Response;
    try {
      res = await fetch(`${this.bridgeUrl}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      // Only a refused connection or failed lookup proves the request never
      // reached the bridge ("unreachable" = safe to retry a send). A timeout
      // or a dropped connection may have happened after the bridge acted.
      const code = (err as { cause?: { code?: string } }).cause?.code;
      if (code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
        throw new Error(`mq-bridge unreachable at ${this.bridgeUrl}: ${code}`);
      }
      throw new Error(`mq-bridge ${path} outcome uncertain: ${(err as Error).name}: ${(err as Error).message}`);
    }
    const payload = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const detail = typeof payload.error === 'string' ? payload.error : `mq-bridge ${path} failed with HTTP ${res.status}`;
      throw new Error(path.startsWith('/send') && neverLeft(payload) ? `${BRIDGE_REFUSED}: ${detail}` : detail);
    }
    return payload as T;
  }

  async send(lines: string[], opts?: { correlationId?: string }): Promise<SendReceipt> {
    const body = this.channel === 'abi'
      ? { lines, correlationId: opts?.correlationId }
      : { channel: this.channel, text: lines.join('\r\n'), correlationId: opts?.correlationId };
    // Also in the address for DIS: the bridge has to know that it is large before it reads it.
    const result = this.channel === 'dis'
      ? await this.call<{ messageId: string }>('POST', '/send?channel=dis', body, DIS_SEND_TIMEOUT_MS)
      : await this.call<{ messageId: string }>('POST', '/send', body);
    return { messageId: result.messageId };
  }

  async receive(opts?: { timeoutMs?: number; max?: number }): Promise<string[][]> {
    const result = await this.call<{ batches: string[][] }>('POST', '/receive', {
      timeoutMs: opts?.timeoutMs,
      max: opts?.max,
    }, (opts?.timeoutMs ?? 15_000) + 15_000);
    return result.batches;
  }

  async browse(opts?: { timeoutMs?: number; max?: number }): Promise<BrowseResult> {
    const result = await this.call<{ messages: BrowsedMessage[]; unreadable?: Array<{ msgId: string; raw?: string; reasonCode: number; ccsid?: number }>; emptied?: boolean }>('POST', '/browse', {
      ...this.channelBody,
      timeoutMs: opts?.timeoutMs,
      max: opts?.max,
    }, (opts?.timeoutMs ?? 0) + 30_000);
    const unreadable = (result.unreadable ?? []).map(({ msgId, raw, ...why }) => ({ msgId, lines: [], raw, unreadable: why }));
    return { messages: [...result.messages, ...unreadable], emptied: result.emptied === true };
  }

  async ack(msgIds: string[]): Promise<{ acked: string[]; missing: string[] }> {
    return this.call<{ acked: string[]; missing: string[] }>('POST', '/ack', { ...this.channelBody, msgIds });
  }

  async healthcheck(): Promise<TransportHealth> {
    try {
      return await this.call<TransportHealth>('GET', this.channel === 'abi' ? '/health' : `/health?channel=${this.channel}`);
    } catch (err) {
      return { ok: false, detail: (err as Error).message };
    }
  }

  /**
   * CBP's own connectivity proof: the bridge puts a probe on TRADE.VERIFY.QR
   * and waits for the queue manager to echo it back on TRADE.VERIFY.QL.
   * Success means TLS, channel, and queue access are all working.
   */
  async verify(): Promise<{ ok: boolean; detail?: string; echoed?: string }> {
    try {
      return await this.call<{ ok: boolean; detail?: string; echoed?: string }>('POST', '/verify', undefined, 45_000);
    } catch (err) {
      return { ok: false, detail: (err as Error).message };
    }
  }

  async close(): Promise<void> {
    /* stateless HTTP client — nothing to close */
  }
}
