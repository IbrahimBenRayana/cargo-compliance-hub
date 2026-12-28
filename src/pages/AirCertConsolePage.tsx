/**
 * Air AMS CERT console (docs/specs/air-ams-native.md, "CERT console").
 * Platform admins compose any Air manifest import message, preview the exact
 * wire lines, send it to CBP CERT, and read CBP's answers. The server answers
 * 404 outside the AIR_AMS_NATIVE rollout and refuses production outright.
 * Each template is a CBP Appendix B example.
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { formatDistanceToNow } from 'date-fns';
import { toast } from 'sonner';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Loader2 } from '@/components/icons';
import { airCertApi, type AirCertBuilt, type AirCertRequest, type AirIssue } from '@/api/client';

const fra = { name: 'Totler Toys', street: '12 Virginia Court', city: 'Frankfurt', country: 'DE' };
const nyc = { name: 'Toys R We', street: '8812 Fun Street', city: 'New York', state: 'NY', country: 'US', postal: '12345', phone: '123-456-7890' };

const TEMPLATES: Record<string, { label: string; body: AirCertRequest }> = {
  friSimple: {
    label: 'FRI simple air waybill (B-3)',
    body: { smi: 'FRI', input: { level: 'simple', mawb: { prefix: '999', serial: '12345675' }, ccl: { airport: 'JFK', carrier: 'XYZ' }, arrival: { carrier: 'XYZ', flight: '123', date: '25OCT' }, originAirport: 'FRA', pieces: 1, weightCode: 'K', weight: 10, description: 'Toys', shipper: fra, consignee: nyc } },
  },
  friMaster: {
    label: 'FRI master with agent and split part',
    body: { smi: 'FRI', input: { level: 'master', mawb: { prefix: '999', serial: '12345675' }, ccl: { airport: 'JFK', carrier: 'XYZ' }, arrival: { carrier: 'XYZ', flight: '123', date: '14FEB', partRef: 'A', boarded: { pieces: 4, weightCode: 'K', weight: 40 } }, agent: 'A123', originAirport: 'NRT', pieces: 10, weightCode: 'K', weight: 100, description: 'Consolidation', shipper: { ...fra, city: 'Tokyo', country: 'JP' }, consignee: nyc } },
  },
  frcSimple: {
    label: 'FRC amend a simple waybill (B-7)',
    body: { smi: 'FRC', input: { level: 'simple', mawb: { prefix: '999', serial: '12345678' }, ccl: { airport: 'JFK', carrier: 'TWA' }, arrival: { carrier: 'TWA', flight: '101', date: '27MAY' }, originAirport: 'CKS', pieces: 1079, weightCode: 'K', weight: 12744, description: 'Widgets' }, amendment: { code: '06' } },
  },
  frxPart: {
    label: 'FRX cancel part B of a split master (B-12)',
    body: { smi: 'FRX', input: { level: 'master', mawb: { prefix: '999', serial: '12345678' }, ccl: { airport: 'JFK', carrier: 'TWA' }, arrival: { carrier: 'TWA', flight: '1', date: '06NOV', partRef: 'B' } }, amendment: { code: '07' } },
  },
  fxi: {
    label: 'FXI express house, informal entry (B-9)',
    body: { smi: 'FXI', input: { level: 'house', mawb: { prefix: '999', serial: '12345678' }, hawb: '23456789', ccl: { airport: 'ANC', carrier: 'FDX' }, arrival: { carrier: 'FDX', flight: '0078', date: '25OCT' }, ced: { entryType: '11', entryNumber: '90012345678' }, originAirport: 'TYO', pieces: 1, weightCode: 'K', weight: 10, description: 'Toys', shipper: { ...fra, street: '123 Main Street', city: 'Tokyo', country: 'JP' }, consignee: nyc, shipmentDescription: { originCountry: 'JP', value: 1000, currency: 'USD', hts: ['4001210020'] } } },
  },
  fxc: {
    label: 'FXC cancel the CED line (B-11)',
    body: { smi: 'FXC', input: { level: 'house', mawb: { prefix: '999', serial: '12345678' }, hawb: '23456789', ccl: { airport: 'ANC', carrier: 'FDX' }, arrival: { carrier: 'FDX', flight: '0078', date: '12DEC' }, ced: { cancel: true }, originAirport: 'TYO', pieces: 100, weightCode: 'K', weight: 1000, description: 'Condenser' }, amendment: { code: '21' } },
  },
  fxx: {
    label: 'FXX delete an express house (B-11)',
    body: { smi: 'FXX', input: { level: 'house', mawb: { prefix: '999', serial: '12345678' }, hawb: '123456789', ccl: { airport: 'ORD', carrier: 'KLM' }, arrival: { carrier: 'KLM', flight: '123', date: '17JUN' } }, amendment: { code: '03' } },
  },
  fdm: {
    label: 'FDM flight departure (B-12; set carrier, flight and a past liftoff)',
    body: { smi: 'FDM', input: { carrier: 'KLM', flight: '325', scheduledArrival: '25DEC', liftoff: '2026-12-24T14:30:00Z' } },
  },
  fsn: {
    label: 'FSN from trade, in-bond arrived ASN3 (B-13)',
    body: { smi: 'FSN', input: { level: 'simple', mawb: { prefix: '999', serial: '23234376' }, ccl: { airport: 'MIA', carrier: 'KLM' }, arrival: { carrier: 'KLM', flight: '325', date: '01APR' }, code: '3' } },
  },
  fsq06: {
    label: 'FSQ/06 houses under a master',
    body: { smi: 'FSQ', input: { mawb: { prefix: '999', serial: '12345675' }, code: '06' } },
  },
};

/** Drop the Type-B SOH/STX/ETX framing characters for display. */
const stripControl = (raw: string) => [1, 2, 3].reduce((t, c) => t.split(String.fromCharCode(c)).join(''), raw).trim();

