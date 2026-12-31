import { useState, useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useFilings, useSubmitFiling, useTemplates, useApplyTemplate, useBulkSubmit, useBulkDelete, useExportCsv, useExportSummaryPdf } from '@/hooks/useFilings';
import { StatusBadge } from '@/components/StatusBadge';
import { PlanLimitModal } from '@/components/PlanLimitModal';
import { TransmitConfirmDialog } from '@/components/TransmitConfirmDialog';
import { useSendApproval } from '@/hooks/useApprovals';
import { refOf, tooManyToSend } from '@/components/shipments/status';
import { fieldLines, missingFields, unsentLines } from '@/lib/sendErrors';
import { CAPABILITIES, type Capability } from '@/lib/planMeta';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Checkbox } from '@/components/ui/checkbox';
import { Calendar } from '@/components/ui/calendar';
import { Skeleton } from '@/components/ui/skeleton';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger, DropdownMenuLabel,
} from '@/components/ui/dropdown-menu';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import {
  Plus, Search, Eye, Pencil, Filter, X, Ship, CalendarIcon,
  ArrowUpDown, ArrowUp, ArrowDown, Package, Globe, FileText, Clock, Loader2, Send, Bookmark, ChevronDown,
  Trash2, CheckCheck, Download, Layers,
} from '@/components/icons';
import { ShipmentStatus, Filing, getPartyName, getFirstCommodity } from '@/types/shipment';
import { format, formatDistanceToNow } from 'date-fns';
import { calendarDay, formatDay } from '@/lib/calendarDay';
import { toast } from 'sonner';

type SortField = 'bol' | 'importer' | 'status' | 'departure' | 'deadline' | 'origin' | 'created';
type SortDir = 'asc' | 'desc';

const countries = [
  { code: 'CN', label: 'China', flag: '🇨🇳' },
  { code: 'JP', label: 'Japan', flag: '🇯🇵' },
  { code: 'VN', label: 'Vietnam', flag: '🇻🇳' },
  { code: 'IN', label: 'India', flag: '🇮🇳' },
  { code: 'DE', label: 'Germany', flag: '🇩🇪' },
];

const statusOptions: ShipmentStatus[] = ['draft', 'submitted', 'accepted', 'rejected', 'cancelled'];

