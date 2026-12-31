import type { ApprovalAction, ApprovalRow } from '@/types/approval';

/** What is asked for. */
export const ACTION: Record<ApprovalAction, { name: string; to: string }> = {
  SEND: { name: 'Send', to: 'to send it to CBP' },
  CORRECT: { name: 'Correction', to: 'to send a correction to CBP' },
  CANCEL: { name: 'Deletion', to: 'to delete it at CBP' },
  RELEASE: { name: 'Release', to: 'to ask CBP to release the cargo' },
  EVENT: { name: 'In-bond event', to: 'to report an event to CBP' },
};

/** A document goes with the same action as its entry does. */
export const askedFor = ({ entityType, action }: Pick<ApprovalRow, 'entityType' | 'action'>) => (entityType === 'document' ? { name: 'Document', to: 'to send a document to CBP' } : ACTION[action]);

/** In the question, when only approval is asked for. */
export const ASKING = 'The approver gets it exactly as it is now. If it changes after that, you have to ask again.';

export const named = (names: string[]) => (names.length > 3 ? `${names.slice(0, 2).join(', ')} or ${names.length - 2} others` : names.join(' or '));
