/** Adding documents to a filing, taking one away, and marking one as replaced. */
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { documentsApi } from '@/api/client';
import { LongField, PickField } from '@/components/clients/fields';
import { Shell } from '@/components/clients/RecordDialog';
import { useRefusal } from '@/components/clients/recordForm';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { useDocumentChange } from '@/hooks/useDocuments';
import type { FilingDocument } from '@/types/documents';
import type { HistoryKind } from '@/types/history';
import { DOCUMENT_TYPES, refusalOf } from './documentWords';

interface Of { kind: HistoryKind; id: string; onClose: () => void }
const TYPES = Object.entries(DOCUMENT_TYPES).map(([value, label]) => ({ value, label }));

export function AddDocuments({ kind, id, onClose }: Of) {
  const input = useId();
  const [files, setFiles] = useState<Array<{ file: File; type: string }>>([]);
  const [asked, setAsked] = useState(false);
  const { refusal, setRefusal, attempt } = useRefusal();
  const add = useDocumentChange(() => documentsApi.add(kind, id, files));
  const onSubmit = async () => {
    setAsked(true);
    const wrong = files.length === 0 ? 'Choose a file.' : refusalOf(files.map((f) => f.file)) || (files.some((f) => !f.type) ? 'Say what each file is.' : '');
    if (wrong) return setRefusal(wrong);
    if (!await attempt(() => add.mutateAsync(undefined))) return;
    toast.success(files.length === 1 ? 'Document added' : `${files.length} documents added`);
    onClose();
  };
  return (
    <Shell title="Add documents" about="Invoices, packing lists, bills of lading and other papers of this filing." refusal={refusal} onRefuse={setRefusal} busy={add.isPending} submit="Add" onSubmit={onSubmit} onClose={onClose}>
      <div className="min-w-0 sm:col-span-2">
        <label htmlFor={input} className="mb-1 block text-[13px] font-medium">Files</label>
        <input
          id={input} type="file" multiple accept=".pdf,.jpg,.jpeg,.png,.webp,.doc,.docx,.xls,.xlsx,.csv,.txt" aria-describedby={`${input}-note`}
          onChange={(e) => { setFiles(Array.from(e.target.files ?? []).map((file) => ({ file, type: '' }))); setAsked(false); setRefusal(''); }}
          className="block w-full min-w-0 text-[13px] file:mr-3 file:h-8 file:rounded-md file:border file:border-solid file:border-input file:bg-background file:px-3 file:text-[13px]"
        />
        <p id={`${input}-note`} className="mt-1 text-[12.5px] text-muted-foreground">PDF, picture, Word, Excel, CSV or text. Up to 5 at once, 10 MB each.</p>
      </div>
      {files.map(({ file, type }, i) => (
        <PickField
          key={`${i}-${file.name}`} className="sm:col-span-2 [&_label]:break-all" label={file.name} empty="What is it?" options={TYPES} value={type} error={asked && !type ? 'Choose what it is.' : undefined}
          onChange={(v) => setFiles(files.map((f, n) => (n === i ? { ...f, type: v } : f)))}
        />
      ))}
    </Shell>
  );
}

export function ReplaceDocument({ kind, id, document: d, onClose }: Of & { document: FilingDocument }) {
  const [reason, setReason] = useState('');
  const { errors, refusal, setRefusal, attempt } = useRefusal();
  const mark = useDocumentChange(() => documentsApi.replaced(kind, id, d.id, reason));
  const onSubmit = async () => {
    if (reason.trim().length < 3) return setRefusal('Say why it is replaced.');
    if (!await attempt(() => mark.mutateAsync(undefined))) return;
    toast.success('Marked as replaced');
    onClose();
  };
  return (
    <Shell title={`Mark ${d.fileName} as replaced`} about="It stays with this filing, with your reason, because the filing was sent to CBP. Add the right document as well." refusal={refusal} onRefuse={setRefusal} busy={mark.isPending} submit="Mark as replaced" onSubmit={onSubmit} onClose={onClose}>
      <LongField className="sm:col-span-2" label="Why" required value={reason} onChange={setReason} error={errors.reason} hint="For example: the seller sent a corrected invoice." />
    </Shell>
  );
}

export function RemoveDocument({ kind, id, document: d, onClose }: Of & { document: FilingDocument }) {
  const remove = useDocumentChange(() => documentsApi.remove(kind, id, d.id));
  const onRemove = async () => {
    try {
      await remove.mutateAsync(undefined);
    } catch (err: any) {
      // Gone already: removed before, and the answer got lost.
      if (err?.status !== 404) toast.error(err?.body?.error || 'Not removed. Check your connection and try again.');
      if (err?.status !== 404 && err?.status !== 409) return;
    }
    onClose();
  };
  return (
    <AlertDialog open onOpenChange={(open) => { if (!open && !remove.isPending) onClose(); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="break-words [overflow-wrap:anywhere]">Remove {d.fileName}?</AlertDialogTitle>
          <AlertDialogDescription>It is taken off this filing. That it was here stays in the history.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={remove.isPending}>Cancel</AlertDialogCancel>
          <AlertDialogAction disabled={remove.isPending} onClick={(e) => { e.preventDefault(); void onRemove(); }}>{remove.isPending ? 'Removing…' : 'Remove'}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
