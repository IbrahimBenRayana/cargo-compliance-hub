/** When the AI provider cannot serve us (no credit, bad key, outage), callers get "unavailable", not a retry-able mystery. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const create = vi.hoisted(() => vi.fn());
// The SDK's real error classes, with only the request replaced.
vi.mock('openai', async (original) => {
  const real = await original<typeof import('openai')>();
  return { ...real, default: class extends real.default { chat = { completions: { create } } as never; } };
});

process.env.AI_ASSESSMENT_ENABLED = 'true';
process.env.AI_API_KEY = 'test-key';

const { default: OpenAI } = await import('openai');
const { AiUnavailableError, complete, streamMessages } = await import('../ai.js');

const providerError = (status: number, message: string) => Object.assign(new Error(message), { status });
const ask = () => complete({ userId: 'u1', systemPrompt: 's', userPrompt: 'p' });

beforeEach(() => { create.mockReset(); });

describe('AI provider failures', () => {
  it.each([
    [429, 'You have no credits remaining.'],
    [401, 'Incorrect API key'],
    [503, 'Overloaded'],
  ])('reports %i as AI unavailable', async (status, message) => {
    create.mockRejectedValue(providerError(status, message));
    await expect(ask()).rejects.toBeInstanceOf(AiUnavailableError);
  });

  it('reports a lost connection as AI unavailable', async () => {
    create.mockRejectedValue(new OpenAI.APIConnectionTimeoutError());
    await expect(ask()).rejects.toMatchObject({ code: 'ai_unavailable' });
  });

  it('covers the chat stream too', async () => {
    create.mockRejectedValue(providerError(429, 'You have no credits remaining.'));
    const read = async () => { for await (const _ of streamMessages({ rateKey: 'u1', messages: [] })) { /* drain */ } };
    await expect(read()).rejects.toMatchObject({ code: 'ai_unavailable' });
  });

  it('leaves our own bad request as it is', async () => {
    create.mockRejectedValue(providerError(400, 'Invalid schema'));
    await expect(ask()).rejects.toMatchObject({ status: 400 });
  });
});
