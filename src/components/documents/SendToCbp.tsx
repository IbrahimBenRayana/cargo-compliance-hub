/** Sending one document of an entry to CBP: what it is, for whom, and what CBP will see (docs/specs/dis.md). */
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { BeforeSend } from '@/components/approvals/BeforeSend';
import { ChooseField, PickField, TextField } from '@/components/clients/fields';
import { Shell } from '@/components/clients/RecordDialog';
import { Checkbox } from '@/components/ui/checkbox';
import { useSendApproval, type SendApproval } from '@/hooks/useApprovals';
import { useDocumentPreview, useSendToCbp } from '@/hooks/useDocumentsToCbp';
import type { FilingDocument } from '@/types/documents';
import type { CbpRequest, DocumentToCbp, EntryDocumentsToCbp } from '@/types/documentsToCbp';
import { addedOn, requestWords, sizeOf } from './documentWords';

/** Our kinds that are one of CBP's; for the others somebody has to say. */
const LABEL_OF: Record<string, string> = { commercial_invoice: 'COMMERCIAL_INVOICE', packing_list: 'PACKING_LIST', bol: 'BILL_OF_LADING', certificate_of_origin: 'CERTIFICATION_OF_ORIGIN' };
const ASKED = [{ value: 'number', label: 'Yes, with another request number' }, { value: 'unknown', label: 'Yes, without a number' }];
/** A choice that is one of CBP's notices, by its key. */
const NOTICE = 'notice:';

interface Props { entryId: string; document: FilingDocument; about: EntryDocumentsToCbp; /** Opened from this notice of CBP. */ answers?: CbpRequest; onClose: () => void }

/** Which document answers what CBP asked for. */
export function PickDocument({ request, documents, onPick, onClose }: { request: CbpRequest; documents: FilingDocument[]; onPick: (d: FilingDocument) => void; onClose: () => void }) {
  const [id, setId] = useState(documents.find((d) => request.label && LABEL_OF[d.documentType] === request.label)?.id ?? '');
  const [refusal, setRefusal] = useState('');
  const picked = documents.find((d) => d.id === id);
  return (
    <Shell title="Answer CBP with a document" about={`CBP asked for ${requestWords(request)}`} refusal={refusal} onRefuse={setRefusal} busy={false} submit="Continue" onSubmit={() => (picked ? onPick(picked) : setRefusal('Choose a document.'))} onClose={onClose}>
      <PickField className="sm:col-span-2" label="Document" empty="Choose" value={id} onChange={setId} options={documents.map((d) => ({ value: d.id, label: d.fileName }))} />
      <p className="text-[12.5px] text-muted-foreground sm:col-span-2">Nothing is sent yet. If the document is not in the list, close this and add it first.</p>
    </Shell>
  );
}

export function SendToCbp(props: Props) {
  const approval = useSendApproval('document', props.document.id, 'SEND', undefined, props.entryId);
  // What was asked for fills the form, so it has to be known first.
  if (approval.loading) return null;
  return <Form {...props} approval={approval} />;
}

