/** After the provider refuses a call, the status says so, and goes back by itself when calls work again. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const create = vi.hoisted(() => vi.fn());
vi.mock('openai', async (original) => {
  const real = await original<typeof import('openai')>();
  return { ...real, default: class extends real.default { chat = { completions: { create } } as never; } };
});

process.env.AI_ASSESSMENT_ENABLED = 'true';
process.env.AI_API_KEY = 'test-key';

const { complete, getStatus, isAvailable, resetHealth } = await import('../ai.js');

const noCredit = () => Object.assign(new Error('You have no credits remaining.'), { status: 429 });
const ask = () => complete({ userId: 'u1', systemPrompt: 's', userPrompt: 'p' });
const reply = { choices: [{ message: { content: 'ok' } }] };

beforeEach(() => { create.mockReset(); resetHealth(); vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('AI status after a provider failure', () => {
  it('says AI is unavailable, in words a customer can read', async () => {
    expect(getStatus('u1').enabled).toBe(true);
    create.mockRejectedValue(noCredit());
    await expect(ask()).rejects.toThrow();
    expect(getStatus('u1')).toEqual({ enabled: false, reason: 'AI is unavailable right now.' });
    expect(isAvailable()).toBe(false);
  });

  it('stays available after our own bad request', async () => {
    create.mockRejectedValue(Object.assign(new Error('Invalid schema'), { status: 400 }));
    await expect(ask()).rejects.toThrow();
    expect(isAvailable()).toBe(true);
  });

  it('comes back at once when any call works', async () => {
    create.mockRejectedValueOnce(noCredit()).mockResolvedValue(reply);
    await expect(ask()).rejects.toThrow();
    await ask();
    expect(isAvailable()).toBe(true);
  });

  it('checks again after a minute, and only then, when somebody asks', async () => {
    create.mockRejectedValueOnce(noCredit()).mockResolvedValue(reply);
    await expect(ask()).rejects.toThrow();
    isAvailable();
    expect(create).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(61_000);
    expect(isAvailable()).toBe(false); // not claimed to work until a call has worked
    isAvailable();
    expect(create).toHaveBeenCalledTimes(2); // one check, however many ask
    await vi.advanceTimersByTimeAsync(0);
    expect(isAvailable()).toBe(true);
  });

  it('keeps saying unavailable while the check keeps failing', async () => {
    create.mockRejectedValue(noCredit());
    await expect(ask()).rejects.toThrow();
    vi.advanceTimersByTime(61_000);
    isAvailable();
    await vi.advanceTimersByTimeAsync(0);
    expect(isAvailable()).toBe(false);
    expect(create).toHaveBeenCalledTimes(2);
  });
});
