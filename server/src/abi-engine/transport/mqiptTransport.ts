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
import type { AbiTransport, BrowsedMessage, SendReceipt, TransportHealth } from './contract.js';

/** Error prefix for a bridge refusal made before any MQ call (provably not sent). */
export const BRIDGE_REFUSED = 'mq-bridge refused before sending';

export interface MqiptConfig {
  /** Base URL of the mq-bridge sidecar (internal network only). */
  bridgeUrl: string;
  /** Shared secret sent as X-Bridge-Token when set. */
  token?: string;
  /**
   * Business queue pair on the bridge: abi (default) or air, the ACE Air
   * Manifest pair (docs/specs/air-ams-native.md). Air messages go as raw
   * text: the lines given to send() are joined with CRLF, byte for byte.
   */
  channel?: 'abi' | 'air';
}

export class MqiptTransport implements AbiTransport {
  readonly kind = 'mqipt' as const;
  private readonly bridgeUrl: string;
  private readonly token?: string;
  readonly channel: 'abi' | 'air';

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
  private get channelBody(): { channel?: 'air' } {
    return this.channel === 'air' ? { channel: 'air' } : {};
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
      // The bridge refused the channel before touching MQ: nothing was sent.
      if (payload.code === 'CHANNEL_NOT_CONFIGURED' || payload.code === 'UNKNOWN_CHANNEL') {
        throw new Error(`${BRIDGE_REFUSED}: ${typeof payload.error === 'string' ? payload.error : payload.code}`);
      }
      throw new Error(
        typeof payload.error === 'string' ? payload.error : `mq-bridge ${path} failed with HTTP ${res.status}`
      );
    }
    return payload as T;
  }

  async send(lines: string[], opts?: { correlationId?: string }): Promise<SendReceipt> {
    const body = this.channel === 'air'
      ? { channel: 'air', text: lines.join('\r\n'), correlationId: opts?.correlationId }
      : { lines, correlationId: opts?.correlationId };
    const result = await this.call<{ messageId: string }>('POST', '/send', body);
    return { messageId: result.messageId };
  }

  async receive(opts?: { timeoutMs?: number; max?: number }): Promise<string[][]> {
    const result = await this.call<{ batches: string[][] }>('POST', '/receive', {
      timeoutMs: opts?.timeoutMs,
      max: opts?.max,
    }, (opts?.timeoutMs ?? 15_000) + 15_000);
    return result.batches;
  }

  async browse(opts?: { timeoutMs?: number; max?: number }): Promise<BrowsedMessage[]> {
    const result = await this.call<{ messages: BrowsedMessage[] }>('POST', '/browse', {
      ...this.channelBody,
      timeoutMs: opts?.timeoutMs,
      max: opts?.max,
    }, (opts?.timeoutMs ?? 0) + 30_000);
    return result.messages;
  }

  async ack(msgIds: string[]): Promise<{ acked: string[]; missing: string[] }> {
    return this.call<{ acked: string[]; missing: string[] }>('POST', '/ack', { ...this.channelBody, msgIds });
  }

  async healthcheck(): Promise<TransportHealth> {
    try {
      return await this.call<TransportHealth>('GET', this.channel === 'air' ? '/health?channel=air' : '/health');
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
