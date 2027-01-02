/**
 * In-Bond (7512) detail page — filing summary, wire preview and the
 * lifecycle event timeline (arrive / export / transfer / divert).
 *
 * When the server says nativeEnabled (INBOND_NATIVE rollout switch), the
 * page also sends to CBP: Send on READY, Cancel at CBP on AUTHORIZED,
 * Reopen on CANCELLED or REJECTED, a send button per recorded event, CBP's
 * messages on rejection and the status history. With the switch off the
 * page is unchanged.
 */
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  AlertCircle, AlertTriangle, ArrowLeft, ArrowLeftRight, Ban, CalendarClock, ChevronDown,
  ChevronRight, Clock, Hourglass, Loader2, MapPin, Pencil, Plus, RotateCcw, Send,
  ShieldCheck, Terminal, Trash2, XCircle,
  FileText,
} from '@/components/icons';
import { format, formatDistanceToNow } from 'date-fns';
import { toast } from 'sonner';
import { DeadlineNote } from '@/components/inbond/InbondDeadline';
import { BondPermission } from '@/components/inbond/BondPermission';
import { InbondClient } from '@/components/inbond/InbondClient';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Separator } from '@/components/ui/separator';
import {
  Collapsible, CollapsibleContent, CollapsibleTrigger,
} from '@/components/ui/collapsible';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';
import {
  useBuildInbond,
  useCancelInbondAtCbp,
  useDeleteInbond,
  useInbondFiling,
  useRecordInbondEvent,
  useReopenInbond,
  useTransmitInbond,
  useTransmitInbondEvent,
} from '@/hooks/useInbond';
import { saveFile } from '@/lib/saveFile';
import { inbondApi } from '@/api/client';
import type {
  InbondEntryType,
  InbondEvent,
  InbondEventAction,
  InbondFiling,
  InbondHistoryEntry,
  InbondIssue,
  InbondPendingAction,
  InbondStatus,
  InbondTransmitResult,
} from '@/api/client';
import {
  INBOND_ENTRY_TYPE_MAP,
  INBOND_EVENT_ACTION_MAP,
  INBOND_STATUS_MAP,
  eventActionsForEntryType,
} from '@/data/inbondEnums';
import { InbondStatusPill, InbondTypeBadge } from '@/pages/InbondListPage';
import { WirePreview } from '@/components/inbond/WirePreview';
import { InbondCbpMessages } from '@/components/inbond/InbondCbpMessages';
import { ApprovalPanel } from '@/components/approvals/ApprovalPanel';
import { FilingDocuments } from '@/components/documents/FilingDocuments';
import { WhoDidWhat } from '@/components/history/WhoDidWhat';
import { BeforeSend } from '@/components/approvals/BeforeSend';
import { ASKING } from '@/components/approvals/words';
import { lastWords, useApprovalHistory, useSendApproval, type SendApproval } from '@/hooks/useApprovals';
import { inbondSendErrorMessage, inbondSendIssues } from '@/components/inbond/inbondSendErrors';

/** Statuses in which the payload may change (server: INBOND_EDITABLE_STATUSES). */
const EDITABLE_STATUSES = new Set(['DRAFT', 'READY', 'REJECTED']);

/** Event status wording when the page sends to CBP. */
const EVENT_STATUS_LABEL: Record<string, { label: string; className: string }> = {
  RECORDED: { label: 'Saved, not sent', className: 'text-muted-foreground bg-muted' },
  SENT: { label: 'Waiting for CBP', className: 'text-amber-700 dark:text-amber-300 bg-amber-500/10' },
  ACCEPTED: { label: 'Accepted by CBP', className: 'text-emerald-700 dark:text-emerald-300 bg-emerald-500/10' },
  REJECTED: { label: 'Rejected by CBP', className: 'text-destructive bg-destructive/10' },
};

const PENDING_COPY: Record<InbondPendingAction, string> = {
  ADD: 'Waiting for CBP to answer the in-bond you sent.',
  DELETE: 'Waiting for CBP to accept the cancellation.',
  EVENT: 'Waiting for CBP to answer the event you sent.',
};

const CBP_STATE_LABEL: Record<string, string> = {
  NOT_ON_FILE: 'Not on file',
  ON_FILE: 'On file',
  DELETED: 'Deleted at CBP',
};

const fmtTime = (iso: string | null | undefined) =>
  iso ? format(new Date(iso), 'MMM d, yyyy HH:mm') : null;

function LabeledValue({
  label,
  value,
  mono,
}: {
  label: string;
  value: React.ReactNode;
  mono?: boolean;
}) {
  return (
    <div className="space-y-1">
      <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
        {label}
      </p>
      <p className={cn('text-sm', mono && 'font-mono')}>
        {value ?? <span className="text-muted-foreground">—</span>}
      </p>
    </div>
  );
}

function eventLabel(action: InbondEventAction): string {
  const meta = INBOND_EVENT_ACTION_MAP[action];
  if (!meta) return action;
  return meta.scope ? `${meta.label} — ${meta.scope}` : meta.label;
}

// ─── Event timeline entry ────────────────────────────────────

interface EventSendProps {
  /** Present only when the page sends to CBP. */
  onSend: (event: InbondEvent) => void;
  sending: boolean;
  /** Why the send button is disabled, if it is. */
  disabledReason: string | null;
  /** Asked for or approved: the approval on the page has the buttons. */
  settled: Set<string>;
}

