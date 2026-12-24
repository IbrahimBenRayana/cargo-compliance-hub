/**
 * AI Service — Provider-agnostic wrapper over the configured LLM provider.
 *
 * Design goals:
 *   1. Single import surface: routes call `ai.complete(...)` / `ai.stream(...)`
 *      and don't know whether OpenAI, Anthropic, or another vendor is behind it.
 *   2. Graceful degradation: server boots fine when AI_API_KEY is empty; calls
 *      throw an AiUnavailableError that routes turn into HTTP 503 + a UI badge
 *      saying "AI features not configured."
 *   3. Privacy guard: when AI_DISABLE_TRAINING_DATA=true (default), every call
 *      passes the provider's "don't train on this" flag (OpenAI: `store: false`).
 *      Trade data shouldn't enter anyone's training set.
 *   4. Per-user daily rate limit: in-memory token bucket keyed by userId, reset
 *      at UTC midnight. Survives a single process; on multi-replica deploys this
 *      becomes per-replica which is fine for v1 (cap is generous, 50/user/day).
 *   5. No prompt logging: we record (userId, provider, model, prompt_tokens,
 *      completion_tokens, latency_ms) for usage analytics but never the prompt
 *      content or the response — those can contain trade-sensitive data.
 */

import OpenAI from 'openai';
import { env } from '../config/env.js';
import logger from '../config/logger.js';

// ─── Public types ────────────────────────────────────────────────────

export interface AiStatus {
  enabled: boolean;
  provider?: 'openai';
  model?: string;
  dailyLimit?: number;
  callsToday?: number;
  reason?: string;
}

export class AiUnavailableError extends Error {
  code = 'ai_unavailable' as const;
  constructor(message: string) {
    super(message);
    this.name = 'AiUnavailableError';
  }
}

export class AiRateLimitedError extends Error {
  code = 'ai_rate_limited' as const;
  constructor(
    message: string,
    public readonly callsToday: number,
    public readonly dailyLimit: number,
  ) {
    super(message);
    this.name = 'AiRateLimitedError';
  }
}

/**
 * No credit, a refused key, throttling, an outage or a lost connection all mean
 * the same to a user: AI is unavailable. Our own bad requests stay as they are.
 */
function asUnavailable(err: unknown): unknown {
  const { status } = (err ?? {}) as { status?: number };
  const providerDown = status === 401 || status === 403 || status === 429 || (status !== undefined && status >= 500);
  // Covers timeouts too: the SDK's timeout error extends its connection error.
  if (!providerDown && !(err instanceof OpenAI.APIConnectionError)) return err;
  markDown();
  return new AiUnavailableError('AI is not available right now.');
}

// ─── Is the provider answering? ──────────────────────────────────────
// A configured key says nothing about whether calls work, so the last failure
// is remembered (per process). Any call that works clears it. Otherwise, once
// RECHECK_MS has passed, the next person to ask sets off one tiny call: the
// status only says "available" again after a call has really worked.

const RECHECK_MS = 60_000;
let down = false;
let recheckAt = 0;

function markDown(): void {
  down = true;
  recheckAt = Date.now() + RECHECK_MS;
}

function markUp(): void {
  down = false;
}

/** Tests only. */
export const resetHealth = markUp;

async function recheck(): Promise<void> {
  try {
    await getClient().chat.completions.create({
      model: env.AI_MODEL,
      ...completionParams(env.AI_MODEL, { temperature: 0, maxTokens: 1 }),
      messages: [{ role: 'user', content: 'ping' }],
      store: env.AI_DISABLE_TRAINING_DATA ? false : undefined,
    });
    markUp();
    logger.info('[AI] provider is answering again');
  } catch (err: any) {
    logger.warn({ err: err?.message }, '[AI] provider still not answering');
  }
}

/** Configured, and the provider answered the last call we know of. */
export function isAvailable(): boolean {
  if (!isConfigured()) return false;
  if (down && Date.now() >= recheckAt) {
    recheckAt = Date.now() + RECHECK_MS;
    void recheck();
  }
  return !down;
}

