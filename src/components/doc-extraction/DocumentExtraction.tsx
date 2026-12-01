/**
 * Start an ISF from the shipment's documents: choose them, wait while they are
 * read, review what was read, apply. This component owns the flow; the wizard
 * owns the form and decides what to do with the accepted values.
 */
import { useState } from 'react';
import { Loader2 } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { useDecideExtraction, useDiscardExtraction, useExtraction, useStartExtraction } from '@/hooks/useExtraction';
import type { AcceptedValue } from '@/lib/extractionApply';
import type { ExtractionDecision, ExtractionFilingType } from '@/types/extraction';
import { DocumentPicker } from './DocumentPicker';
import { ExtractionReview } from './ExtractionReview';
import { failureText } from './fields';

export function DocumentExtraction({ filingType, filingId, onApply, onClose }: {
  filingType: ExtractionFilingType;
  filingId?: string;
  onApply: (values: AcceptedValue[], documents: number) => void;
  onClose: () => void;
}) {
  const [id, setId] = useState<string>();
  const start = useStartExtraction();
  const extraction = useExtraction(id);
  const decide = useDecideExtraction();
  const discard = useDiscardExtraction();
  const data = extraction.data;

  const read = (files: File[]) => start.mutate({ files, filingType, filingId }, { onSuccess: (r) => setId(r.id) });
  const again = () => { setId(undefined); start.reset(); };
  const close = () => {
    // Discarding deletes the uploaded files too. If that fails they expire on their own.
    if (id) discard.mutate(id);
    onClose();
  };
  const apply = async (values: AcceptedValue[], decided: ExtractionDecision[]) => {
    // Recording the decisions must not stand between the user and their form.
    if (id) await decide.mutateAsync({ id, decisions: decided, filingId }).catch(() => undefined);
    onApply(values, data?.documents.length ?? 0);
  };

  if (!id) {
    return <DocumentPicker onRead={read} onCancel={onClose} busy={start.isPending} error={start.isError ? (start.error as Error).message : null} />;
  }
  if (extraction.isError) {
    return (
      <Problem message="The result could not be loaded. Your documents were not lost.">
        <Button type="button" variant="outline" onClick={() => extraction.refetch()}>Try again</Button>
        <Button type="button" variant="ghost" onClick={close}>Close</Button>
      </Problem>
    );
  }
  if (!data || data.status === 'queued' || data.status === 'reading') {
    return (
      <div role="status" className="flex items-center gap-3 p-5 text-[13.5px] sm:p-6">
        <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" aria-hidden />
        <span>Reading {data?.documents.length === 1 ? '1 document' : `${data?.documents.length ?? 'your'} documents`}. This usually takes under half a minute.</span>
      </div>
    );
  }
  if (data.status === 'failed') {
    return (
      <Problem message={failureText(data.failure)}>
        <Button type="button" variant="outline" onClick={again}>Choose documents again</Button>
        <Button type="button" variant="ghost" onClick={close}>Close</Button>
      </Problem>
    );
  }
  return <ExtractionReview extraction={data} onApply={apply} onDiscard={close} busy={decide.isPending} />;
}

function Problem({ message, children }: { message: string; children: React.ReactNode }) {
  return (
    <div className="space-y-3 p-5 sm:p-6">
      <p role="alert" className="text-[13.5px]">{message}</p>
      <div className="flex gap-2">{children}</div>
    </div>
  );
}