function EventRow({
  event,
  isLast,
  send,
}: {
  event: InbondEvent;
  isLast: boolean;
  send?: EventSendProps;
}) {
  const [open, setOpen] = useState(false);
  const meta = INBOND_EVENT_ACTION_MAP[event.action];
  const payload = event.payload ?? {};
  const dotClass =
    meta?.group === 'arrive'
      ? 'bg-emerald-500'
      : meta?.group === 'export'
        ? 'bg-emerald-500'
        : meta?.group === 'transfer'
          ? 'bg-amber-500'
          : 'bg-indigo-500';

  const contextBits: string[] = [];
  if (typeof payload.port === 'string') contextBits.push(`port ${payload.port}`);
  if (typeof payload.firmsCode === 'string') contextBits.push(`FIRMS ${payload.firmsCode}`);
  if (typeof payload.billIssuerCode === 'string' && typeof payload.billNumber === 'string') {
    contextBits.push(`bill ${payload.billIssuerCode}${payload.billNumber}`);
  }
  if (typeof payload.containerNumber === 'string') contextBits.push(`container ${payload.containerNumber}`);
  if (typeof payload.inBondCarrierCode === 'string') contextBits.push(`to carrier ${payload.inBondCarrierCode}`);
  if (typeof payload.cityName === 'string') {
    contextBits.push(`${payload.cityName}${typeof payload.stateCode === 'string' ? `, ${payload.stateCode}` : ''}`);
  }

  return (
    <div className="flex gap-3">
      {/* Timeline gutter */}
      <div className="flex flex-col items-center">
        <span className={cn('h-2.5 w-2.5 rounded-full mt-1.5 shrink-0', dotClass)} />
        {!isLast && <span className="w-px flex-1 bg-border mt-1" />}
      </div>
      <div className="flex-1 min-w-0 pb-5">
        <div className="flex items-center gap-2 flex-wrap">
          <p className="text-sm font-semibold">{eventLabel(event.action)}</p>
          {send && EVENT_STATUS_LABEL[event.status] ? (
            <span
              className={cn(
                'text-[10px] font-medium uppercase tracking-wider px-1.5 py-0.5 rounded',
                EVENT_STATUS_LABEL[event.status].className,
              )}
            >
              {EVENT_STATUS_LABEL[event.status].label}
            </span>
          ) : (
            <span className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground bg-muted px-1.5 py-0.5 rounded">
              {event.status}
            </span>
          )}
          {send && (event.status === 'RECORDED' || event.status === 'REJECTED') && !send.settled.has(event.id) && (
            <Button
              size="sm"
              variant="outline"
              className="h-7 gap-1.5 ml-auto"
              onClick={() => send.onSend(event)}
              disabled={send.sending || !!send.disabledReason}
              title={send.disabledReason ?? undefined}
            >
              {send.sending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5" />
              )}
              {event.status === 'REJECTED' ? 'Send again' : 'Send to CBP'}
            </Button>
          )}
        </div>
        <p className="text-xs text-muted-foreground mt-0.5">
          Occurred {format(new Date(event.occurredAt), 'MMM d, yyyy HH:mm')}
          {contextBits.length > 0 && <> · {contextBits.join(' · ')}</>}
          {send && event.respondedAt && <> · CBP answered {fmtTime(event.respondedAt)}</>}
        </p>
        {send && event.status === 'REJECTED' && event.rejectionReason && (
          <div className="mt-2 rounded-md border border-destructive/30 bg-destructive/5 px-2.5 py-2">
            <InbondCbpMessages rejectionReason={event.rejectionReason} compact />
          </div>
        )}
        {send && send.disabledReason && (event.status === 'RECORDED' || event.status === 'REJECTED') && (
          <p className="text-[11px] text-muted-foreground mt-1">{send.disabledReason}</p>
        )}
        {event.wireText && (
          <Collapsible open={open} onOpenChange={setOpen}>
            <CollapsibleTrigger asChild>
              <button
                type="button"
                className="mt-1.5 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
              >
                {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                Wire preview
              </button>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <div className="mt-2">
                <WirePreview text={event.wireText} maxHeight={160} />
              </div>
            </CollapsibleContent>
          </Collapsible>
        )}
      </div>
    </div>
  );
}

// ─── Record-event dialog ─────────────────────────────────────

interface EventForm {
  action: InbondEventAction | '';
  date: string; // yyyy-mm-dd
  time: string; // HH:mm
  port: string;
  firmsCode: string;
  billIssuerCode: string;
  billNumber: string;
  containerNumber: string;
  inBondCarrierCode: string;
  bondedCarrierId: string;
  cityName: string;
  stateCode: string;
}

const EMPTY_EVENT_FORM: EventForm = {
  action: '',
  date: format(new Date(), 'yyyy-MM-dd'),
  time: format(new Date(), 'HH:mm'),
  port: '',
  firmsCode: '',
  billIssuerCode: '',
  billNumber: '',
  containerNumber: '',
  inBondCarrierCode: '',
  bondedCarrierId: '',
  cityName: '',
  stateCode: '',
};