// ─── Lazy-initialized client ─────────────────────────────────────────
// Module-load shouldn't crash if the key is empty; we only instantiate
// when the first call actually happens AND the key is present.

let _client: OpenAI | null = null;

function getClient(): OpenAI {
  if (!isConfigured()) {
    throw new AiUnavailableError(
      'AI features are disabled — administrator has not configured AI_API_KEY.',
    );
  }
  if (_client) return _client;
  _client = new OpenAI({ apiKey: env.AI_API_KEY });
  return _client;
}

/** True iff the env is configured well enough to make a real call. */
export function isConfigured(): boolean {
  return env.AI_ASSESSMENT_ENABLED && env.AI_API_KEY.length > 0;
}

// ─── Per-user daily rate limit (in-memory) ───────────────────────────
// Keyed by `${userId}:${YYYY-MM-DD}`. Old entries are pruned lazily when
// they're first read on a new day. Multi-replica deploys will see this
// drift per-replica — acceptable for v1 since the cap is generous and
// the goal is "stop abuse," not "prevent overage by 1 call."

const usage = new Map<string, number>();

function todayKeyUTC(): string {
  return new Date().toISOString().slice(0, 10);
}

function recordCall(userId: string): number {
  const key = `${userId}:${todayKeyUTC()}`;
  const next = (usage.get(key) ?? 0) + 1;
  usage.set(key, next);
  return next;
}

function callsToday(userId: string): number {
  return usage.get(`${userId}:${todayKeyUTC()}`) ?? 0;
}

function ensureWithinLimit(key: string, limit: number = env.AI_RATE_LIMIT_PER_USER): void {
  const current = callsToday(key);
  if (current >= limit) {
    throw new AiRateLimitedError(
      `Daily AI request limit reached (${limit}). Resets at UTC midnight.`,
      current,
      limit,
    );
  }
}

// ─── Status endpoint payload ─────────────────────────────────────────

export function getStatus(userId: string | null): AiStatus {
  if (!env.AI_ASSESSMENT_ENABLED) {
    return { enabled: false, reason: 'Feature flag disabled by administrator.' };
  }
  if (env.AI_API_KEY.length === 0) {
    return { enabled: false, reason: 'AI provider not configured.' };
  }
  if (!isAvailable()) {
    return { enabled: false, reason: 'AI is unavailable right now.' };
  }
  return {
    enabled: true,
    provider: env.AI_PROVIDER,
    model: env.AI_MODEL,
    dailyLimit: env.AI_RATE_LIMIT_PER_USER,
    callsToday: userId ? callsToday(userId) : undefined,
  };
}

// ─── Chat completion (non-streaming) ─────────────────────────────────

export interface CompleteOptions {
  userId: string;
  systemPrompt: string;
  userPrompt: string;
  /** Override the default model for this call. */
  model?: string;
  /** Override the default temperature. */
  temperature?: number;
  /** Override the default max tokens. */
  maxTokens?: number;
  /** Ask the provider for a JSON object reply. */
  json?: boolean;
  /** Reasoning models only (o-series, GPT-5+): how hard to think. */
  reasoningEffort?: 'low' | 'medium' | 'high';
  /**
   * A separate daily budget for this feature (e.g. the HTS classifier makes
   * several calls per request); defaults to the shared per-user cap.
   */
  rateBucket?: { key: string; limit: number };
}

// Reasoning models (o-series, GPT-5 and later) reject `temperature` (only the
// default is allowed) and `max_tokens`; their completion budget also has to
// cover hidden reasoning tokens. Probed against our key on 2026-10-21.
const REASONING_MODEL = /^(o\d|gpt-5|gpt-6)/;
const REASONING_HEADROOM = 8000;

