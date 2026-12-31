/** What sending a document can come to, and who may see that it is possible. */
import type { DisIssue } from '../../abi-engine/dis/index.js';
import { env } from '../../config/env.js';
import { seesRollout } from '../rollout.js';

export interface Caller { id: string; orgId: string; email: string }
export interface Outcome { httpStatus: number; body: Record<string, unknown> }
export const outcome = (httpStatus: number, code: string, error: string, issues?: DisIssue[]): Outcome => ({ httpStatus, body: { code, error, ...(issues && { issues }) } });

/** Thrown where a message is put together; its words are for the person sending. */
export class Refused extends Error {
  constructor(readonly result: Outcome) { super(result.body.error as string); }
}

export const disVisible = (isPlatformAdmin: boolean): boolean => seesRollout(env.DIS_NATIVE, isPlatformAdmin);