function RecordEventDialog({
  filing,
  open,
  onOpenChange,
  native = false,
}: {
  filing: InbondFiling;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Recording only saves the event; sending it to CBP is a separate step. */
  native?: boolean;
}) {
  const [form, setForm] = useState<EventForm>(EMPTY_EVENT_FORM);
  const [issues, setIssues] = useState<InbondIssue[] | null>(null);
  const recordEvent = useRecordInbondEvent();

  const actions = eventActionsForEntryType(filing.entryType);
  const meta = form.action ? INBOND_EVENT_ACTION_MAP[form.action] : undefined;

  const isArrive = meta?.group === 'arrive';
  const isDivert = meta?.group === 'divert';
  const isTransfer = meta?.group === 'transfer';
  const needsBill = form.action === '2' || form.action === '3' || form.action === '6' || form.action === '7';
  const needsContainer = form.action === '3' || form.action === '7';

  const set = (patch: Partial<EventForm>) => {
    setForm((prev) => ({ ...prev, ...patch }));
    setIssues(null);
  };

  const reset = () => {
    setForm({ ...EMPTY_EVENT_FORM, date: format(new Date(), 'yyyy-MM-dd'), time: format(new Date(), 'HH:mm') });
    setIssues(null);
  };

  const handleOpenChange = (next: boolean) => {
    if (!next) reset();
    onOpenChange(next);
  };

  const handleSubmit = async () => {
    if (!form.action || !form.date) {
      toast.error('Choose an action and the date it occurred');
      return;
    }
    setIssues(null);
    const occurred = new Date(`${form.date}T${form.time || '00:00'}`);
    const payload: Record<string, unknown> = {};
    if (isArrive || isDivert) payload.port = form.port || undefined;
    if (isArrive) payload.firmsCode = form.firmsCode || undefined;
    if (needsBill) {
      payload.billIssuerCode = form.billIssuerCode || undefined;
      payload.billNumber = form.billNumber || undefined;
    }
    if (needsContainer) payload.containerNumber = form.containerNumber || undefined;
    if (isTransfer) {
      payload.inBondCarrierCode = form.inBondCarrierCode || undefined;
      payload.bondedCarrierId = form.bondedCarrierId || undefined;
      payload.cityName = form.cityName || undefined;
      payload.stateCode = form.stateCode || undefined;
    }
    if (isDivert) payload.bondedCarrierId = form.bondedCarrierId || undefined;

    try {
      await recordEvent.mutateAsync({
        id: filing.id,
        body: {
          action: form.action,
          occurredAt: occurred.toISOString(),
          payload,
        },
      });
      toast.success(native ? 'Event saved. Send it to CBP from the lifecycle list.' : 'Event recorded');
      handleOpenChange(false);
    } catch (err: any) {
      const engineIssues: InbondIssue[] | undefined = err?.body?.issues;
      if (err?.status === 422 && Array.isArray(engineIssues)) {
        setIssues(engineIssues);
      } else if (err?.status === 429) {
        toast.error('Please wait a moment before trying again');
      } else {
        toast.error(err?.body?.error || err?.message || 'Failed to record event');
      }
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-[520px] max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Record lifecycle event</DialogTitle>
          <DialogDescription>
            Report what physically happened to the cargo — CBP expects each in-bond to be
            closed out with the right event for its movement type.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="inbond-event-1" className="text-xs font-medium">
              Action<span className="text-destructive ml-0.5">*</span>
            </Label>
            <Select
              value={form.action}
              onValueChange={(v) => set({ action: v as InbondEventAction })}
            >
              <SelectTrigger id="inbond-event-1">
                <SelectValue placeholder="What happened?" />
              </SelectTrigger>
              <SelectContent>
                {actions.map((a) => (
                  <SelectItem key={a.value} value={a.value}>
                    {a.scope ? `${a.label} — entire ${a.scope === 'in-bond' ? 'in-bond' : a.scope}` : a.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-[11px] text-muted-foreground leading-snug">
              {filing.entryType === '61' && 'An IT (61) only needs an arrival at the destination port.'}
              {filing.entryType === '62' && 'A T&E (62) needs an arrival at the export port, then an export.'}
              {filing.entryType === '63' && 'An IE (63) only needs an export.'}
            </p>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="inbond-event-2" className="text-xs font-medium">
                Date occurred<span className="text-destructive ml-0.5">*</span>
              </Label>
              <Input id="inbond-event-2" type="date" value={form.date} onChange={(e) => set({ date: e.target.value })} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="inbond-event-3" className="text-xs font-medium">Time</Label>
              <Input id="inbond-event-3" type="time" value={form.time} onChange={(e) => set({ time: e.target.value })} />
            </div>
          </div>

          {(isArrive || isDivert) && (
            <div className="space-y-1.5">
              <Label htmlFor="inbond-event-4" className="text-xs font-medium">
                {isDivert ? 'New destination port' : 'Port of arrival'}
                <span className="text-destructive ml-0.5">*</span>
              </Label>
              <Input id="inbond-event-4"
                className="font-mono"
                placeholder="e.g. 2704"
                maxLength={4}
                value={form.port}
                onChange={(e) => set({ port: e.target.value.replace(/[^0-9]/g, '') })}
              />
              <p className="text-[11px] text-muted-foreground">
                {isDivert
                  ? 'The 4-digit Schedule D code of the port the cargo is now moving to.'
                  : 'The 4-digit Schedule D code of the port where the cargo arrived.'}
              </p>
            </div>
          )}

          {isArrive && (
            <div className="space-y-1.5">
              <Label htmlFor="inbond-event-5" className="text-xs font-medium">
                FIRMS code<span className="text-destructive ml-0.5">*</span>
              </Label>
              <Input id="inbond-event-5"
                className="font-mono uppercase"
                placeholder="e.g. E123"
                value={form.firmsCode}
                onChange={(e) => set({ firmsCode: e.target.value.toUpperCase() })}
              />
              <p className="text-[11px] text-muted-foreground">
                The CBP facility code of the arrival location (not needed for air).
              </p>
            </div>
          )}

          {needsBill && (
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="inbond-event-6" className="text-xs font-medium">
                  Bill issuer<span className="text-destructive ml-0.5">*</span>
                </Label>
                <Input id="inbond-event-6"
                  className="font-mono uppercase"
                  placeholder="SCAC"
                  value={form.billIssuerCode}
                  onChange={(e) => set({ billIssuerCode: e.target.value.toUpperCase() })}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="inbond-event-7" className="text-xs font-medium">
                  Bill number<span className="text-destructive ml-0.5">*</span>
                </Label>
                <Input id="inbond-event-7"
                  className="font-mono"
                  placeholder="Bill number"
                  value={form.billNumber}
                  onChange={(e) => set({ billNumber: e.target.value })}
                />
              </div>
            </div>
          )}

          {needsContainer && (
            <div className="space-y-1.5">
              <Label htmlFor="inbond-event-8" className="text-xs font-medium">
                Container number<span className="text-destructive ml-0.5">*</span>
              </Label>
              <Input id="inbond-event-8"
                className="font-mono uppercase"
                placeholder="e.g. MSKU1234567"
                value={form.containerNumber}
                onChange={(e) => set({ containerNumber: e.target.value.toUpperCase() })}
              />
            </div>
          )}

          {isTransfer && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="inbond-event-9" className="text-xs font-medium">
                    New carrier (SCAC)<span className="text-destructive ml-0.5">*</span>
                  </Label>
                  <Input id="inbond-event-9"
                    className="font-mono uppercase"
                    placeholder="e.g. MAEU"
                    maxLength={4}
                    value={form.inBondCarrierCode}
                    onChange={(e) => set({ inBondCarrierCode: e.target.value.toUpperCase() })}
                  />
                  <p className="text-[11px] text-muted-foreground">
                    The 4-letter code of the carrier assuming liability.
                  </p>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="inbond-event-10" className="text-xs font-medium">
                    Bonded carrier ID<span className="text-destructive ml-0.5">*</span>
                  </Label>
                  <Input id="inbond-event-10"
                    className="font-mono"
                    placeholder="IRS / CBP number"
                    value={form.bondedCarrierId}
                    onChange={(e) => set({ bondedCarrierId: e.target.value })}
                  />
                </div>
              </div>
              <div className="grid grid-cols-[1fr_100px] gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="inbond-event-11" className="text-xs font-medium">
                    City<span className="text-destructive ml-0.5">*</span>
                  </Label>
                  <Input id="inbond-event-11"
                    placeholder="Where the transfer occurs"
                    value={form.cityName}
                    onChange={(e) => set({ cityName: e.target.value })}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="inbond-event-12" className="text-xs font-medium">
                    State<span className="text-destructive ml-0.5">*</span>
                  </Label>
                  <Input id="inbond-event-12"
                    className="uppercase"
                    placeholder="e.g. CA"
                    maxLength={2}
                    value={form.stateCode}
                    onChange={(e) => set({ stateCode: e.target.value.toUpperCase() })}
                  />
                </div>
              </div>
            </>
          )}

          {isDivert && (
            <div className="space-y-1.5">
              <Label htmlFor="inbond-event-13" className="text-xs font-medium">
                Bonded carrier ID<span className="text-destructive ml-0.5">*</span>
              </Label>
              <Input id="inbond-event-13"
                className="font-mono"
                placeholder="IRS / CBP number"
                value={form.bondedCarrierId}
                onChange={(e) => set({ bondedCarrierId: e.target.value })}
              />
              <p className="text-[11px] text-muted-foreground">
                The bonded carrier liable for the movement to the new port.
              </p>
            </div>
          )}

          {issues && issues.length > 0 && (
            <Alert variant="destructive">
              <AlertCircle className="h-4 w-4" />
              <AlertTitle>The event is not valid for this in-bond</AlertTitle>
              <AlertDescription>
                <ul className="mt-2 space-y-1.5">
                  {issues.map((issue, i) => (
                    <li key={i} className="text-xs flex gap-2">
                      <code className="font-mono shrink-0 bg-destructive/10 px-1 py-0.5 rounded">
                        {issue.field}
                      </code>
                      <span>{issue.message}</span>
                    </li>
                  ))}
                </ul>
              </AlertDescription>
            </Alert>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => handleOpenChange(false)} disabled={recordEvent.isPending}>
            Cancel
          </Button>
          <Button onClick={handleSubmit} disabled={recordEvent.isPending || !form.action}>
            {recordEvent.isPending ? (
              <>
                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                Recording…
              </>
            ) : (
              'Record event'
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Status history ─────────────────────────────────────────

function HistoryList({ history }: { history: InbondHistoryEntry[] }) {
  if (history.length === 0) {
    return <p className="text-sm text-muted-foreground py-2">Nothing has happened at CBP yet.</p>;
  }
  return (
    <ul className="divide-y" aria-label="Status history">
      {history.map((h) => (
        <li key={h.id} className="py-2.5 flex flex-col sm:flex-row sm:items-start gap-1 sm:gap-3">
          <span className="shrink-0 sm:w-28">
            {INBOND_STATUS_MAP[h.status as InbondStatus] ? (
              <InbondStatusPill status={h.status as InbondStatus} />
            ) : (
              <span className="text-xs font-medium">{h.status}</span>
            )}
          </span>
          <span className="flex-1 min-w-0 text-sm break-words">
            {h.message ?? <span className="text-muted-foreground">No message</span>}
          </span>
          <time className="shrink-0 text-xs text-muted-foreground tabular-nums" dateTime={h.createdAt}>
            {fmtTime(h.createdAt)}
          </time>
        </li>
      ))}
    </ul>
  );
}

// ─── Page ───────────────────────────────────────────────────

function SendQuestion({ open, event, approval, pending, onOpenChange, onConfirm }: {
  open: boolean; event: InbondEvent | null; approval: SendApproval; pending: boolean; onOpenChange: (open: boolean) => void; onConfirm: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{approval.asking ? 'Ask for approval?' : event ? 'Send this event to CBP?' : 'Send this in-bond to CBP?'}</AlertDialogTitle>
          <AlertDialogDescription>
            {event && `${eventLabel(event.action)}, ${format(new Date(event.occurredAt), 'MMM d, yyyy HH:mm')}. `}
            {approval.asking ? ASKING : `${event ? 'The event' : 'The in-bond'} goes to CBP. The status changes when CBP answers.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <BeforeSend approval={approval} disabled={pending} />
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={(e) => { e.preventDefault(); onConfirm(); }} disabled={pending || approval.loading || !approval.ready || (approval.state === 'waiting' && !approval.asEmergency)}>
            {pending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Send className="mr-2 h-4 w-4" />}
            {approval.label('Send to CBP')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function DetailSkeleton() {
  return (
    <div className="space-y-6 max-w-[1200px] mx-auto">
      <Skeleton className="h-8 w-64" />
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
      <Skeleton className="h-60 w-full" />
    </div>
  );
}

export default function InbondDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();

  const { data, isLoading, isError, error } = useInbondFiling(id);
  const buildMut = useBuildInbond();
  const deleteMut = useDeleteInbond();
  const transmitMut = useTransmitInbond();
  const cancelMut = useCancelInbondAtCbp();
  const reopenMut = useReopenInbond();
  const eventSendMut = useTransmitInbondEvent();

  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [showCancelConfirm, setShowCancelConfirm] = useState(false);
  const [showEventDialog, setShowEventDialog] = useState(false);
  const [wireOpen, setWireOpen] = useState(false);
  const [downloading, setDownloading] = useState(false);
  // With approvals on, a send and an event are confirmed first; the question says who approves.
  const [question, setQuestion] = useState<'SEND' | 'EVENT' | null>(null);
  const [askedEvent, setAskedEvent] = useState<InbondEvent | null>(null);
  const sendApproval = useSendApproval('inbond_filing', id, 'SEND');
  const cancelApproval = useSendApproval('inbond_filing', id, 'CANCEL');
  const eventApproval = useSendApproval('inbond_event', askedEvent?.id, 'EVENT');
  const { data: approvals } = useApprovalHistory(id);
  const [buildIssues, setBuildIssues] = useState<InbondIssue[] | null>(null);

  if (isLoading) return <DetailSkeleton />;

  if (isError || !data?.filing) {
    return (
      <div className="max-w-[1200px] mx-auto space-y-4">
        <Button variant="ghost" size="sm" asChild className="gap-1.5">
          <Link to="/inbond">
            <ArrowLeft className="h-4 w-4" />
            Back to in-bond movements
          </Link>
        </Button>
        <Alert variant="destructive">
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>Could not load filing</AlertTitle>
          <AlertDescription>
            {(error as any)?.message ?? 'The requested in-bond filing could not be loaded.'}
          </AlertDescription>
        </Alert>
      </div>
    );
  }

  const filing = data.filing;
  const payload = filing.payload ?? {};
  const events = filing.events ?? [];
  const typeMeta = INBOND_ENTRY_TYPE_MAP[filing.entryType as InbondEntryType];
  const native = data.nativeEnabled === true;
  const pending = native ? (filing.pendingAction ?? null) : null;
  const busy =
    !!pending ||
    transmitMut.isPending ||
    cancelMut.isPending ||
    reopenMut.isPending ||
    eventSendMut.isPending;
  // Local edits are blocked while CBP is answering, whatever the status.
  const editable = EDITABLE_STATUSES.has(filing.status) && !pending;
  const isDraft = filing.status === 'DRAFT';
  const canBuild = isDraft || (native && filing.status === 'REJECTED' && !pending);
  const canSend = native && filing.status === 'READY';
  const canCancelAtCbp = native && filing.status === 'AUTHORIZED';
  const canReopen = native && (filing.status === 'CANCELLED' || filing.status === 'REJECTED');
  const history = filing.history ?? [];
  const eventSendBlocked: string | null = !native
    ? null
    : pending
      ? 'Wait for CBP to answer before sending anything else.'
      : filing.cbpState !== 'ON_FILE'
        ? 'Events can be sent once CBP has this in-bond on file.'
        : null;

  const sentToast = (result: InbondTransmitResult, sent: string) => {
    if (result.outcome === 'UNKNOWN') {
      toast.warning('We could not confirm CBP received it. We are watching for CBP\'s answer.');
    } else {
      toast.success(sent);
    }
  };

  const handleTransmit = async () => {
    setBuildIssues(null);
    try {
      const result = await transmitMut.mutateAsync({ id: filing.id, version: filing.version, sendAs: sendApproval.sendAs });
      sentToast(result, 'Sent to CBP. Waiting for CBP\'s answer.');
    } catch (err) {
      const about = sendApproval.answered(err);
      if (about === 'again') { setQuestion('SEND'); return; }
      if (about) { setQuestion(null); return; }
      const issues = inbondSendIssues(err);
      if (issues) setBuildIssues(issues);
      toast.error(inbondSendErrorMessage(err, 'Could not send the in-bond to CBP'));
    }
    setQuestion(null);
  };

  const handleCancelAtCbp = async () => {
    try {
      const result = await cancelMut.mutateAsync({ id: filing.id, sendAs: cancelApproval.sendAs });
      setShowCancelConfirm(false);
      sentToast(result, 'Cancellation sent to CBP. Waiting for CBP\'s answer.');
    } catch (err) {
      const about = cancelApproval.answered(err);
      if (about === 'done') setShowCancelConfirm(false);
      if (about) return;
      toast.error(inbondSendErrorMessage(err, 'Could not send the cancellation to CBP'));
    }
  };

  const handleDownload7512 = async () => {
    setDownloading(true);
    try {
      const { blob, filename } = await inbondApi.downloadPdf(filing.id);
      saveFile(blob, filename);
    } catch (err: any) {
      toast.error(err?.message || 'The 7512 could not be downloaded');
    } finally {
      setDownloading(false);
    }
  };

  const handleReopen = async () => {
    try {
      await reopenMut.mutateAsync(filing.id);
      toast.success('Reopened as a draft under the same in-bond number.');
    } catch (err) {
      toast.error(inbondSendErrorMessage(err, 'Could not reopen the in-bond'));
    }
  };

  const askToSend = (emergency = false) => {
    if (!sendApproval.needed) { void handleTransmit(); return; }
    sendApproval.start(emergency);
    setQuestion('SEND');
  };
  const askToSendEvent = (event: InbondEvent, emergency = false) => {
    setAskedEvent(event);
    if (!eventApproval.needed) { void handleSendEvent(event); return; }
    eventApproval.start(emergency);
    setQuestion('EVENT');
  };
  const settledEvents = new Set(lastWords(approvals ?? []).filter((r) => r.action === 'EVENT' && !r.problem && (r.status === 'REQUESTED' || r.status === 'APPROVED')).map((r) => r.entityId));

  const handleSendEvent = async (event: InbondEvent) => {
    try {
      const result = await eventSendMut.mutateAsync({ id: filing.id, eventId: event.id, ...(eventApproval.needed && { sendAs: eventApproval.sendAs }) });
      sentToast(result, 'Event sent to CBP. Waiting for CBP\'s answer.');
    } catch (err) {
      const about = eventApproval.answered(err);
      if (about === 'again') { setQuestion('EVENT'); return; }
      if (about) { setQuestion(null); return; }
      const issues = inbondSendIssues(err);
      toast.error(
        issues && issues.length > 0
          ? `${inbondSendErrorMessage(err, 'The event is not valid')}: ${issues.map((i) => i.message).join('; ')}`
          : inbondSendErrorMessage(err, 'Could not send the event to CBP'),
      );
    }
    setQuestion(null);
  };

  const handleBuild = async () => {
    setBuildIssues(null);
    try {
      await buildMut.mutateAsync(filing.id);
      toast.success(
        native
          ? 'In-bond validated. It is ready to send to CBP.'
          : 'Filing validated — queued as Ready for transmission',
      );
    } catch (err: any) {
      const engineIssues: InbondIssue[] | undefined = err?.body?.issues;
      if (err?.status === 422 && Array.isArray(engineIssues)) {
        setBuildIssues(engineIssues);
        toast.error('The filing has validation issues');
      } else if (err?.status === 429) {
        toast.error('Please wait a moment before trying again');
      } else {
        toast.error(err?.body?.error || err?.message || 'Validation failed');
      }
    }
  };

  const handleDelete = async () => {
    try {
      await deleteMut.mutateAsync(filing.id);
      toast.success('In-bond filing deleted');
      navigate('/inbond');
    } catch (err: any) {
      if (err?.status === 429) {
        toast.error('Please wait a moment before trying again');
      } else {
        toast.error(err?.body?.error || err?.message || 'Failed to delete filing');
      }
    }
  };

  return (
    <div className="space-y-6 max-w-[1200px] mx-auto">
      {/* Back link */}
      <div className="opacity-0 animate-fade-in-up" style={{ animationFillMode: 'forwards' }}>
        <Button variant="ghost" size="sm" asChild className="gap-1.5 -ml-2">
          <Link to="/inbond">
            <ArrowLeft className="h-4 w-4" />
            Back to in-bond movements
          </Link>
        </Button>
      </div>

      {/* Header + action bar */}
      <div
        className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4 opacity-0 animate-fade-in-up"
        style={{ animationFillMode: 'forwards', animationDelay: '20ms' }}
      >
        <div className="flex items-start gap-3">
          <div className="h-10 w-10 rounded-xl bg-teal-500/10 flex items-center justify-center shrink-0">
            <ArrowLeftRight className="h-5 w-5 text-teal-500" />
          </div>
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-2xl font-black tracking-tight">
                {filing.inbondNumber ? `In-Bond #${filing.inbondNumber}` : 'Draft In-Bond'}
              </h1>
              <InbondTypeBadge entryType={filing.entryType} />
              <InbondStatusPill status={filing.status} />
            </div>
            <p className="text-xs text-muted-foreground">
              Created {formatDistanceToNow(new Date(filing.createdAt), { addSuffix: true })}
              {filing.updatedAt !== filing.createdAt &&
                ` · updated ${formatDistanceToNow(new Date(filing.updatedAt), { addSuffix: true })}`}
            </p>
          </div>
        </div>

        {/* Actions */}
        <div className="flex items-center gap-2 flex-wrap">
          {pending && (
            <span
              role="status"
              className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-sm text-muted-foreground"
            >
              <Hourglass className="h-4 w-4" />
              Waiting for CBP
            </span>
          )}
          {filing.status !== 'CANCELLED' && (
            <Button variant="outline" className="gap-1.5" onClick={handleDownload7512} disabled={downloading}>
              {downloading ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />}
              Form 7512
            </Button>
          )}
          {canReopen && (
            <Button
              variant="outline"
              className="gap-1.5"
              onClick={handleReopen}
              disabled={busy}
            >
              {reopenMut.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <RotateCcw className="h-4 w-4" />
              )}
              Reopen
            </Button>
          )}
          {canCancelAtCbp && !cancelApproval.settled && (
            <Button
              variant="outline"
              className="gap-1.5 text-destructive hover:text-destructive"
              onClick={() => { cancelApproval.start(); setShowCancelConfirm(true); }}
              disabled={busy}
            >
              <Ban className="h-4 w-4" />
              Cancel at CBP
            </Button>
          )}
          {editable && (
            <>
              <Button
                variant="outline"
                className="gap-1.5"
                onClick={() => navigate(`/inbond/${filing.id}/edit`)}
              >
                <Pencil className="h-4 w-4" />
                Edit
              </Button>
              <Button
                variant="outline"
                className="gap-1.5 text-destructive hover:text-destructive"
                onClick={() => setShowDeleteConfirm(true)}
              >
                <Trash2 className="h-4 w-4" />
                Delete
              </Button>
            </>
          )}
          {canSend && !sendApproval.settled && (
            <Button className="gap-1.5" onClick={() => askToSend()} disabled={busy || sendApproval.loading}>
              {transmitMut.isPending ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Sending…
                </>
              ) : (
                <>
                  <Send className="h-4 w-4" />
                  {sendApproval.state === 'ask' ? 'Ask for approval' : 'Send to CBP'}
                </>
              )}
            </Button>
          )}
          {canBuild && (
            <Button
              className="gap-1.5"
              variant={isDraft ? 'default' : 'outline'}
              onClick={handleBuild}
              disabled={buildMut.isPending}
            >
              {buildMut.isPending ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Validating…
                </>
              ) : (
                <>
                  <ShieldCheck className="h-4 w-4" />
                  Validate &amp; build
                </>
              )}
            </Button>
          )}
        </div>
      </div>

      {/* Build issues */}
      {buildIssues && buildIssues.length > 0 && (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>
            {buildIssues.length} issue{buildIssues.length === 1 ? '' : 's'} to fix before this
            filing can transmit
          </AlertTitle>
          <AlertDescription>
            <ul className="mt-2 space-y-1.5">
              {buildIssues.map((issue, i) => (
                <li key={i} className="text-xs flex gap-2">
                  <code className="font-mono shrink-0 bg-destructive/10 px-1 py-0.5 rounded">
                    {issue.field}
                  </code>
                  <span>{issue.message}</span>
                </li>
              ))}
            </ul>
            {editable && (
              <Button
                variant="link"
                size="sm"
                className="px-0 mt-1 text-destructive"
                onClick={() => navigate(`/inbond/${filing.id}/edit`)}
              >
                Fix in the wizard
              </Button>
            )}
          </AlertDescription>
        </Alert>
      )}

      {/* Waiting for CBP */}
      {pending && (
        <div className="rounded-lg border bg-muted/40 text-xs text-muted-foreground px-3 py-2.5 flex items-start gap-2">
          <Loader2 className="h-3.5 w-3.5 mt-0.5 shrink-0 animate-spin" />
          <span>
            {PENDING_COPY[pending] ?? 'Waiting for CBP.'} This page checks again every few
            seconds. You can leave it; we will notify you when CBP answers.
          </span>
        </div>
      )}

      <ApprovalPanel
        recordId={filing.id}
        version={filing.version}
        canSend={(action, eventId) => native && !busy && (action === 'CANCEL' ? canCancelAtCbp
          : action === 'EVENT' ? !eventSendBlocked && events.some((e) => e.id === eventId && (e.status === 'RECORDED' || e.status === 'REJECTED'))
          : canSend)}
        onSend={(action, emergency, eventId) => {
          const event = events.find((e) => e.id === eventId);
          if (action === 'CANCEL') { cancelApproval.start(); setShowCancelConfirm(true); }
          else if (event) askToSendEvent(event, emergency);
          else askToSend(emergency);
        }}
      />

      <DeadlineNote deadline={data.deadline} />

      {/* CBP rejection, in CBP's words */}
      {native && filing.status === 'REJECTED' && (
        <Alert variant="destructive">
          <XCircle className="h-4 w-4" />
          <AlertTitle>
            CBP rejected this in-bond
            {filing.rejectedAt ? ` on ${fmtTime(filing.rejectedAt)}` : ''}
          </AlertTitle>
          <AlertDescription>
            {filing.rejectionReason ? (
              <InbondCbpMessages rejectionReason={filing.rejectionReason} className="mt-2" />
            ) : (
              <p className="mt-1 text-xs">CBP did not send a reason.</p>
            )}
            <p className="mt-3 text-xs text-foreground/80">
              Fix the in-bond, validate it and send it again. Or reopen it as a draft under
              the same in-bond number.
            </p>
          </AlertDescription>
        </Alert>
      )}

      {/* Lifecycle explainer strip */}
      {typeMeta && (
        <div className="rounded-lg border border-teal-500/30 bg-teal-500/5 text-xs text-teal-700 dark:text-teal-300 px-3 py-2.5 flex items-start gap-2">
          <MapPin className="h-3.5 w-3.5 mt-0.5 shrink-0" />
          <span>
            <span className="font-semibold">
              {typeMeta.code} ({typeMeta.value}) lifecycle:
            </span>{' '}
            {typeMeta.lifecycle}
          </span>
        </div>
      )}

      <InbondClient id={filing.id} clientId={filing.clientId} />

      <BondPermission filingId={filing.id} carrierId={payload.bondedCarrierId} permission={data.bondPermission} sent={!!pending || !['DRAFT', 'READY', 'REJECTED'].includes(filing.status)} over={filing.status === 'EXPORTED' || filing.status === 'CANCELLED'} />

      {/* Summary grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Movement</CardTitle>
          </CardHeader>
          <CardContent className="grid grid-cols-2 gap-4">
            <LabeledValue label="Type" value={typeMeta ? `${typeMeta.value} · ${typeMeta.label}` : filing.entryType} />
            <LabeledValue label="In-Bond Number" value={filing.inbondNumber} mono />
            <LabeledValue label="Carrier (SCAC)" value={filing.carrierCode} mono />
            <LabeledValue label="Bonded Carrier ID" value={payload.bondedCarrierId} mono />
            <LabeledValue label="US Destination Port" value={filing.portOfDestination} mono />
            {filing.entryType !== '61' && (
              <LabeledValue label="Foreign Destination" value={payload.portOfForeignDestination} mono />
            )}
            <LabeledValue
              label="Value"
              value={payload.valueDollars != null ? `$${payload.valueDollars.toLocaleString()}` : null}
            />
            <LabeledValue label="FTZ Withdrawal" value={payload.ftzWithdrawal ? 'Yes' : 'No'} />
            <LabeledValue label="BTA Indicator" value={payload.btaIndicator} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Bills of lading</CardTitle>
            <CardDescription>{(payload.bills ?? []).length} bill{(payload.bills ?? []).length === 1 ? '' : 's'} on this in-bond</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {(payload.bills ?? []).length === 0 && (
              <p className="text-sm text-muted-foreground">No bills added yet.</p>
            )}
            {(payload.bills ?? []).map((bill, i) => {
              const containerCount = bill.details?.containers?.length ?? 0;
              return (
                <div
                  key={i}
                  className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2"
                >
                  <span className="font-mono text-xs truncate">
                    {(bill.issuerCode ?? '')}{bill.billNumber ?? '—'}
                    {bill.houseBillNumber ? ` / ${bill.houseBillNumber}` : ''}
                  </span>
                  <span className="text-xs text-muted-foreground shrink-0">
                    {bill.details
                      ? `Full details · ${containerCount} ctr${containerCount === 1 ? '' : 's'}`
                      : 'On file'}
                  </span>
                </div>
              );
            })}
          </CardContent>
        </Card>
      </div>

      {/* At CBP */}
      {native && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">At CBP</CardTitle>
            <CardDescription className="text-xs">
              What CBP holds for this in-bond. The status changes only when CBP answers.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <LabeledValue
              label="CBP holds"
              value={filing.cbpState ? (CBP_STATE_LABEL[filing.cbpState] ?? filing.cbpState) : null}
            />
            <LabeledValue label="Filer code" value={filing.filerCode} mono />
            <LabeledValue label="Sent" value={fmtTime(filing.submittedAt)} />
            {filing.rejectedAt && filing.status === 'REJECTED' ? (
              <LabeledValue label="Rejected" value={fmtTime(filing.rejectedAt)} />
            ) : (
              <LabeledValue label="Accepted" value={fmtTime(filing.acceptedAt)} />
            )}
            {filing.arrivedAt && <LabeledValue label="Arrived" value={fmtTime(filing.arrivedAt)} />}
            {filing.exportedAt && <LabeledValue label="Exported" value={fmtTime(filing.exportedAt)} />}
            {filing.cancelledAt && <LabeledValue label="Cancelled" value={fmtTime(filing.cancelledAt)} />}
            {filing.lastDispositionCode && (
              <LabeledValue
                label="Last CBP status"
                value={`${filing.lastDispositionCode}${
                  filing.lastDispositionAt ? ` · ${fmtTime(filing.lastDispositionAt)}` : ''
                }`}
                mono
              />
            )}
          </CardContent>
        </Card>
      )}

      {/* Wire preview */}
      {filing.wireText && (
        <Card>
          <Collapsible open={wireOpen} onOpenChange={setWireOpen}>
            <CollapsibleTrigger asChild>
              <button type="button" className="w-full text-left hover:bg-muted/40 transition-colors">
                <CardHeader className="pb-3 flex-row items-center justify-between space-y-0">
                  <div className="flex items-center gap-3">
                    {wireOpen ? (
                      <ChevronDown className="h-4 w-4 text-muted-foreground" />
                    ) : (
                      <ChevronRight className="h-4 w-4 text-muted-foreground" />
                    )}
                    <div>
                      <CardTitle className="text-base flex items-center gap-2">
                        <Terminal className="h-4 w-4 text-muted-foreground" />
                        CBP wire preview
                      </CardTitle>
                      <CardDescription className="text-xs">
                        The exact CATAIR records that will be transmitted
                      </CardDescription>
                    </div>
                  </div>
                </CardHeader>
              </button>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <CardContent className="pt-0">
                <WirePreview text={filing.wireText} />
              </CardContent>
            </CollapsibleContent>
          </Collapsible>
        </Card>
      )}

      {/* Lifecycle timeline */}
      <Card>
        <CardHeader className="pb-3 flex-row items-center justify-between space-y-0">
          <div>
            <CardTitle className="text-base flex items-center gap-2">
              <CalendarClock className="h-4 w-4 text-muted-foreground" />
              Lifecycle
            </CardTitle>
            <CardDescription className="text-xs">
              Arrivals, exports, liability transfers and diversions recorded against this in-bond
            </CardDescription>
          </div>
          <Button
            size="sm"
            className="gap-1.5 shrink-0"
            onClick={() => setShowEventDialog(true)}
            disabled={native && !!pending}
          >
            <Plus className="h-4 w-4" />
            Record event
          </Button>
        </CardHeader>
        <CardContent>
          {events.length === 0 ? (
            <div className="py-8 flex flex-col items-center gap-2 text-center">
              <CalendarClock className="h-5 w-5 text-muted-foreground" />
              <p className="text-sm text-muted-foreground">No events recorded yet.</p>
              <p className="text-xs text-muted-foreground max-w-md">
                {typeMeta
                  ? typeMeta.lifecycle
                  : 'Record what happens to the cargo as it moves.'}
              </p>
              <Button variant="link" size="sm" onClick={() => setShowEventDialog(true)}>
                Record the first event
              </Button>
            </div>
          ) : (
            <div className="pt-1">
              {events.map((event, i) => (
                <EventRow
                  key={event.id}
                  event={event}
                  isLast={i === events.length - 1}
                  send={
                    native
                      ? {
                          onSend: askToSendEvent,
                          settled: settledEvents,
                          sending:
                            eventSendMut.isPending && eventSendMut.variables?.eventId === event.id,
                          disabledReason:
                            eventSendBlocked ??
                            (eventSendMut.isPending ? 'Sending another event.' : null),
                        }
                      : undefined
                  }
                />
              ))}
            </div>
          )}
          <Separator className="my-3" />
          {native ? (
            <p className="text-[11px] text-muted-foreground">
              {filing.cbpState === 'ON_FILE'
                ? 'Record what happened to the cargo, then send the event to CBP. The in-bond status changes only when CBP accepts the event.'
                : 'Events are saved with the filing. You can send them once CBP has this in-bond on file.'}
            </p>
          ) : (
            <p className="text-[11px] text-muted-foreground">
              Events are saved with the filing. In-bond transmission to CBP needs its own
              CBP certification and is not available yet.
            </p>
          )}
        </CardContent>
      </Card>

      {/* Status history */}
      {native && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2">
              <Clock className="h-4 w-4 text-muted-foreground" />
              History
            </CardTitle>
            <CardDescription className="text-xs">
              Every status change and CBP answer, newest first
            </CardDescription>
          </CardHeader>
          <CardContent>
            <HistoryList history={history} />
          </CardContent>
        </Card>
      )}

      <FilingDocuments key={`documents-${filing.id}`} kind="inbond_filing" id={filing.id} rev={filing.updatedAt} />
      <WhoDidWhat key={filing.id} kind="inbond_filing" id={filing.id} rev={filing.updatedAt} />

      {/* Record event dialog */}
      <RecordEventDialog
        filing={filing}
        open={showEventDialog}
        onOpenChange={setShowEventDialog}
        native={native}
      />

      {/* Only with approvals on: ask, approve or send without one */}
      <SendQuestion
        open={question !== null}
        event={question === 'EVENT' ? askedEvent : null}
        approval={question === 'EVENT' ? eventApproval : sendApproval}
        pending={transmitMut.isPending || eventSendMut.isPending}
        onOpenChange={(open) => { if (!open) setQuestion(null); }}
        onConfirm={() => { if (question === 'EVENT' && askedEvent) void handleSendEvent(askedEvent); else void handleTransmit(); }}
      />

      {/* Cancel at CBP confirmation */}
      {canCancelAtCbp && (
        <AlertDialog open={showCancelConfirm} onOpenChange={setShowCancelConfirm}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Cancel this in-bond at CBP?</AlertDialogTitle>
              <AlertDialogDescription asChild>
                <div className="space-y-2">
                  <p>
                    This sends CBP a delete for{' '}
                    {filing.inbondNumber ? `in-bond ${filing.inbondNumber}` : 'this in-bond'}. It
                    shows as cancelled only once CBP accepts the delete.
                  </p>
                  <p>
                    CBP has no amend for in-bonds. To correct one, you cancel it at CBP, reopen
                    it, fix it and send it again under the same number.
                  </p>
                </div>
              </AlertDialogDescription>
            </AlertDialogHeader>
            <BeforeSend approval={cancelApproval} disabled={cancelMut.isPending} />
            <AlertDialogFooter>
              <AlertDialogCancel disabled={cancelMut.isPending}>Keep it</AlertDialogCancel>
              <AlertDialogAction
                onClick={(e) => {
                  e.preventDefault();
                  handleCancelAtCbp();
                }}
                disabled={cancelMut.isPending || cancelApproval.loading || cancelApproval.state === 'waiting'}
                className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              >
                {cancelMut.isPending ? (
                  <>
                    <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                    Sending…
                  </>
                ) : (
                  cancelApproval.label('Cancel at CBP')
                )}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}

      {/* Delete confirmation */}
      <AlertDialog open={showDeleteConfirm} onOpenChange={setShowDeleteConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete in-bond filing?</AlertDialogTitle>
            <AlertDialogDescription>
              This filing and any recorded events will be permanently removed. This action
              cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleteMut.isPending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                handleDelete();
              }}
              disabled={deleteMut.isPending}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {deleteMut.isPending ? (
                <>
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  Deleting…
                </>
              ) : (
                'Delete'
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