type ApiError = Error & { body?: { error?: string; code?: string; issues?: AirIssue[] } };

function parseBody(text: string): AirCertRequest | null {
  try {
    return JSON.parse(text) as AirCertRequest;
  } catch {
    toast.error('The message is not valid JSON.');
    return null;
  }
}

export default function AirCertConsolePage() {
  const qc = useQueryClient();
  const [template, setTemplate] = useState('friSimple');
  const [text, setText] = useState(() => JSON.stringify(TEMPLATES.friSimple.body, null, 2));
  const [built, setBuilt] = useState<AirCertBuilt | null>(null);
  const [issues, setIssues] = useState<AirIssue[]>([]);

  const list = useQuery({ queryKey: ['air-cert'], queryFn: airCertApi.list });
  const onError = (err: ApiError) => {
    setBuilt(null);
    setIssues(err.body?.issues ?? []);
    toast.error(err.body?.error ?? err.message);
  };
  const preview = useMutation({
    mutationFn: airCertApi.preview,
    onSuccess: (b) => { setBuilt(b); setIssues([]); },
    onError,
  });
  const send = useMutation({
    mutationFn: airCertApi.send,
    onSuccess: (b) => {
      setBuilt(b);
      setIssues([]);
      toast.success(`${b.smi} sent to CBP CERT (${b.transmissionStatus})`);
      qc.invalidateQueries({ queryKey: ['air-cert'] });
    },
    onError,
  });
  const run = (m: typeof preview | typeof send) => {
    const body = parseBody(text);
    if (body) m.mutate(body);
  };

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-6">
      <div>
        <h1 className="text-xl font-semibold">Air AMS certification console</h1>
        <p className="text-sm text-muted-foreground">
          Compose any Air manifest message and send it to CBP CERT under our test originator (set on our own
          organization in <Link className="underline" to="/admin/cbp">CBP setup</Link>). CERT only; production is refused.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Message</CardTitle>
          <CardDescription>Start from a CBP Appendix B example, then edit the JSON.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-1.5 sm:max-w-md">
            <Label>Template</Label>
            <Select
              value={template}
              onValueChange={(v) => {
                setTemplate(v);
                setText(JSON.stringify(TEMPLATES[v].body, null, 2));
                setBuilt(null);
                setIssues([]);
              }}
            >
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {Object.entries(TEMPLATES).map(([k, t]) => <SelectItem key={k} value={k}>{t.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <Textarea aria-label="Message JSON" value={text} onChange={(e) => setText(e.target.value)} rows={14} className="font-mono text-xs" spellCheck={false} />
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => run(preview)} disabled={preview.isPending}>
              {preview.isPending && <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />}Preview
            </Button>
            <Button onClick={() => run(send)} disabled={send.isPending}>
              {send.isPending && <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />}Send to CBP CERT
            </Button>
          </div>
          {issues.length > 0 && (
            <ul className="space-y-1 rounded-lg bg-urgent-tint px-4 py-3 text-[13px]">
              {issues.map((i) => <li key={`${i.field}${i.message}`}><span className="font-mono">{i.field}</span>: {i.message}{i.cbpError ? ` (CBP ${i.cbpError})` : ''}</li>)}
            </ul>
          )}
          {built && (
            <div className="space-y-2">
              <p className="text-xs text-muted-foreground">Key CBP's answers are matched on: <span className="font-mono">{built.awbKey}</span></p>
              <pre className="overflow-x-auto rounded-lg bg-muted px-4 py-3 font-mono text-xs">{built.lines.join('\n')}</pre>
              {built.warnings.length > 0 && (
                <ul className="space-y-1 rounded-lg bg-soon-tint px-4 py-3 text-[13px]">
                  {built.warnings.map((w) => <li key={`${w.field}${w.message}`}><span className="font-mono">{w.field}</span>: {w.message}</li>)}
                </ul>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Sent to CERT</CardTitle>
          <CardDescription>CAMIR-Air has no acknowledgement: silence means accepted; an FER 000 means rejected.</CardDescription>
        </CardHeader>
        <CardContent>
          {list.isLoading ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : list.error ? (
            <p className="text-sm text-muted-foreground">Air AMS is switched off on this server.</p>
          ) : (list.data?.data.length ?? 0) === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing sent yet.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Message</TableHead>
                  <TableHead>Key</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Sent</TableHead>
                  <TableHead>CBP answers</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {list.data!.data.map((t) => (
                  <TableRow key={t.id} className="align-top">
                    <TableCell className="font-mono">{t.application}</TableCell>
                    <TableCell className="font-mono text-xs">{t.awbKey}</TableCell>
                    <TableCell>{t.status}{t.lastError ? <span className="block text-xs text-muted-foreground">{t.lastError}</span> : null}</TableCell>
                    <TableCell className="text-xs">{formatDistanceToNow(new Date(t.createdAt), { addSuffix: true })}</TableCell>
                    <TableCell>
                      {t.inbound.length === 0 ? <span className="text-xs text-muted-foreground">None yet</span> : t.inbound.map((m) => (
                        <pre key={m.id} className="mb-1 whitespace-pre-wrap font-mono text-[11px]">{stripControl(m.rawText)}</pre>
                      ))}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