function Form({ entryId, document: d, about, answers, onClose, approval }: Props & { approval: SendApproval }) {
  // Opened from a notice, it is about that one, whatever was asked for before.
  const proposed = approval.live?.proposed?.document;
  // CBP can have sent the notice again with a number since.
  const noticeOf = (key?: string) => about.requests.find((r) => key && (r.key === key || r.before.includes(key)));
  const notice = answers ?? noticeOf(proposed?.answers);
  const asked = answers && noticeOf(proposed?.answers)?.key !== answers.key ? undefined : proposed;
  // Left open when the document is another kind than CBP asked for.
  const kind = LABEL_OF[d.documentType];
  const guess = answers?.label && kind && kind !== answers.label ? '' : answers?.label ?? kind;
  const [label, setLabel] = useState(asked?.label ?? (about.labels.some((l) => l.label === guess) ? guess : ''));
  const [request, setRequest] = useState(notice ? NOTICE + notice.key : !asked || asked.request === 'UNSOLICITED' ? '' : asked.request === 'UNKNOWN' ? 'unknown' : 'number');
  const [number, setNumber] = useState(asked && !notice && !['UNSOLICITED', 'UNKNOWN'].includes(asked.request) ? asked.request : '');
  const [forCorrection, setForCorrection] = useState(!!asked?.forCorrection);
  const [agencies, setAgencies] = useState<string[]>(asked?.agencies ?? []);
  const earlier = about.sent.filter((s) => s.canReplace);
  const [replaces, setReplaces] = useState(earlier.some((s) => s.id === asked?.replaces) ? asked!.replaces! : '');
  // The next correction names the one it takes the place of, and then this one instead.
  const inherits = about.canCorrect && earlier.find((s) => s.id === replaces)?.correction === 'NEXT';
  const [submissionId, setSubmissionId] = useState(() => crypto.randomUUID());
  const [refusal, setRefusal] = useState('');
  const [tried, setTried] = useState(false);
  const send = useSendToCbp(entryId);
  const sending = useRef(false);

  const labels = about.labels.map((l) => ({ value: l.label, label: l.agency ? `${l.name} (${l.agency})` : l.name })).sort((a, b) => a.label.localeCompare(b.label));
  const missing = !label ? 'Choose what the document is.' : request === 'number' && !number.trim() ? "Enter CBP's request number." : '';
  const input: DocumentToCbp | null = missing ? null : {
    submissionId, documentId: d.id, label, agencies, ...(replaces && { replaces }), ...(forCorrection && { forCorrection }),
    request: request.startsWith(NOTICE) ? { kind: 'notice', key: request.slice(NOTICE.length) } : request === 'number' ? { kind: 'number', id: number.trim() } : { kind: request === 'unknown' ? 'unknown' : 'unsolicited' },
  };
  const preview = useDocumentPreview(entryId, input);
  const problem = preview.error as { body?: { error?: string; issues?: Array<{ message: string }> } } | null;
  const only = approval.asking;

  const onRequest = (value: string) => {
    setRequest(value);
    const wants = about.requests.find((r) => NOTICE + r.key === value)?.label;
    if (wants && !label) setLabel(wants);
  };
  const onReplaces = (id: string) => {
    setReplaces(id);
    const of = earlier.find((s) => s.id === id);
    if (of) setLabel(of.label); // it has to be the same kind of document
  };
  const onSubmit = async () => {
    setTried(true);
    if (!input || sending.current) return setRefusal(missing);
    setRefusal('');
    sending.current = true;
    try {
      const { status } = await send.mutateAsync({ ...input, ...approval.sendAs });
      if (status === 'UNKNOWN') toast.warning('We are checking whether CBP has it. Do not send it again.');
      else toast.success('Sent to CBP. Its answer appears with the document.');
      onClose();
    } catch (err: any) {
      const about = approval.answered(err);
      if (about === 'done') return onClose();
      if (about === 'again') return;
      // This message never left, so trying again is a new one. After a lost answer it stays the same one.
      if (err?.body?.code === 'DIS_NOT_SENT') setSubmissionId(crypto.randomUUID());
      // Without a code of ours it is from something in between, and nobody knows whether it was sent.
      setRefusal((err?.body?.code && err.body.error) || 'We did not hear whether it was sent. Check the document in the list before you try again.');
    } finally {
      sending.current = false;
    }
  };

  return (
    <Shell
      title={only ? 'Ask for approval to send a document' : 'Send a document to CBP'} about={d.fileName} refusal={refusal} onRefuse={setRefusal} busy={send.isPending} working={only ? 'Asking…' : 'Sending…'}
      blocked={!!about.closed || (!!input && !preview.data) || !approval.ready || (approval.state === 'waiting' && !approval.asEmergency)}
      submit={approval.label('Send to CBP')} onSubmit={onSubmit} onClose={onClose}
    >
      {earlier.length > 0 && (
        <PickField
          className="sm:col-span-2" label="In place of" empty="Nothing, it is a new document" value={replaces} onChange={onReplaces}
          options={earlier.map((s) => ({ value: s.id, label: `${s.labelName}, sent ${addedOn(s.createdAt)} (${s.fileName})` }))}
        />
      )}
      {replaces ? <p className="text-[13px] sm:col-span-2">CBP gets it as the same kind of document: {earlier.find((s) => s.id === replaces)?.labelName ?? 'as before'}.</p> : (
        <PickField className="sm:col-span-2" label="What it is" empty="Choose" options={labels} value={label} onChange={setLabel} error={tried && !label ? 'Choose what the document is.' : undefined} />
      )}
      <PickField className={about.requests.length > 0 ? 'sm:col-span-2' : undefined} label="Did CBP ask for it?" empty="No" options={[...about.requests.map((r) => ({ value: NOTICE + r.key, label: `Yes, ${requestWords(r)}` })), ...ASKED]} value={request} onChange={onRequest} />
      {request === 'number' && <TextField label="Request number" mono value={number} onChange={setNumber} hint="As in CBP's notice." error={tried && !number.trim() ? "Enter CBP's request number." : undefined} />}
      {inherits ? <p className="text-[13px] sm:col-span-2">Your next correction of this entry tells CBP about this one instead.</p> : (about.canCorrect || forCorrection) && (
        <label className="flex items-start gap-2 text-[13px] leading-snug sm:col-span-2">
          <Checkbox className="mt-px rounded-[4px]" checked={forCorrection} onCheckedChange={(on) => setForCorrection(on === true)} />
          <span>It supports a correction I still have to send<span className="mt-0.5 block text-[12.5px] text-muted-foreground">Send this first. The next correction of this entry then tells CBP about it.</span></span>
        </label>
      )}
      <details className="sm:col-span-2" open={agencies.length > 0 || undefined}>
        <summary className="cursor-pointer text-[13px] font-medium">Other agencies that need it{agencies.length > 0 ? ` (${agencies.length})` : ''}</summary>
        <p className="mt-1 text-[12.5px] text-muted-foreground">Send documents for FDA through FDA's own site, ITACS.</p>
        <ChooseField className="mt-2" label="Agencies" options={about.agencies.map((a) => ({ value: a.code, label: a.name }))} value={agencies} onChange={setAgencies} />
      </details>
      <div className="rounded-lg bg-muted/60 px-3 py-2.5 text-[13px] sm:col-span-2" aria-live="polite">
        {problem ? (
          <>
            <p className="font-medium text-urgent">{problem.body?.error ?? 'We could not check this document. Close this and try again.'}</p>
            {problem.body?.issues?.map((i) => <p key={i.message} className="mt-0.5">{i.message}</p>)}
          </>
        ) : preview.data ? (
          <dl className="grid gap-x-3 gap-y-1 sm:grid-cols-[110px_minmax(0,1fr)]">
            <dt className="text-muted-foreground">CBP sees</dt><dd className="font-mono text-[12.5px] [overflow-wrap:anywhere]">{preview.data.fileName}</dd>
            <dt className="text-muted-foreground">Entry</dt><dd className="font-mono text-[12.5px]">{preview.data.entryNumber}</dd>
            <dt className="text-muted-foreground">Size</dt><dd>{sizeOf(preview.data.fileBytes)}</dd>
          </dl>
        ) : <p className="text-muted-foreground">{input ? 'Checking the file…' : missing}</p>}
      </div>
      {about.closed && <p className="rounded-lg bg-soon-tint px-3 py-2 text-[13px] sm:col-span-2">{about.closed}</p>}
      <div className="empty:hidden sm:col-span-2"><BeforeSend approval={approval} disabled={send.isPending} /></div>
    </Shell>
  );
}
