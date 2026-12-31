/**
 * Every AI call FDA suggestions make: as repeatable as the model allows, JSON
 * replies, their own model settings and daily budget, like the HTS classifier.
 */
import { complete } from '../../../ai.js';
import { env } from '../../../../config/env.js';

export const suggestModel = (): string => env.FDA_AI_MODEL || env.AI_MODEL;
export const suggestVerifyModel = (): string => env.FDA_AI_VERIFY_MODEL || suggestModel();
/** Bumped whenever a prompt or a rule changes, so logged suggestions say which build made them. */
export const SUGGEST_VERSION = 'fda-suggest-4';

export async function askJson(userId: string, system: string, user: string, maxTokens = 800, model = suggestModel()): Promise<unknown> {
  const text = await complete({
    userId,
    systemPrompt: system,
    userPrompt: user,
    model,
    temperature: 0,
    maxTokens,
    json: true,
    reasoningEffort: 'low',
    rateBucket: { key: 'fda-suggest', limit: env.FDA_AI_DAILY_CALLS },
  });
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
