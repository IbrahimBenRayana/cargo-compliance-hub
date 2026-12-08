/**
 * Fill an ISF from the shipment's documents: choose them, wait while they are
 * read, review what was read, apply. This component owns the flow; the wizard
 * owns the form and decides what to do with the accepted values.
 *
 * Documents read in this panel and not applied are deleted when it is left
 * with Discard. A review opened again is never deleted from here.
 */
import { useState } from 'react';
import { formatDistanceToNow } from 'date-fns';
import { FileText, Loader2 } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { useDecideExtraction, useDiscardExtraction, useExtraction, useOpenExtractions, useStartExtraction } from '@/hooks/useExtraction';
import type { AcceptedValue } from '@/lib/extractionApply';
import type { ExtractionDecision, ExtractionFilingType, ExtractionSummary } from '@/types/extraction';
import { DocumentPicker } from './DocumentPicker';
import { ExtractionReview } from './ExtractionReview';
import { failureText } from './fields';
import type { OnForm } from './reviewState';

export interface AppliedDocuments {
  extractionId: string;
  decisions: ExtractionDecision[];
  documents: number;
  /** Whether the server recorded the decisions (and, for a saved filing, attached the files). */
  recorded: boolean;
}

export function DocumentExtraction({ filingType, filingId, openId, hideId, onForm, onApply, onClose }: {
  filingType: ExtractionFilingType;
  /** The saved draft the form belongs to, when there is one. */
  filingId?: string;
  /** A review to open again instead of choosing documents. */
  openId?: string;
  /** A review the wizard already offers to reopen: not listed again here. */
  hideId?: string;
  onForm?: OnForm;
  onApply: (values: AcceptedValue[], applied: AppliedDocuments) => void;
  onClose: () => void;
}) {
  const [id, setId] = useState(openId);
  // Only what was read in this panel may be deleted by leaving it.
  const [startedHere, setStartedHere] = useState(false);
  const start = useStartExtraction();
  const extraction = useExtraction(id);
  const earlier = useOpenExtractions(filingId, !id);
  const decide = useDecideExtraction();
  const discard = useDiscardExtraction();
  const data = extraction.data;
  const unfinished = (earlier.data?.extractions ?? []).filter((e) => !e.appliedAt && e.id !== hideId);

  const read = (files: File[]) => start.mutate({ files, filingType, filingId }, { onSuccess: (r) => { setStartedHere(true); setId(r.id); } });
  const again = () => { setId(undefined); setStartedHere(false); start.reset(); };
  const leave = () => {
    // Discarding deletes the uploaded files too. If that fails they expire on their own.
    if (id && startedHere) discard.mutate(id);
    onClose();
  };
  const apply = async (values: AcceptedValue[], decided: ExtractionDecision[]) => {
    if (!id) return;
    // Recording the decisions must not stand between the user and their form.
    const recorded = await decide.mutateAsync({ id, decisions: decided, filingId }).then(() => true, () => false);
    onApply(values, { extractionId: id, decisions: decided, documents: data?.documents.length ?? 0, recorded });
  };

  if (!id) {
    return (
      <>
        {unfinished.length > 0 && (
          <section aria-labelledby="read-earlier" className="border-b border-border/70 px-5 py-4 sm:px-6">
            <h3 id="read-earlier" className="text-[13.5px] font-semibold">Read earlier and not applied</h3>
            <ul className="mt-2 divide-y divide-border/70">
              {unfinished.map((e) => (
                <Earlier key={e.id} run={e} onOpen={() => setId(e.id)} onDiscard={() => discard.mutate(e.id)} busy={discard.isPending} />
              ))}
            </ul>
          </section>
        )}
        <DocumentPicker onRead={read} onCancel={onClose} busy={start.isPending} error={start.isError ? (start.error as Error).message : null} />
      </>
    );
  }
  if (extraction.isError) {
    return (
      <Problem message="The result could not be loaded. Your documents were not lost.">
        <Button type="button" variant="outline" onClick={() => extraction.refetch()}>Try again</Button>
        <Button type="button" variant="ghost" onClick={onClose}>Close</Button>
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
        <Button type="button" variant="ghost" onClick={leave}>Close</Button>
      </Problem>
    );
  }
  return (
    <ExtractionReview
      extraction={data} onApply={apply} onLeave={leave} leaveLabel={startedHere ? 'Discard' : 'Close'}
      onForm={onForm} draft={!!filingId} busy={decide.isPending}
    />
  );
}

function Earlier({ run, onOpen, onDiscard, busy }: { run: ExtractionSummary; onOpen: () => void; onDiscard: () => void; busy: boolean }) {
  const names = run.documents.map((d) => d.fileName).join(', ');
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2">
      <FileText className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
      <p className="min-w-0 flex-1 text-[13px]">
        <span className="font-medium">{run.documents.length === 1 ? '1 document' : `${run.documents.length} documents`}</span>
        <span className="text-muted-foreground">, {run.status === 'ready' ? 'read' : 'started'} {formatDistanceToNow(new Date(run.createdAt), { addSuffix: true })}</span>
        <span className="block truncate text-[12.5px] text-muted-foreground">{names}</span>
      </p>
      <div className="flex gap-2">
        <Button type="button" variant="outline" size="sm" onClick={onOpen} aria-label={`Open the review of ${names}`}>Open review</Button>
        <Button type="button" variant="ghost" size="sm" onClick={onDiscard} disabled={busy} aria-label={`Discard ${names}`}>Discard</Button>
      </div>
    </li>
  );
}

function Problem({ message, children }: { message: string; children: React.ReactNode }) {
  return (
    <div className="space-y-3 p-5 sm:p-6">
      <p role="alert" className="text-[13.5px]">{message}</p>
      <div className="flex gap-2">{children}</div>
    </div>
  );
}
