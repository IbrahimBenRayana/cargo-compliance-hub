/**
 * Plain messages for a refused in-bond send (transmit, cancel, reopen,
 * event transmit). The server's own text is used wherever it has one; the
 * rollout and connection codes get fixed wording so users know nothing was
 * sent and what to do next.
 */
import type { InbondIssue } from '@/api/client';

interface ApiErrorLike {
  status?: number;
  message?: string;
  body?: { error?: string; code?: string; issues?: unknown };
}

export function inbondSendIssues(err: unknown): InbondIssue[] | null {
  const e = err as ApiErrorLike | null;
  if (e?.status !== 422) return null;
  const issues = e.body?.issues;
  return Array.isArray(issues) ? (issues as InbondIssue[]) : null;
}

export function inbondSendErrorMessage(err: unknown, fallback: string): string {
  const e = (err ?? {}) as ApiErrorLike;
  const code = e.body?.code;
  const serverText = e.body?.error;

  if (e.status === 403 && code === 'INBOND_NATIVE_OFF') {
    return 'Sending in-bonds to CBP is not switched on for your account yet. Nothing was sent.';
  }
  if (e.status === 503 && code === 'INBOND_NOT_CERTIFIED') {
    return 'CBP has not cleared us to send in-bonds in this environment yet. Nothing was sent.';
  }
  if (e.status === 503 && code === 'CBP_NOT_CONNECTED') {
    return 'The connection to CBP is down right now. Nothing was sent. Try again in a few minutes.';
  }
  if (e.status === 429) return 'Please wait a moment before trying again';
  if (e.status === 422 && code === 'INBOND_DATA_INCOMPLETE') {
    return serverText || 'Some fields need fixing before this can go to CBP.';
  }
  return serverText || e.message || fallback;
}
