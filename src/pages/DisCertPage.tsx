/**
 * Certification tests for documents to CBP (docs/specs/dis.md, "Certification").
 * Staff pick a test, see the exact message, and send it to CBP's test system
 * once that is allowed. A message has to be looked at before it can be sent.
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { format, formatDistanceToNow } from 'date-fns';
import { toast } from 'sonner';
import { Loader2 } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { disCertApi, type DisCertNeed, type DisCertPreview, type DisCertRequest, type DisCertSent, type DisCertTest } from '@/api/client';
import { sentWords } from '@/lib/disWords';

type ApiError = Error & { status?: number; body?: { error?: string; issues?: Array<{ field: string; message: string }> } };
type Field = Exclude<keyof DisCertRequest, 'test' | 'earlierId'>;

const FIELDS: Record<Exclude<DisCertNeed, 'earlier'>, Array<{ field: Field; label: string; placeholder: string }>> = {
  entry: [{ field: 'entryNumber', label: 'Entry number', placeholder: 'S7P-1234567-8' }],
  bill: [{ field: 'scac', label: 'Bill issuer (SCAC)', placeholder: 'MAEU' }, { field: 'billNumber', label: 'Bill number', placeholder: '123456789' }],
  request: [{ field: 'requestId', label: "CBP's request number", placeholder: 'From the notice CBP sent' }],
  reference: [{ field: 'reference', label: 'Reference', placeholder: 'The one the correction will carry' }],
};

/** One element per line, so that it can be read. The message itself has no line breaks. */
const readable = (xml: string) => xml.replace(/></g, '>\n<');
const size = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

export default function DisCertPage() {
  const list = useQuery({ queryKey: ['dis-cert'], queryFn: disCertApi.list, retry: false });

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-4 sm:p-6">
      <header>
        <h1 className="text-xl font-semibold">Document tests</h1>
        <p className="text-sm text-muted-foreground">
          The tests for sending documents to CBP (DIS). They use made-up files and only ever go to CBP's test system.
        </p>
      </header>
      {list.isPending ? (
        <p role="status" className="text-sm text-muted-foreground">Loading…</p>
      ) : list.error ? (
        <p role="alert" className="text-sm">
          {(list.error as ApiError).status === 404 ? 'Documents to CBP are switched off on this server.' : 'Could not load the tests. Reload the page to try again.'}
        </p>
      ) : (
        <>
          <TestForm tests={list.data.tests} cannotSend={list.data.cannotSend} sent={list.data.sent} />
          <SentTests tests={list.data.tests} sent={list.data.sent} />
        </>
      )}
    </div>
  );
}

