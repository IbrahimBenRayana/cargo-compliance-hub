/**
 * Whether a filing may go to CBP when the broker wants approvals
 * (docs/specs/filing-approval.md). Pure: the send asks it with what the
 * database says, in the transaction that claims the filing.
 */
import { createHash } from 'node:crypto';

export type ApprovalEntity = 'filing' | 'abi_document' | 'inbond_filing' | 'inbond_event' | 'air_house_waybill'
  /** A paper of an entry, to CBP's Document Image System (docs/specs/dis.md). */
  | 'document';
export type ApprovalAction = 'SEND' | 'CORRECT' | 'CANCEL' | 'RELEASE' | 'EVENT';

/** Left out with the scope ENTRIES. */
const ONLY_WITH_ALL: readonly ApprovalEntity[] = ['filing', 'air_house_waybill'];

export function needsApproval(scope: string, kind: ApprovalEntity): boolean {
  if (scope === 'OFF') return false;
  // A setting this version does not know asks for more, never for less.
  return !(scope === 'ENTRIES' && ONLY_WITH_ALL.includes(kind));
}

export interface Question {
  /** organizations.approval_scope */
  scope: string;
  kind: ApprovalEntity;
  action: ApprovalAction;
  /** A person sending one filing, a person sending several, or a key. */
  by: 'APP' | 'BULK' | 'API';
  contentHash: string;
  warningKeys: string[];
  /** The approval given for this record and action and not used yet. */
  approval: { id: string; contentHash: string; warningKeys: string[]; /** The right it was given under has not ended. */ rightLive: boolean } | null;
  senderMayApprove: boolean;
  /** `reason`: null when nobody asked for an emergency send. */
  emergency: { allowed: boolean; reason: string | null };
}

const REFUSALS = {
  APPROVAL_NEEDED: 'This filing needs approval before it goes to CBP. Nothing was sent.',
  APPROVAL_OUTDATED: 'What would go to CBP is no longer what was approved. Nothing was sent. Ask for approval again.',
  APPROVAL_NEW_WARNING: 'There is a warning the approver has not seen. Nothing was sent. Ask for approval again.',
  APPROVAL_VOID: 'The person who approved this can no longer approve filings. Nothing was sent. Ask for approval again.',
  EMERGENCY_NOT_ALLOWED: 'This cannot be sent without approval. Nothing was sent.',
  EMERGENCY_REASON: 'Say in a few words why this cannot wait for approval. Nothing was sent.',
} as const;

export type Decision =
  | { ok: true; use: 'NOT_NEEDED' | 'OWN_SEND' | 'EMERGENCY' }
  | { ok: true; use: 'APPROVAL'; approvalId: string }
  | { ok: false; code: keyof typeof REFUSALS; message: string };

const refuse = (code: keyof typeof REFUSALS): Decision => ({ ok: false, code, message: REFUSALS[code] });

export function decide(q: Question): Decision {
  if (!needsApproval(q.scope, q.kind)) return { ok: true, use: 'NOT_NEEDED' };

  const { approval } = q;
  const problem = !approval ? 'APPROVAL_NEEDED'
    : !approval.rightLive ? 'APPROVAL_VOID'
    : approval.contentHash !== q.contentHash ? 'APPROVAL_OUTDATED'
    : !allKnown(q.warningKeys, approval.warningKeys) ? 'APPROVAL_NEW_WARNING'
    : null;
  if (approval && !problem) return { ok: true, use: 'APPROVAL', approvalId: approval.id };

  if (q.senderMayApprove && q.by === 'APP') return { ok: true, use: 'OWN_SEND' };
  if (q.emergency.reason?.trim()) {
    if (!q.emergency.allowed || q.by !== 'APP' || q.action === 'CANCEL') return refuse('EMERGENCY_NOT_ALLOWED');
    return q.emergency.reason.trim().length >= 5 ? { ok: true, use: 'EMERGENCY' } : refuse('EMERGENCY_REASON');
  }
  return refuse(problem ?? 'APPROVAL_NEEDED');
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/** What goes to CBP, without the envelope that differs on every send and with the contact person blank. */
export interface FilingContent {
  lines: string[];
  filerCode: string;
  /** CERT or PROD: approved for a test is not approved for real. */
  environment: string;
  /** The port, or for air the originator code. */
  port: string | null;
  clientId: string | null;
}

export function contentHash({ lines, filerCode, environment, port, clientId }: FilingContent): string {
  return sha256(JSON.stringify([lines, filerCode, environment, port, clientId]));
}

/**
 * Said because time passed, not because the filing changed: that it is late or
 * how many hours are left. Whoever sends sees it. It must not stop a filing
 * that was approved in time.
 */
const FROM_THE_CLOCK: readonly string[] = ['DEADLINE_PASSED', 'FDA_PN_TIMING'];

/** Whether the approver saw each of these warnings, apart from what the clock adds. */
export const allKnown = (now: string[], seen: string[]) => now.every((key) => FROM_THE_CLOCK.includes(key) || seen.includes(key));

/** A code alone hides that a warning now says something else. */
export function warningKey(warning: { code: string; message: string }): string {
  if (FROM_THE_CLOCK.includes(warning.code)) return warning.code;
  return `${warning.code}:${sha256(warning.message).slice(0, 16)}`;
}
