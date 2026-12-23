import { beforeEach, describe, expect, it, vi } from 'vitest';

const create = vi.hoisted(() => vi.fn());
vi.mock('openai', async (original) => {
  const real = await original<typeof import('openai')>();
  return { ...real, default: class extends real.default { chat = { completions: { create } } as never; } };
});

process.env.AI_ASSESSMENT_ENABLED = 'true';
process.env.AI_API_KEY = 'test-key';
process.env.AI_MODEL = 'gpt-4o';

const { AiRateLimitedError, readDocument } = await import('../ai.js');

const schema = { name: 'document_facts', schema: { type: 'object', properties: {}, required: [], additionalProperties: false } };
const call = (over: Record<string, unknown> = {}) => readDocument({
  userId: 'user-1', systemPrompt: 'RULES', schema, rateBucket: { key: 'doc-read', limit: 2 },
  parts: [{ type: 'text', text: '[p1.l1] SHIPPER' }, { type: 'image', mime: 'image/png', data: Buffer.from('png') }],
  ...over,
});
const answer = (content: string, finish = 'stop') => ({ choices: [{ message: { content }, finish_reason: finish }], usage: { prompt_tokens: 2100, completion_tokens: 340 } });

beforeEach(() => {
  create.mockReset();
});

describe('readDocument', () => {
  it('asks for strict JSON at temperature 0 and does not let the provider store the request', async () => {
    create.mockResolvedValue(answer('{}'));
    await call({ userId: 'user-a' });
    const request = create.mock.calls[0][0];
    expect(request).toMatchObject({
      model: 'gpt-4o', temperature: 0, store: false,
      response_format: { type: 'json_schema', json_schema: { name: 'document_facts', strict: true, schema: schema.schema } },
    });
  });

  it('keeps the rules in the system message and sends the document as text and inline images', async () => {
    create.mockResolvedValue(answer('{}'));
    await call({ userId: 'user-b' });
    const [system, user] = create.mock.calls[0][0].messages;
    expect(system).toEqual({ role: 'system', content: 'RULES' });
    expect(user.content).toEqual([
      { type: 'text', text: '[p1.l1] SHIPPER' },
      { type: 'image_url', image_url: { url: `data:image/png;base64,${Buffer.from('png').toString('base64')}`, detail: 'high' } },
    ]);
  });

  it('returns the text, token counts and whether the reply was cut off', async () => {
    create.mockResolvedValue(answer('{"a":', 'length'));
    await expect(call({ userId: 'user-c' })).resolves.toEqual({ text: '{"a":', model: 'gpt-4o', inputTokens: 2100, outputTokens: 340, truncated: true });
  });

  it('uses the model it is given', async () => {
    create.mockResolvedValue(answer('{}'));
    await call({ userId: 'user-d', model: 'gpt-5.4-mini' });
    expect(create.mock.calls[0][0].model).toBe('gpt-5.4-mini');
    // A reasoning model takes no temperature.
    expect(create.mock.calls[0][0]).not.toHaveProperty('temperature');
  });

  it('stops at its own daily budget, separate from the general one', async () => {
    create.mockResolvedValue(answer('{}'));
    await call({ userId: 'user-e' });
    await call({ userId: 'user-e' });
    await expect(call({ userId: 'user-e' })).rejects.toBeInstanceOf(AiRateLimitedError);
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('does not count a failed call against the budget', async () => {
    create.mockRejectedValueOnce(new Error('503'));
    await expect(call({ userId: 'user-f' })).rejects.toThrow('503');
    create.mockResolvedValue(answer('{}'));
    await call({ userId: 'user-f' });
    await call({ userId: 'user-f' });
    expect(create).toHaveBeenCalledTimes(3);
  });
});
