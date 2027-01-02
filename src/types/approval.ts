/** Approval before a filing goes to CBP (docs/specs/filing-approval.md). */
import type { InbondEventAction } from '@/api/client';

export type ApprovalKind = 'filing' | 'abi_document' | 'inbond_filing' | 'inbond_event' | 'air_house_waybill' | 'document';
export type ApprovalAction = 'SEND' | 'CORRECT' | 'CANCEL' | 'RELEASE' | 'EVENT';

export interface ApprovalTeam {
  scope: 'OFF' | 'ENTRIES' | 'ALL';
  emergencySend: boolean;
  /** Files over the route that cannot carry approvals. */
  legacyRoute: boolean;
  /** The last three only for a licence holder. */
  approvers: Array<{ id: string; userId: string; name: string; isLicenceHolder: boolean; since: string; email?: string; licenceNumber?: string | null; twoStep?: boolean }>;
  me: { mayApprove: boolean; mayChange: boolean; mayTurnOn: boolean; twoStepNeeded: boolean };
  /** The team, for whoever may name somebody. */
  people?: ApprovalPerson[];
}
export interface ApprovalPerson { userId: string; name: string; email: string; missing: 'VIEWER' | 'EMAIL_NOT_VERIFIED' | 'TWO_STEP_NEEDED' | null }

export type ApproversChange =
  | { what: 'settings'; body: { scope?: ApprovalTeam['scope']; emergencySend?: boolean; licenceHolder?: { userId: string; licenceNumber: string } } }
  | { what: 'name'; body: { userId: string; isLicenceHolder: boolean; licenceNumber: string | null } }
  | { what: 'remove'; id: string };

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
  /** Why it no longer counts. */
  problem: 'CHANGED' | 'APPROVER_GONE' | null;
}
export interface QueuedApproval extends ApprovalRow { label: string; importer: string | null; linkUrl: string | null }
export interface ApprovalPast extends ApprovalRow {
  warnings: string[];
  duplicateReason: string | null;
  /** Of one that is still open, what its page does not show: the edits of an ISF correction next to what CBP holds, the reason of an air amendment, an in-bond event. */
  proposed: { edits?: Record<string, unknown>; held?: Record<string, unknown>; amendment?: string; event?: { action: InbondEventAction; occurredAt: string }; document?: ProposedDocument } | null;
}

/** A document of an entry, for CBP: what it is sent as. */
export interface ProposedDocument { fileName: string; label: string; name: string; agencies: string[]; agencyNames?: string[]; entryId?: string; /** CBP's number, UNSOLICITED or UNKNOWN. */ request: string; /** The notice it answers. */ answers?: string; forCorrection?: true; replaces?: string }

/** Goes with a send: only ask, or send without approval and say why. */
export interface SendAs { askApproval?: true; emergencyReason?: string }
