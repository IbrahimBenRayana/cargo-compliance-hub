import { useState } from 'react';
import { toast } from 'sonner';
import type { SendApproval } from '@/hooks/useApprovals';
import { useSubmitFiling } from '@/hooks/useFilings';
import { CAPABILITIES, type Capability } from '@/lib/planMeta';
import { fieldLines, missingFields } from '@/lib/sendErrors';
import type { Filing } from '@/types/shipment';
import { refOf } from './status';

/** Sending can be refused by the plan; that opens the upgrade prompt instead of an error. */
export function useSend(onPlanLimit: (p: { capability?: Capability }) => void) {
  const submit = useSubmitFiling();
  const [sendingId, setSendingId] = useState<string | null>(null);
  /** Call only once the confirmation is answered. False when it has to stay open: it now asks for approval. */
  const send = async (f: Filing, approval: SendApproval): Promise<boolean> => {
    setSendingId(f.id);
    try {
      await submit.mutateAsync({ ...f, sendAs: approval.sendAs });
      toast.success(`${refOf(f)} sent to CBP.`);
      return true;
    } catch (err: any) {
      const about = approval.answered(err);
      if (about) return about === 'done';
      const body = err.body || err;
      if (body?.code === 'subscription_required') onPlanLimit({});
      else if (body?.code === 'feature_not_in_plan') onPlanLimit({ capability: (body?.capability as Capability) ?? CAPABILITIES.ISF_FILING });
      else if (missingFields(body)) {
        toast.error(`${refOf(f)} was not sent:\n${fieldLines(missingFields(body)!)}`, { duration: 8000, className: 'whitespace-pre-line' });
      } else toast.error(body?.error || `${refOf(f)} was not sent.`);
      return true;
    } finally {
      setSendingId(null);
    }
  };
  return { send, sendingId };
}