function TestForm({ tests, cannotSend, sent }: { tests: DisCertTest[]; cannotSend: string | null; sent: DisCertSent[] }) {
  const qc = useQueryClient();
  const [test, setTest] = useState(tests[0]);
  const [values, setValues] = useState<Partial<Record<Field, string>>>({});
  const [earlierId, setEarlierId] = useState('');
  const [preview, setPreview] = useState<DisCertPreview | null>(null);

  const fields = test.needs.flatMap((need) => (need === 'earlier' ? [] : FIELDS[need]));
  const request: DisCertRequest = {
    test: test.id,
    ...Object.fromEntries(fields.map(({ field }) => [field, values[field]?.trim()]).filter(([, v]) => v)),
    ...(test.needs.includes('earlier') && earlierId && { earlierId }),
  };
  const look = useMutation({ mutationFn: disCertApi.preview, onSuccess: setPreview });
  const send = useMutation({
    mutationFn: disCertApi.send,
    onSuccess: (out) => (out.status === 'SENT' ? toast.success("Sent to CBP's test system") : toast.warning(out.error)),
    onSettled: () => {
      setPreview(null); // the next one needs a look of its own
      qc.invalidateQueries({ queryKey: ['dis-cert'] });
    },
  });
  const changed = () => { setPreview(null); look.reset(); send.reset(); };
  const error = (look.error ?? send.error) as ApiError | null;
  const busy = look.isPending || send.isPending;
  const earlier = sent.filter((s) => !['FAILED', 'NOT_RECEIVED'].includes(s.sendStatus));

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Build a test</CardTitle>
        <CardDescription>Expected: {test.expected}.</CardDescription>
      </CardHeader>
      <CardContent>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); send.reset(); look.mutate(request); }}>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="dis-test">Test</Label>
              <Select value={test.id} disabled={busy} onValueChange={(id) => { setTest(tests.find((t) => t.id === id)!); changed(); }}>
                <SelectTrigger id="dis-test" className="text-left"><SelectValue /></SelectTrigger>
                <SelectContent>{tests.map((t) => <SelectItem key={t.id} value={t.id}>{t.title}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            {fields.map(({ field, label, placeholder }) => (
              <div key={field} className="space-y-1.5">
                <Label htmlFor={`dis-${field}`}>{label}</Label>
                <Input id={`dis-${field}`} required disabled={busy} placeholder={placeholder} value={values[field] ?? ''} autoComplete="off"
                  onChange={(e) => { setValues({ ...values, [field]: e.target.value }); changed(); }} />
              </div>
            ))}
            {test.needs.includes('earlier') && (
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="dis-earlier">Document sent before</Label>
                <Select value={earlierId} disabled={busy || earlier.length === 0} onValueChange={(id) => { setEarlierId(id); changed(); }}>
                  <SelectTrigger id="dis-earlier" className="text-left"><SelectValue placeholder={earlier.length === 0 ? 'Send another test first' : 'Choose one'} /></SelectTrigger>
                  <SelectContent>{earlier.map((s) => <SelectItem key={s.id} value={s.id}>{s.fileName} · {s.about}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            )}
          </div>
          <Button type="submit" variant={preview ? 'outline' : 'default'} disabled={busy || (test.needs.includes('earlier') && !earlierId)}>
            {look.isPending && <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />}Show the message
          </Button>
        </form>

        {error && (
          <div role="alert" className="mt-4 rounded-lg bg-urgent-tint px-4 py-3 text-[13px]">
            <p>{error.body?.error ?? 'Something went wrong on our side. Look at the list below before you try again.'}</p>
            {error.body?.issues?.map((i) => <p key={i.field + i.message}><span className="font-mono">{i.field}</span>: {i.message}</p>)}
          </div>
        )}

        {preview && (
          <section aria-label="Message" className="mt-4 space-y-3">
            <p className="text-sm">
              {preview.file
                ? <>{preview.fileName}, {size(preview.file.bytes)}. The message is {size(preview.messageBytes)}.</>
                : <>No file: this takes back {preview.fileName}.</>}
              {' '}<span className="text-muted-foreground">Its numbers and time are new when it is sent, and the file's checksum stands here in place of its content.</span>
            </p>
            <pre tabIndex={0} aria-label="XML" className="max-h-96 overflow-auto rounded-lg bg-muted px-4 py-3 font-mono text-xs">{readable(preview.xml)}</pre>
            <div className="flex flex-wrap items-center gap-3">
              <Button disabled={busy || !!cannotSend} aria-describedby={cannotSend ? 'dis-cannot-send' : undefined} onClick={() => { look.reset(); send.mutate(request); }}>
                {send.isPending && <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />}Send to CBP's test system
              </Button>
              {cannotSend && <p id="dis-cannot-send" className="text-sm text-muted-foreground">{cannotSend}</p>}
            </div>
          </section>
        )}
      </CardContent>
    </Card>
  );
}

function SentTests({ tests, sent }: { tests: DisCertTest[]; sent: DisCertSent[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Sent</CardTitle>
        <CardDescription>Received means that CBP has the file. It is not an approval, and not every document gets a review.</CardDescription>
      </CardHeader>
      <CardContent>
        {sent.length === 0 ? <p className="text-sm text-muted-foreground">Nothing sent yet.</p> : (
          <ul className="divide-y">
            {sent.map((s) => (
              <li key={s.id} className="space-y-1 py-3 text-sm first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4">
                  <p className="font-medium">{tests.find((t) => t.id === s.test)?.title ?? s.test}</p>
                  <time dateTime={s.createdAt} title={format(new Date(s.createdAt), 'PPpp')} className="text-xs text-muted-foreground">{formatDistanceToNow(new Date(s.createdAt), { addSuffix: true })}</time>
                </div>
                <p>{sentWords({ ...s, answered: s.answers.length > 0 })}</p>
                <p className="break-all text-xs text-muted-foreground">{s.about} · {s.fileName}</p>
                <details className="text-xs">
                  <summary className="cursor-pointer text-muted-foreground">Messages ({(s.xml ? 1 : 0) + s.answers.length})</summary>
                  {s.lastError && <p className="mt-2">{s.lastError}</p>}
                  {[...(s.xml ? [{ id: 'sent', title: 'Sent', text: s.xml }] : []), ...s.answers.map((a) => ({ id: a.id, title: `CBP, ${format(new Date(a.receivedAt), 'PPpp')}`, text: a.rawText }))].map((m) => (
                    <div key={m.id} className="mt-2">
                      <p className="mb-1 font-medium">{m.title}</p>
                      <pre tabIndex={0} aria-label={m.title} className="max-h-72 overflow-auto rounded-lg bg-muted px-4 py-3 font-mono">{readable(m.text)}</pre>
                    </div>
                  ))}
                </details>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
