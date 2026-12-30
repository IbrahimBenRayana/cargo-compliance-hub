/** Approval before a filing goes to CBP (docs/specs/filing-approval.md). */
export type ApprovalKind = 'filing' | 'abi_document' | 'inbond_filing' | 'inbond_event' | 'air_house_waybill';
export type ApprovalAction = 'SEND' | 'CORRECT' | 'CANCEL' | 'RELEASE' | 'EVENT';

export interface ApprovalTeam {
  scope: 'OFF' | 'ENTRIES' | 'ALL';
  emergencySend: boolean;
  approvers: Array<{ id: string; userId: string; name: string; isLicenceHolder: boolean }>;
  me: { mayApprove: boolean };
}

export interface ApprovalRow {
  id: string;
  entityType: ApprovalKind;
  entityId: string;
  action: ApprovalAction;
  kind: 'REQUESTED' | 'OWN_SEND' | 'EMERGENCY';
  status: 'REQUESTED' | 'APPROVED' | 'USED' | 'RETURNED' | 'CANCELLED';
  requestedById: string | null;
  requestedByName: string;
  requestedAt: string;
  decidedByName: string | null;
  decidedAt: string | null;
  note: string | null;
  /** Why a cancelled one ended, as a sentence. */
  endedWhy: string | null;
  reviewedByName: string | null;
  reviewedAt: string | null;
  /** How the message of an emergency send ended. */
  outcome: string | null;
}
export interface QueuedApproval extends ApprovalRow { label: string; importer: string | null; linkUrl: string | null }
export interface ApprovalPast extends ApprovalRow {
  warnings: string[];
  duplicateReason: string | null;
  /** Why it no longer counts. */
  problem: 'CHANGED' | 'APPROVER_GONE' | null;
}

/** Goes with a send: only ask, or send without approval and say why. */
export interface SendAs { askApproval?: true; emergencyReason?: string }
