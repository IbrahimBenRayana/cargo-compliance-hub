/** All there is of a filing, a client or a period, in one file. For owners and admins: it holds importer numbers in full. */
import { useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { auditPacksApi } from '@/api/client';
import { Shell } from '@/components/clients/RecordDialog';
import { can } from '@/components/clients/recordForm';
import { sizeOf } from '@/components/documents/documentWords';
import { Download } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useCurrentUser } from '@/hooks/useAuth';
import { saveFile } from '@/lib/saveFile';
import type { HistoryKind } from '@/types/history';

type Of = { kind: HistoryKind; id: string } | { client?: string };
const count = (n: number, one: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : `${one}s`}`;
const HOLDS = 'the messages with CBP, the documents, the approvals and who did what';

export function AuditPack({ of }: { of: Of }) {
  const { data: user } = useCurrentUser();
  const [open, setOpen] = useState(false);
  if (!can(user?.role ?? 'viewer').isAdmin) return null;
  return (
    <>
      <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}><Download aria-hidden />Audit pack</Button>
      {open && <AuditPackDialog of={of} onClose={() => setOpen(false)} />}
    </>
  );
}

function AuditPackDialog({ of, onClose }: { of: Of; onClose: () => void }) {
  const id = useId();
  const one = 'kind' in of;
  const client = one ? undefined : of.client;
  const [{ first, last }, setDays] = useState({ first: '', last: '' });
  const [refusal, setRefusal] = useState('');
  const [busy, setBusy] = useState(false);
  const query = { client, first: first || undefined, last: last || undefined };
  const missing = one ? '' : first && last && first > last ? 'The first day is after the last day.' : !client && !(first && last) ? 'Choose the first and the last day.' : '';
  const size = useQuery({ queryKey: ['audit-pack', query], queryFn: () => auditPacksApi.size(query), enabled: !one && !missing, gcTime: 0, retry: false });

  const onSubmit = async () => {
    const wrong = missing || size.data?.problem;
    if (wrong) return setRefusal(wrong);
    setRefusal('');
    setBusy(true);
    try {
      const { blob, filename } = await auditPacksApi.download(one ? of : query);
      saveFile(blob, filename);
      onClose();
    } catch (err: any) {
      setRefusal(err?.body?.error || 'The pack did not download whole. Try again.');
    } finally {
      setBusy(false);
    }
  };
  const change = (days: Partial<{ first: string; last: string }>) => { setDays((d) => ({ ...d, ...days })); setRefusal(''); };
  return (
    <Shell
      title="Audit pack" submit={busy ? 'Making the pack…' : 'Download'} refusal={refusal} onRefuse={setRefusal} busy={busy} onSubmit={onSubmit} onClose={onClose}
      about={one ? `One zip file with all there is of this filing: ${HOLDS}. An entry brings its ISF. It opens without MyCargoLens.`
        : client ? `One zip file with this client's file and every filing sent for it, each with ${HOLDS}. It opens without MyCargoLens.`
          : `One zip file with every filing sent in a period, each with ${HOLDS}. It opens without MyCargoLens.`}
    >
      {!one && (
        <>
          <div className="space-y-1.5"><Label htmlFor={`${id}-first`}>First sent from</Label><Input id={`${id}-first`} type="date" value={first} max={last || undefined} onChange={(e) => change({ first: e.target.value })} /></div>
          <div className="space-y-1.5"><Label htmlFor={`${id}-last`}>To</Label><Input id={`${id}-last`} type="date" value={last} min={first || undefined} onChange={(e) => change({ last: e.target.value })} /></div>
          <p role="status" className="min-h-5 text-[13px] sm:col-span-2">
            {missing ? (client ? missing : '') : size.isError ? 'The size could not be read. You can still download it.' : !size.data ? 'Counting…'
              : size.data.problem ?? `${count(size.data.filings, 'filing')} and ${count(size.data.documents, 'document')}${size.data.bytes > 0 ? `, about ${sizeOf(size.data.bytes)}` : ''}.${client && !first && !last ? ' Leave the days empty for all of them.' : ''}`}
          </p>
        </>
      )}
      <p className="text-[12.5px] text-muted-foreground sm:col-span-2">It holds importer numbers in full, and those can be Social Security numbers. Keep it as safe as the records themselves. The download is noted in the history.</p>
    </Shell>
  );
}