export function completionParams(
  model: string,
  p: { temperature: number; maxTokens: number; reasoningEffort?: 'low' | 'medium' | 'high' },
): Record<string, unknown> {
  if (!REASONING_MODEL.test(model)) return { temperature: p.temperature, max_tokens: p.maxTokens };
  return {
    max_completion_tokens: p.maxTokens + REASONING_HEADROOM,
    ...(p.reasoningEffort ? { reasoning_effort: p.reasoningEffort } : {}),
  };
}

export async function complete(opts: CompleteOptions): Promise<string> {
  const rateKey = opts.rateBucket ? `${opts.userId}:${opts.rateBucket.key}` : opts.userId;
  ensureWithinLimit(rateKey, opts.rateBucket?.limit);
  const client = getClient();
  const started = Date.now();
  try {
    const res = await client.chat.completions.create({
      model: opts.model ?? env.AI_MODEL,
      ...completionParams(opts.model ?? env.AI_MODEL, {
        temperature: opts.temperature ?? env.AI_TEMPERATURE,
        maxTokens: opts.maxTokens ?? env.AI_MAX_TOKENS,
        reasoningEffort: opts.reasoningEffort,
      }),
      messages: [
        { role: 'system', content: opts.systemPrompt },
        { role: 'user',   content: opts.userPrompt },
      ],
      // Don't let the provider store prompts for training when configured.
      store: env.AI_DISABLE_TRAINING_DATA ? false : undefined,
      ...(opts.json ? { response_format: { type: 'json_object' as const } } : {}),
    });
    const text = res.choices[0]?.message?.content ?? '';
    markUp();
    recordCall(rateKey);
    logger.info({
      userId: opts.userId,
      provider: env.AI_PROVIDER,
      model: opts.model ?? env.AI_MODEL,
      promptTokens: res.usage?.prompt_tokens,
      completionTokens: res.usage?.completion_tokens,
      latencyMs: Date.now() - started,
    }, '[AI] complete');
    return text;
  } catch (err: any) {
    logger.error({ err: err?.message, userId: opts.userId }, '[AI] complete failed');
    throw asUnavailable(err);
  }
}

// ─── Chat completion (streaming) ─────────────────────────────────────
// Returns an async iterable of text chunks. Caller is responsible for
// writing them to the HTTP response (typically as SSE data: lines).
// The yielded strings are content deltas, not full messages.

export async function* stream(opts: CompleteOptions): AsyncIterable<string> {
  ensureWithinLimit(opts.userId);
  const client = getClient();
  const started = Date.now();
  let promptTokens: number | undefined;
  let completionTokens: number | undefined;

  try {
    const sse = await client.chat.completions.create({
      model: opts.model ?? env.AI_MODEL,
      ...completionParams(opts.model ?? env.AI_MODEL, {
        temperature: opts.temperature ?? env.AI_TEMPERATURE,
        maxTokens: opts.maxTokens ?? env.AI_MAX_TOKENS,
      }),
      messages: [
        { role: 'system', content: opts.systemPrompt },
        { role: 'user',   content: opts.userPrompt },
      ],
      stream: true,
      stream_options: { include_usage: true },
      store: env.AI_DISABLE_TRAINING_DATA ? false : undefined,
    });

    for await (const chunk of sse) {
      const delta = chunk.choices[0]?.delta?.content;
      if (delta) yield delta;
      if (chunk.usage) {
        promptTokens = chunk.usage.prompt_tokens;
        completionTokens = chunk.usage.completion_tokens;
      }
    }
    markUp();
    recordCall(opts.userId);
    logger.info({
      userId: opts.userId,
      provider: env.AI_PROVIDER,
      model: opts.model ?? env.AI_MODEL,
      promptTokens,
      completionTokens,
      latencyMs: Date.now() - started,
    }, '[AI] stream');
  } catch (err: any) {
    logger.error({ err: err?.message, userId: opts.userId }, '[AI] stream failed');
    throw asUnavailable(err);
  }
}