// Inline chip that opens a popover listing the sibling filings of a
// consolidation. Renders only when the row has a consolidationId — the
// caller does the gate. Clicking a sibling jumps to its detail page.
function ConsolidationPopover({ currentId, siblings }: { currentId: string; siblings: Filing[] }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="inline-flex items-center gap-1 rounded-full bg-amber-50 dark:bg-amber-950/40 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300 ring-1 ring-amber-200/60 dark:ring-amber-800/40 hover:bg-amber-100 dark:hover:bg-amber-950/60 transition-colors"
          onClick={(e) => e.stopPropagation()}
          aria-label={`Consolidation: ${siblings.length} filings`}
          title={`Consolidation: ${siblings.length} house bills under one master`}
        >
          <Layers className="h-2.5 w-2.5" />
          <span>{siblings.length}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-72 p-0" align="start">
        <div className="px-3 py-2 border-b">
          <p className="text-[11px] uppercase tracking-wider text-muted-foreground font-semibold">
            Consolidation — {siblings.length} filings
          </p>
          <p className="text-xs text-foreground/80 mt-0.5">
            One Master BOL, {siblings.length} house bills. Each counts as one filing.
          </p>
        </div>
        <ul className="max-h-72 overflow-auto py-1">
          {siblings.map((s) => {
            const isCurrent = s.id === currentId;
            return (
              <li key={s.id}>
                <Link
                  to={`/shipments/${s.id}`}
                  className={`flex items-center justify-between gap-2 px-3 py-2 text-xs hover:bg-accent ${
                    isCurrent ? 'bg-accent/60 font-semibold' : ''
                  }`}
                  onClick={(e) => e.stopPropagation()}
                >
                  <span className="truncate tabular-nums">{refOf(s)}</span>
                  <StatusBadge status={s.status as ShipmentStatus} />
                </Link>
              </li>
            );
          })}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

export default function ShipmentsList() {
  const [search, setSearch] = useState('');
  const [selectedStatuses, setSelectedStatuses] = useState<ShipmentStatus[]>([]);
  const [selectedCountries, setSelectedCountries] = useState<string[]>([]);
  const [dateFrom, setDateFrom] = useState<Date | undefined>();
  const [dateTo, setDateTo] = useState<Date | undefined>();
  const [sortField, setSortField] = useState<SortField>('created');
  const [sortDir, setSortDir] = useState<SortDir>('desc');
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  // Upgrade modal: null = closed. `capability` set = 403 feature_not_in_plan
  // (missing capability); undefined capability = 402 subscription_required.
  const [upgradePrompt, setUpgradePrompt] = useState<{ capability?: Capability } | null>(null);
  const submitFiling = useSubmitFiling();
  const navigate = useNavigate();
  const { data: templatesData } = useTemplates();
  const applyTemplate = useApplyTemplate();
  const bulkSubmit = useBulkSubmit();
  const bulkDelete = useBulkDelete();
  const exportCsv = useExportCsv();
  const exportPdf = useExportSummaryPdf();
  const templates = templatesData?.data ?? [];

  const handleApplyTemplate = async (templateId: string) => {
    try {
      const newFiling = await applyTemplate.mutateAsync(templateId);
      toast.success('Filing created from template — opening editor');
      navigate(`/shipments/${newFiling.id}/edit`);
    } catch (err: any) {
      toast.error(err.body?.error || 'Failed to apply template');
    }
  };

  // Nothing goes to CBP before the confirmation is answered.
  const [toConfirm, setToConfirm] = useState<Filing[]>([]);
  const [asking, setAsking] = useState(false);
  const approval = useSendApproval('filing', toConfirm.length === 1 ? toConfirm[0].id : undefined, 'SEND');
  const askToSend = (toSend: Filing[]) => { setToConfirm(toSend); approval.start(); setAsking(true); };
  const sendConfirmed = async () => {
    if (toConfirm.length !== 1) await handleBulkSubmit(toConfirm);
    else if (!(await handleSubmitFiling(toConfirm[0]))) return;
    setAsking(false);
  };

  /** False when the question has to stay open: it now asks for approval. */
  const handleSubmitFiling = async (filing: Filing): Promise<boolean> => {
    setSubmittingId(filing.id);
    try {
      await submitFiling.mutateAsync({ ...filing, sendAs: approval.sendAs });
      toast.success('Filing submitted to CBP successfully!');
    } catch (err: any) {
      const about = approval.answered(err);
      if (about) return about === 'done';
      const body = err.body || err;
      if (body?.code === 'subscription_required') {
        setUpgradePrompt({});
      } else if (body?.code === 'feature_not_in_plan') {
        setUpgradePrompt({ capability: (body?.capability as Capability) ?? CAPABILITIES.ISF_FILING });
      } else if (missingFields(body)) {
        toast.error(`Submission failed:\n${fieldLines(missingFields(body)!)}`, { duration: 8000, className: 'whitespace-pre-line' });
      } else {
        toast.error(body?.error || 'Submission failed');
      }
    } finally {
      setSubmittingId(null);
    }
    return true;
  };

  const toggleSelect = (id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (selectedIds.size === filtered.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filtered.map(f => f.id)));
    }
  };

  const handleBulkSubmit = async (toSend: Filing[]) => {
    try {
      const result = await bulkSubmit.mutateAsync({ filings: toSend, askWhereNeeded: approval.asking });
      setSelectedIds(new Set());
      if (result.submitted > 0) {
        toast.success(`${result.submitted} filing(s) submitted successfully`);
      }
      if (result.asked > 0) toast.success(`Approval asked for ${result.asked}. Not sent to CBP yet.`);
      if (result.failed > 0) toast.error(`${result.failed} not sent:\n${unsentLines(result.results)}`, { duration: 12000, className: 'whitespace-pre-line' });
    } catch (err: any) {
      toast.error(err?.body?.error || 'The drafts were not sent.');
    }
  };

  const handleBulkDelete = async () => {
    if (selectedDraftIds.length === 0) {
      toast.error('No draft filings selected');
      return;
    }
    try {
      const result = await bulkDelete.mutateAsync(selectedDraftIds);
      setSelectedIds(new Set());
      if (result.deleted > 0) toast.success(`${result.deleted} draft filing(s) deleted`);
      if (result.wereSent) toast.info(`${result.wereSent} kept for your records: sent to CBP before, or used for an entry that was.`);
      const left = result.requested - result.deleted - (result.wereSent ?? 0);
      if (left > 0) toast.error(`${left} not deleted. Reload the page to see what changed.`);
    } catch (err: any) {
      toast.error('Bulk delete failed');
    }
  };

  // Fetch filings from backend
  const { data: filingsResponse, isLoading, isError } = useFilings({
    search: search || undefined,
    status: selectedStatuses.length === 1 ? selectedStatuses[0] : undefined,
    sortBy: sortField === 'deadline' ? 'filingDeadline' : sortField === 'departure' ? 'estimatedDeparture' : 'createdAt',
    sortOrder: sortDir,
    limit: 100,
  });

  const filings: Filing[] = filingsResponse?.data ?? [];
  const totalCount = filingsResponse?.pagination?.total ?? 0;

  const toggleStatus = (s: ShipmentStatus) =>
    setSelectedStatuses(prev => prev.includes(s) ? prev.filter(x => x !== s) : [...prev, s]);

  const toggleCountry = (c: string) =>
    setSelectedCountries(prev => prev.includes(c) ? prev.filter(x => x !== c) : [...prev, c]);

  const clearAllFilters = () => {
    setSearch('');
    setSelectedStatuses([]);
    setSelectedCountries([]);
    setDateFrom(undefined);
    setDateTo(undefined);
  };

  const activeFilterCount = selectedStatuses.length + selectedCountries.length + (dateFrom ? 1 : 0) + (dateTo ? 1 : 0);

  const handleSort = (field: SortField) => {
    if (sortField === field) setSortDir(d => d === 'asc' ? 'desc' : 'asc');
    else { setSortField(field); setSortDir('asc'); }
  };

  const SortIcon = ({ field }: { field: SortField }) => {
    if (sortField !== field) return <ArrowUpDown className="h-3 w-3 ml-1 opacity-30" />;
    return sortDir === 'asc'
      ? <ArrowUp className="h-3 w-3 ml-1 text-primary" />
      : <ArrowDown className="h-3 w-3 ml-1 text-primary" />;
  };

  const filtered = useMemo(() => {
    let result = filings.filter(f => {
      const matchStatus = selectedStatuses.length === 0 || selectedStatuses.includes(f.status as ShipmentStatus);
      const commodity = getFirstCommodity(f);
      const matchCountry = selectedCountries.length === 0 || selectedCountries.includes(commodity.countryOfOrigin);
      const dep = f.estimatedDeparture ? calendarDay(f.estimatedDeparture) : null;
      const matchDateFrom = !dateFrom || (dep && dep >= dateFrom);
      const matchDateTo = !dateTo || (dep && dep <= dateTo);
      return matchStatus && matchCountry && matchDateFrom && matchDateTo;
    });

    result.sort((a, b) => {
      let cmp = 0;
      switch (sortField) {
        case 'bol': cmp = (a.masterBol ?? '').localeCompare(b.masterBol ?? ''); break;
        case 'importer': cmp = (a.importerName ?? '').localeCompare(b.importerName ?? ''); break;
        case 'status': cmp = a.status.localeCompare(b.status); break;
        case 'departure': cmp = new Date(a.estimatedDeparture ?? 0).getTime() - new Date(b.estimatedDeparture ?? 0).getTime(); break;
        case 'deadline': cmp = new Date(a.filingDeadline ?? 0).getTime() - new Date(b.filingDeadline ?? 0).getTime(); break;
        case 'created': cmp = new Date(a.createdAt ?? 0).getTime() - new Date(b.createdAt ?? 0).getTime(); break;
        case 'origin': {
          const ca = getFirstCommodity(a); const cb = getFirstCommodity(b);
          cmp = ca.countryOfOrigin.localeCompare(cb.countryOfOrigin); break;
        }
      }
      return sortDir === 'asc' ? cmp : -cmp;
    });

    return result;
  }, [filings, selectedStatuses, selectedCountries, dateFrom, dateTo, sortField, sortDir]);

  // Index consolidations by id so the row chip can show siblings without
  // an extra API roundtrip — every sibling is already on this page (the
  // tx-created drafts all land in one query response).
  const consolidationGroups = useMemo(() => {
    const groups = new Map<string, Filing[]>();
    for (const f of filings) {
      if (!f.consolidationId) continue;
      const arr = groups.get(f.consolidationId);
      if (arr) arr.push(f);
      else groups.set(f.consolidationId, [f]);
    }
    // Sort siblings by createdAt so the popover lists them in order.
    for (const arr of groups.values()) {
      arr.sort((a, b) => new Date(a.createdAt ?? 0).getTime() - new Date(b.createdAt ?? 0).getTime());
    }
    return groups;
  }, [filings]);

  const selectedDraftIds = useMemo(() =>
    Array.from(selectedIds).filter(id => filtered.find(f => f.id === id && f.status === 'draft')),
    [selectedIds, filtered]
  );
  const tooMany = tooManyToSend(selectedDraftIds.length);

  const countByStatus = (s: ShipmentStatus) => filings.filter(x => x.status === s).length;

  const getDeadlineUrgency = (deadline: string) => {
    const days = Math.ceil((new Date(deadline).getTime() - Date.now()) / (1000 * 60 * 60 * 24));
    if (days < 0) return 'text-destructive';
    if (days <= 3) return 'text-[hsl(var(--status-warning))]';
    return 'text-muted-foreground';
  };

  const getCountryFlag = (code: string) => countries.find(c => c.code === code)?.flag || '🌍';

  return (
    <div className="space-y-6">
      <PlanLimitModal
        open={upgradePrompt !== null}
        onClose={() => setUpgradePrompt(null)}
        capability={upgradePrompt?.capability}
      />
      <TransmitConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        filings={toConfirm}
        actionLabel={toConfirm.length === 1 ? 'Send this ISF to CBP' : `Send ${toConfirm.length} ISFs to CBP`}
        onConfirm={sendConfirmed}
        pending={submittingId !== null || bulkSubmit.isPending}
        approval={approval}
      />
      {/* Header */}
      <header className="space-y-4 animate-fade-in-up motion-reduce:animate-none" style={{ animationDelay: '0ms' }}>
        <div className="flex items-center gap-3">
          <p className="text-[11px] font-semibold uppercase tracking-[0.22em] text-muted-foreground/70 shrink-0 inline-flex items-center gap-2">
            <span className="inline-flex h-1.5 w-1.5 rounded-full bg-primary/60" aria-hidden />
            Operations · ISF
          </p>
          <span className="h-px flex-1 bg-gradient-to-r from-border/60 via-border/30 to-transparent" />
        </div>
      </header>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between animate-fade-in-up motion-reduce:animate-none" style={{ animationDelay: '40ms' }}>
        <div className="min-w-0">
          <h1 className="text-[32px] leading-[1.1] font-semibold tracking-[-0.02em] text-foreground inline-flex items-center gap-3">
            <Ship className="h-7 w-7 text-primary shrink-0" />
            Shipments
            {isLoading && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground motion-reduce:animate-none" />}
          </h1>
          <p className="text-[14px] text-muted-foreground mt-2">Manage and track your ISF filings</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild className="shadow-md hover:shadow-lg transition-all duration-300 hover:-translate-y-0.5">
            <Link to="/shipments/new"><Plus className="h-4 w-4 mr-1" /> Create New ISF</Link>
          </Button>
          {templates.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" className="gap-1.5 shadow-md hover:shadow-lg transition-all duration-300 hover:-translate-y-0.5">
                  <Bookmark className="h-4 w-4" /> From Template <ChevronDown className="h-3 w-3 opacity-50" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-64">
                <DropdownMenuLabel className="text-xs text-muted-foreground">Saved Templates</DropdownMenuLabel>
                <DropdownMenuSeparator />
                {templates.map((t: any) => (
                  <DropdownMenuItem key={t.id} onClick={() => handleApplyTemplate(t.id)} className="flex items-center justify-between">
                    <span className="truncate">{t.name}</span>
                    <Badge variant="outline" className="text-[10px] ml-2 shrink-0">{t.filingType}</Badge>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="icon" className="shadow-md" title="Export">
                <Download className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel className="text-xs text-muted-foreground">Export Data</DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                disabled={exportCsv.isPending}
                onClick={() => {
                  exportCsv.mutate(undefined, {
                    onSuccess: () => toast.success('CSV downloaded'),
                    onError: () => toast.error('CSV export failed'),
                  });
                }}
              >
                <FileText className="h-3.5 w-3.5 mr-2" />
                {exportCsv.isPending ? 'Exporting...' : 'Export CSV'}
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={exportPdf.isPending}
                onClick={() => {
                  exportPdf.mutate(undefined, {
                    onSuccess: () => toast.success('PDF downloaded'),
                    onError: () => toast.error('PDF export failed'),
                  });
                }}
              >
                <FileText className="h-3.5 w-3.5 mr-2" />
                {exportPdf.isPending ? 'Generating...' : 'Export Summary PDF'}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {/* Quick Status Cards */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3 animate-fade-in-up" style={{ animationDelay: '100ms' }}>
        {statusOptions.map((status, i) => {
          const count = countByStatus(status);
          const isActive = selectedStatuses.includes(status);
          const colors: Record<string, string> = {
            draft: 'border-muted-foreground/20 hover:border-muted-foreground/40',
            submitted: 'border-primary/20 hover:border-primary/40',
            accepted: 'border-[hsl(var(--status-accepted))]/20 hover:border-[hsl(var(--status-accepted))]/40',
            rejected: 'border-destructive/20 hover:border-destructive/40',
            cancelled: 'border-muted-foreground/20 hover:border-muted-foreground/40',
          };
          const activeBg: Record<string, string> = {
            draft: 'bg-muted-foreground/5 border-muted-foreground/40',
            submitted: 'bg-primary/5 border-primary/40',
            accepted: 'bg-[hsl(var(--status-accepted))]/5 border-[hsl(var(--status-accepted))]/40',
            rejected: 'bg-destructive/5 border-destructive/40',
            cancelled: 'bg-muted-foreground/5 border-muted-foreground/40',
          };
          return (
            <button
              key={status}
              onClick={() => toggleStatus(status)}
              className={`group rounded-xl border-2 p-3 text-left transition-all duration-300 hover:-translate-y-0.5 hover:shadow-md ${isActive ? activeBg[status] : `bg-card ${colors[status]}`}`}
              style={{ animationDelay: `${150 + i * 50}ms` }}
            >
              <div className="flex items-center justify-between">
                <StatusBadge status={status} />
                <span className="text-xl font-bold tabular-nums">{count}</span>
              </div>
            </button>
          );
        })}
      </div>

      {/* Search & Filters Bar */}
      <Card className="animate-fade-in-up overflow-hidden" style={{ animationDelay: '200ms' }}>
        <CardContent className="p-4">
          <div className="flex flex-col md:flex-row items-start md:items-center gap-3">
            {/* Search */}
            <div className="relative flex-1 w-full md:max-w-md">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Search bill of lading, importer, vessel, or ISF ID…"
                value={search}
                onChange={e => setSearch(e.target.value)}
                className="pl-9 bg-secondary/50 border-transparent focus:bg-card focus:border-input transition-all duration-300"
              />
              {search && (
                <button onClick={() => setSearch('')} className="absolute right-3 top-1/2 -translate-y-1/2">
                  <X className="h-3.5 w-3.5 text-muted-foreground hover:text-foreground transition-colors" />
                </button>
              )}
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              {/* Country Filter */}
              <Popover>
                <PopoverTrigger asChild>
                  <Button variant="outline" size="sm" className={`gap-1.5 transition-all duration-200 ${selectedCountries.length > 0 ? 'border-primary/40 bg-primary/5 text-primary' : ''}`}>
                    <Globe className="h-3.5 w-3.5" />
                    Origin
                    {selectedCountries.length > 0 && (
                      <Badge variant="secondary" className="ml-1 h-5 w-5 p-0 flex items-center justify-center text-[10px] rounded-full bg-primary text-primary-foreground">
                        {selectedCountries.length}
                      </Badge>
                    )}
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-48 p-2" align="start">
                  <p className="text-xs font-medium text-muted-foreground px-2 pb-2">Country of Origin</p>
                  {countries.map(c => (
                    <label key={c.code} className="flex items-center gap-2 px-2 py-1.5 rounded-md hover:bg-accent cursor-pointer transition-colors">
                      <Checkbox checked={selectedCountries.includes(c.code)} onCheckedChange={() => toggleCountry(c.code)} />
                      <span className="text-sm">{c.flag} {c.label}</span>
                    </label>
                  ))}
                </PopoverContent>
              </Popover>

              {/* Date Range */}
              <Popover>
                <PopoverTrigger asChild>
                  <Button variant="outline" size="sm" className={`gap-1.5 transition-all duration-200 ${dateFrom || dateTo ? 'border-primary/40 bg-primary/5 text-primary' : ''}`}>
                    <CalendarIcon className="h-3.5 w-3.5" />
                    {dateFrom || dateTo
                      ? `${dateFrom ? format(dateFrom, 'MMM d') : '…'} – ${dateTo ? format(dateTo, 'MMM d') : '…'}`
                      : 'Departure Date'}
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-3" align="start">
                  <p className="text-xs font-medium text-muted-foreground mb-2">Departure range</p>
                  <div className="flex gap-3">
                    <div>
                      <p className="text-[11px] text-muted-foreground mb-1">From</p>
                      <Calendar mode="single" selected={dateFrom} onSelect={setDateFrom} className="rounded-md border" />
                    </div>
                    <div>
                      <p className="text-[11px] text-muted-foreground mb-1">To</p>
                      <Calendar mode="single" selected={dateTo} onSelect={setDateTo} className="rounded-md border" />
                    </div>
                  </div>
                </PopoverContent>
              </Popover>

              {/* Clear */}
              {activeFilterCount > 0 && (
                <Button variant="ghost" size="sm" onClick={clearAllFilters} className="text-muted-foreground hover:text-foreground gap-1">
                  <X className="h-3.5 w-3.5" />
                  Clear ({activeFilterCount})
                </Button>
              )}
            </div>
          </div>

          {/* Active Filter Tags */}
          {(selectedStatuses.length > 0 || selectedCountries.length > 0) && (
            <div className="flex items-center gap-1.5 mt-3 flex-wrap">
              <span className="text-xs text-muted-foreground mr-1">Active:</span>
              {selectedStatuses.map(s => (
                <Badge key={s} variant="secondary" className="text-xs gap-1 cursor-pointer hover:bg-destructive/10 transition-colors" onClick={() => toggleStatus(s)}>
                  {s.charAt(0).toUpperCase() + s.slice(1)}
                  <X className="h-2.5 w-2.5" />
                </Badge>
              ))}
              {selectedCountries.map(c => (
                <Badge key={c} variant="secondary" className="text-xs gap-1 cursor-pointer hover:bg-destructive/10 transition-colors" onClick={() => toggleCountry(c)}>
                  {getCountryFlag(c)} {c}
                  <X className="h-2.5 w-2.5" />
                </Badge>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Results count + Bulk Action Bar */}
      <div className="flex items-center justify-between text-sm animate-fade-in-up" style={{ animationDelay: '300ms' }}>
        <p className="text-muted-foreground">
          Showing <span className="font-medium text-foreground">{filtered.length}</span> of{' '}
          <span className="font-medium text-foreground">{totalCount}</span> shipments
        </p>
        {selectedIds.size > 0 && (
          <div className="flex items-center gap-2 bg-primary/5 border border-primary/20 rounded-lg px-3 py-1.5 animate-fade-in-up">
            <Badge variant="secondary" className="text-xs">{selectedIds.size} selected</Badge>
            {selectedDraftIds.length > 0 && (
              <>
                {tooMany && <span id="send-limit" role="status" className="text-xs text-muted-foreground">{tooMany}</span>}
                <Button variant="outline" size="sm" className="h-7 text-xs gap-1 border-emerald-300 hover:bg-emerald-50 hover:text-emerald-700 dark:hover:bg-emerald-950/30"
                  onClick={() => askToSend(filings.filter((f) => selectedDraftIds.includes(f.id)))} disabled={bulkSubmit.isPending || tooMany !== null} aria-describedby={tooMany ? 'send-limit' : undefined}>
                  {bulkSubmit.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />}
                  Submit {selectedDraftIds.length}
                </Button>
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button variant="outline" size="sm" className="h-7 text-xs gap-1 border-red-300 hover:bg-red-50 hover:text-red-700 dark:hover:bg-red-950/30"
                      disabled={bulkDelete.isPending}>
                      {bulkDelete.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Trash2 className="h-3 w-3" />}
                      Delete {selectedDraftIds.length}
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>
                        Delete {selectedDraftIds.length} draft{selectedDraftIds.length === 1 ? '' : 's'}?
                      </AlertDialogTitle>
                      <AlertDialogDescription>
                        This permanently removes the selected drafts and any
                        documents attached to them. Only drafts that haven't
                        been submitted to CBP are affected. This cannot be
                        undone.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>Keep drafts</AlertDialogCancel>
                      <AlertDialogAction onClick={handleBulkDelete} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
                        Delete drafts
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </>
            )}
            <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => setSelectedIds(new Set())} aria-label="Clear selection">
              <X className="h-3 w-3" />
            </Button>
          </div>
        )}
      </div>

      {/* Table */}
      <Card className="animate-fade-in-up overflow-hidden" style={{ animationDelay: '350ms' }}>
        <div className="rounded-lg overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow className="bg-secondary/50 hover:bg-secondary/50">
                <TableHead className="w-10 px-3">
                  <Checkbox
                    checked={filtered.length > 0 && selectedIds.size === filtered.length}
                    onCheckedChange={toggleSelectAll}
                    aria-label="Select all"
                  />
                </TableHead>
                <TableHead className="cursor-pointer select-none" onClick={() => handleSort('bol')}>
                  <div className="flex items-center text-xs uppercase tracking-wider font-semibold">
                    <FileText className="h-3 w-3 mr-1.5 text-muted-foreground" />
                    Bill of Lading <SortIcon field="bol" />
                  </div>
                </TableHead>
                <TableHead className="cursor-pointer select-none" onClick={() => handleSort('created')}>
                  <div className="flex items-center text-xs uppercase tracking-wider font-semibold">
                    <CalendarIcon className="h-3 w-3 mr-1.5 text-muted-foreground" />
                    Created <SortIcon field="created" />
                  </div>
                </TableHead>
                <TableHead className="cursor-pointer select-none" onClick={() => handleSort('importer')}>
                  <div className="flex items-center text-xs uppercase tracking-wider font-semibold">
                    Importer <SortIcon field="importer" />
                  </div>
                </TableHead>
                <TableHead>
                  <div className="flex items-center text-xs uppercase tracking-wider font-semibold">
                    <Package className="h-3 w-3 mr-1.5 text-muted-foreground" />
                    Product
                  </div>
                </TableHead>
                <TableHead className="cursor-pointer select-none" onClick={() => handleSort('origin')}>
                  <div className="flex items-center text-xs uppercase tracking-wider font-semibold">
                    <Globe className="h-3 w-3 mr-1.5 text-muted-foreground" />
                    Origin <SortIcon field="origin" />
                  </div>
                </TableHead>
                <TableHead className="cursor-pointer select-none" onClick={() => handleSort('status')}>
                  <div className="flex items-center text-xs uppercase tracking-wider font-semibold">
                    Status <SortIcon field="status" />
                  </div>
                </TableHead>
                <TableHead className="cursor-pointer select-none" onClick={() => handleSort('departure')}>
                  <div className="flex items-center text-xs uppercase tracking-wider font-semibold">
                    <Ship className="h-3 w-3 mr-1.5 text-muted-foreground" />
                    Departure <SortIcon field="departure" />
                  </div>
                </TableHead>
                <TableHead className="cursor-pointer select-none" onClick={() => handleSort('deadline')}>
                  <div className="flex items-center text-xs uppercase tracking-wider font-semibold">
                    <Clock className="h-3 w-3 mr-1.5 text-muted-foreground" />
                    Deadline <SortIcon field="deadline" />
                  </div>
                </TableHead>
                <TableHead className="text-right">
                  <span className="text-xs uppercase tracking-wider font-semibold">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((f, i) => {
                const commodity = getFirstCommodity(f);
                return (
                <TableRow
                  key={f.id}
                  className={`group transition-all duration-200 hover:bg-primary/[0.03] animate-fade-in-up ${selectedIds.has(f.id) ? 'bg-primary/[0.05]' : ''}`}
                  style={{ animationDelay: `${400 + i * 60}ms` }}
                >
                  <TableCell className="px-3">
                    <Checkbox
                      checked={selectedIds.has(f.id)}
                      onCheckedChange={() => toggleSelect(f.id)}
                      aria-label={`Select ${f.masterBol || refOf(f)}`}
                    />
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center gap-2.5">
                      <div className="h-8 w-8 rounded-lg bg-primary/10 flex items-center justify-center shrink-0 group-hover:bg-primary/20 transition-colors duration-200">
                        <FileText className="h-3.5 w-3.5 text-primary" />
                      </div>
                      <div>
                        <div className="flex items-center gap-1.5">
                          <p className="font-semibold text-sm">{f.masterBol || refOf(f)}</p>
                          {f.consolidationId && consolidationGroups.has(f.consolidationId) && (
                            <ConsolidationPopover
                              currentId={f.id}
                              siblings={consolidationGroups.get(f.consolidationId)!}
                            />
                          )}
                        </div>
                        <p className="text-[11px] text-muted-foreground">
                          {f.houseBol ? <>HBL: <span className="tabular-nums">{f.houseBol}</span></> : null}
                        </p>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell>
                    <div>
                      <p className="text-sm tabular-nums">{f.createdAt ? new Date(f.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—'}</p>
                      <p className="text-[11px] text-muted-foreground">{f.createdAt ? formatDistanceToNow(new Date(f.createdAt), { addSuffix: true }) : ''}</p>
                    </div>
                  </TableCell>
                  <TableCell>
                    <span className="text-sm">{f.importerName || '—'}</span>
                  </TableCell>
                  <TableCell>
                    <span className="text-sm text-muted-foreground">{commodity.description || '—'}</span>
                  </TableCell>
                  <TableCell>
                    <span className="text-sm">{getCountryFlag(commodity.countryOfOrigin)} {commodity.countryOfOrigin || '—'}</span>
                  </TableCell>
                  <TableCell>
                    <StatusBadge status={f.status as ShipmentStatus} />
                  </TableCell>
                  <TableCell>
                    <span className="text-sm tabular-nums">{f.estimatedDeparture ? formatDay(f.estimatedDeparture) : '—'}</span>
                  </TableCell>
                  <TableCell>
                    <span className={`text-sm tabular-nums font-medium ${f.filingDeadline ? getDeadlineUrgency(f.filingDeadline) : 'text-muted-foreground'}`}>
                      {f.filingDeadline ? new Date(f.filingDeadline).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—'}
                    </span>
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex items-center justify-end gap-1 transition-opacity duration-200 can-hover:opacity-0 can-hover:group-hover:opacity-100 can-hover:focus-within:opacity-100">
                      <Button variant="ghost" size="icon" className="h-8 w-8 hover:bg-primary/10 hover:text-primary transition-colors" asChild>
                        <Link to={`/shipments/${f.id}`} aria-label="View shipment"><Eye className="h-4 w-4" /></Link>
                      </Button>
                      {f.status === 'draft' && (
                        <>
                          <Button variant="ghost" size="icon" className="h-8 w-8 hover:bg-primary/10 hover:text-primary transition-colors" asChild>
                            <Link to={`/shipments/${f.id}/edit`} aria-label="Edit shipment"><Pencil className="h-4 w-4" /></Link>
                          </Button>
                          <Button
                            variant="ghost" size="icon"
                            className="h-8 w-8 hover:bg-green-500/10 hover:text-green-600 transition-colors"
                            onClick={() => askToSend([f])}
                            disabled={submittingId === f.id}
                            title="Submit to CBP"
                            aria-label={`Send ${refOf(f)} to CBP`}
                          >
                            {submittingId === f.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                          </Button>
                        </>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
                );
              })}
              {/* States, in priority order (audit Phase 8.3):
                   1. Loading on first fetch → skeleton rows
                   2. Error → error tile with retry guidance
                   3. Zero filings AND no active filters/search → first-time
                      onboarding nudge (different from "no matches")
                   4. Zero filtered rows but filings exist → adjust-filters
                      message (the pre-fix copy, now correctly scoped). */}
              {isLoading && filtered.length === 0 && (
                Array.from({ length: 4 }).map((_, i) => (
                  <TableRow key={`skeleton-${i}`}>
                    <TableCell colSpan={10} className="py-3">
                      <Skeleton className="h-9 w-full rounded" />
                    </TableCell>
                  </TableRow>
                ))
              )}
              {!isLoading && isError && (
                <TableRow>
                  <TableCell colSpan={10} className="text-center py-16">
                    <div className="flex flex-col items-center gap-3">
                      <div className="h-12 w-12 rounded-xl bg-rose-100 dark:bg-rose-950/30 flex items-center justify-center">
                        <X className="h-5 w-5 text-rose-600 dark:text-rose-400" />
                      </div>
                      <div>
                        <p className="font-medium text-foreground">Couldn&apos;t load shipments</p>
                        <p className="text-sm text-muted-foreground mt-1">
                          The server didn&apos;t respond. Check your connection
                          and try again.
                        </p>
                      </div>
                      <Button variant="outline" size="sm" onClick={() => window.location.reload()} className="mt-1">
                        Reload
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              )}
              {!isLoading && !isError && filtered.length === 0 && filings.length === 0 && activeFilterCount === 0 && !search && (
                <TableRow>
                  <TableCell colSpan={10} className="text-center py-16">
                    <div className="flex flex-col items-center gap-3">
                      <div className="h-12 w-12 rounded-xl bg-muted flex items-center justify-center">
                        <Ship className="h-5 w-5 text-muted-foreground" />
                      </div>
                      <div>
                        <p className="font-medium text-foreground">No filings yet</p>
                        <p className="text-sm text-muted-foreground mt-1">
                          Start your first ISF filing to see it here.
                        </p>
                      </div>
                      <Button size="sm" className="mt-1" asChild>
                        <Link to="/shipments/new">
                          <Plus className="h-3.5 w-3.5 mr-1" />
                          New filing
                        </Link>
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              )}
              {!isLoading && !isError && filtered.length === 0 && (filings.length > 0 || activeFilterCount > 0 || search) && (
                <TableRow>
                  <TableCell colSpan={10} className="text-center py-16">
                    <div className="flex flex-col items-center gap-3">
                      <div className="h-12 w-12 rounded-xl bg-muted flex items-center justify-center">
                        <Search className="h-5 w-5 text-muted-foreground" />
                      </div>
                      <div>
                        <p className="font-medium text-foreground">No shipments found</p>
                        <p className="text-sm text-muted-foreground mt-1">Try adjusting your search or filters</p>
                      </div>
                      {activeFilterCount > 0 && (
                        <Button variant="outline" size="sm" onClick={clearAllFilters} className="mt-1">
                          Clear all filters
                        </Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      </Card>
    </div>
  );
}
