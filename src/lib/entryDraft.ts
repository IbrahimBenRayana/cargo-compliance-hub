/** The chosen client travels with an entry's draft in the wizard, and is saved beside its data, never in it. */
import type { ABIDocumentDraft, AbiDocument } from '@/api/client';

export const draftOfEntry = (doc: Pick<AbiDocument, 'payload' | 'clientId'>): ABIDocumentDraft => ({ ...doc.payload, ...(doc.clientId && { clientId: doc.clientId }) });

export function besideThePayload<T extends { payload?: ABIDocumentDraft }>({ payload, ...rest }: T) {
  const { clientId, ...data } = payload ?? {};
  return { ...rest, ...(payload && { payload: data }), ...(clientId !== undefined && { clientId }) };
}