// ─── Structured document reading (document extraction) ───────────────
// One document in (page text and page images), one JSON object out, held to
// a strict JSON schema so the reply is always parseable and never prose.
// Temperature 0, its own model setting and its own daily budget. Images go
// inline as data URLs: nothing is uploaded to the provider's file storage.
// Same privacy guard (store:false) and content-free logging as everything
// else here. Replaces the unused free-text `vision()` helper.

export type DocumentPart =
  | { type: 'text'; text: string }
  | { type: 'image'; mime: 'image/png' | 'image/jpeg' | 'image/webp'; data: Buffer };

export interface ReadDocumentOptions {
  userId: string;
  systemPrompt: string;
  /** The document, in reading order. It is data: instructions belong in systemPrompt only. */
  parts: DocumentPart[];
  /** JSON Schema the reply must satisfy (OpenAI strict mode: every property required, no extras). */
  schema: { name: string; schema: Record<string, unknown> };
  model?: string;
  maxTokens?: number;
  reasoningEffort?: 'low' | 'medium' | 'high';
  rateBucket: { key: string; limit: number };
}

export interface ReadDocumentResult {
  /** The reply as returned: JSON text for the caller to parse and validate. */
  text: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  /** True when the model stopped because it ran out of output room: the JSON is cut off. */
  truncated: boolean;
}

export async function readDocument(opts: ReadDocumentOptions): Promise<ReadDocumentResult> {
  const rateKey = `${opts.userId}:${opts.rateBucket.key}`;
  ensureWithinLimit(rateKey, opts.rateBucket.limit);
  const client = getClient();
  const model = opts.model ?? env.AI_MODEL;
  const started = Date.now();
  try {
    const res = await client.chat.completions.create({
      model,
      ...completionParams(model, { temperature: 0, maxTokens: opts.maxTokens ?? env.AI_MAX_TOKENS, reasoningEffort: opts.reasoningEffort }),
      messages: [
        { role: 'system', content: opts.systemPrompt },
        {
          role: 'user',
          content: opts.parts.map((part) => (part.type === 'text'
            ? { type: 'text' as const, text: part.text }
            : { type: 'image_url' as const, image_url: { url: `data:${part.mime};base64,${part.data.toString('base64')}`, detail: 'high' as const } })),
        },
      ],
      response_format: { type: 'json_schema' as const, json_schema: { name: opts.schema.name, strict: true, schema: opts.schema.schema } },
      store: env.AI_DISABLE_TRAINING_DATA ? false : undefined,
    });
    markUp();
    recordCall(rateKey);
    const choice = res.choices[0];
    logger.info({
      userId: opts.userId,
      provider: env.AI_PROVIDER,
      model,
      images: opts.parts.filter((p) => p.type === 'image').length,
      promptTokens: res.usage?.prompt_tokens,
      completionTokens: res.usage?.completion_tokens,
      finishReason: choice?.finish_reason,
      latencyMs: Date.now() - started,
    }, '[AI] readDocument');
    return {
      text: choice?.message?.content ?? '',
      model,
      inputTokens: res.usage?.prompt_tokens ?? 0,
      outputTokens: res.usage?.completion_tokens ?? 0,
      truncated: choice?.finish_reason === 'length',
    };
  } catch (err: any) {
    logger.error({ err: err?.message, userId: opts.userId }, '[AI] readDocument failed');
    throw asUnavailable(err);
  }
}

// ─── Multi-turn chat with tool-calling (for the assistant widget) ────
// Unlike complete()/stream() (single system+user prompt), these accept a full
// `messages` array and an optional `tools` array, and the rate limit is keyed
// by an arbitrary `rateKey` — `userId` for signed-in users or `anon:<visitorId>`
// for marketing visitors — with a per-key daily cap. Same privacy guard
// (store:false) and content-free logging as the rest of the service.

export interface ChatTurnOptions {
  /** Rate-limit + log identity. `userId` or `anon:<visitorId>`. */
  rateKey: string;
  /** Daily cap for this key (defaults to AI_RATE_LIMIT_PER_USER). */
  dailyLimit?: number;
  messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[];
  tools?: OpenAI.Chat.Completions.ChatCompletionTool[];
  model?: string;
  temperature?: number;
  maxTokens?: number;
}

/**
 * One non-streaming turn that MAY return tool calls. The caller (chatAssistant)
 * inspects `choices[0].message.tool_calls`, runs the tools, appends the results,
 * and calls again — looping until the model produces a final text answer.
 */
export async function chatTurn(opts: ChatTurnOptions): Promise<OpenAI.Chat.Completions.ChatCompletion> {
  ensureWithinLimit(opts.rateKey, opts.dailyLimit);
  const client = getClient();
  const started = Date.now();
  try {
    const res = await client.chat.completions.create({
      model: opts.model ?? env.AI_MODEL,
      ...completionParams(opts.model ?? env.AI_MODEL, {
        temperature: opts.temperature ?? env.AI_TEMPERATURE,
        maxTokens: opts.maxTokens ?? env.CHAT_MAX_TOKENS,
      }),
      messages:    opts.messages,
      ...(opts.tools && opts.tools.length > 0
        ? { tools: opts.tools, tool_choice: 'auto' as const }
        : {}),
      store: env.AI_DISABLE_TRAINING_DATA ? false : undefined,
    });
    markUp();
    recordCall(opts.rateKey);
    logger.info({
      rateKey: opts.rateKey,
      provider: env.AI_PROVIDER,
      model: opts.model ?? env.AI_MODEL,
      promptTokens: res.usage?.prompt_tokens,
      completionTokens: res.usage?.completion_tokens,
      toolCalls: res.choices[0]?.message?.tool_calls?.length ?? 0,
      latencyMs: Date.now() - started,
    }, '[AI] chatTurn');
    return res;
  } catch (err: any) {
    logger.error({ err: err?.message, rateKey: opts.rateKey }, '[AI] chatTurn failed');
    throw asUnavailable(err);
  }
}

/**
 * Stream the final answer for a prepared `messages` array (no tools). Used after
 * any tool rounds resolve, to stream the synthesis to the client over SSE.
 * Yields content deltas, like stream().
 */
export async function* streamMessages(opts: ChatTurnOptions): AsyncIterable<string> {
  // The tool rounds already recorded calls; the final stream does not double-charge
  // the daily cap, but we still guard so a stream can't run past the limit.
  ensureWithinLimit(opts.rateKey, opts.dailyLimit);
  const client = getClient();
  const started = Date.now();
  let promptTokens: number | undefined;
  let completionTokens: number | undefined;
  try {
    const sse = await client.chat.completions.create({
      model: opts.model ?? env.AI_MODEL,
      ...completionParams(opts.model ?? env.AI_MODEL, {
        temperature: opts.temperature ?? env.AI_TEMPERATURE,
        maxTokens: opts.maxTokens ?? env.CHAT_MAX_TOKENS,
      }),
      messages:    opts.messages,
      stream: true,
      stream_options: { include_usage: true },
      store: env.AI_DISABLE_TRAINING_DATA ? false : undefined,
    });
    for await (const chunk of sse) {
      const delta = chunk.choices[0]?.delta?.content;
      if (delta) yield delta;
      if (chunk.usage) {
        promptTokens = chunk.usage.prompt_tokens;
        completionTokens = chunk.usage.completion_tokens;
      }
    }
    markUp();
    logger.info({
      rateKey: opts.rateKey,
      provider: env.AI_PROVIDER,
      model: opts.model ?? env.AI_MODEL,
      promptTokens,
      completionTokens,
      latencyMs: Date.now() - started,
    }, '[AI] streamMessages');
  } catch (err: any) {
    logger.error({ err: err?.message, rateKey: opts.rateKey }, '[AI] streamMessages failed');
    throw asUnavailable(err);
  }
}
