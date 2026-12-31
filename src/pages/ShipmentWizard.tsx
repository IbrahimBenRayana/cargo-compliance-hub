import { openedRecord } from '@/lib/openRecord';
import { saveErrorText } from '@/components/abi-wizard/saveError';
import { useState, useEffect, useCallback, useMemo, memo, useId, useRef } from 'react';
import { billTypeOf } from '@/lib/isfBillType';
import { partyFieldErrors, perHblPartyKeys, tradePartyErrors } from '@/lib/isfTradeParties';
import { CONTAINER_TYPES, toCommodityForms, toContainerForms, isImporterIdentifier, manufacturerLineErrors, withManufacturers } from '@/lib/isfForm';
import { QUANTITY_UOMS, WEIGHT_UOMS } from '@/lib/isfUnits';
import { ClientPicker } from '@/components/clients/ClientPicker';
import { fillIsf, fillIsf5 } from '@/lib/clientFill';
import { CLEARABLE_FIELDS, isfAmendment, type IsfAmendment } from '@/lib/isfAmendment';
import { useParams, useNavigate, useSearchParams, Link } from 'react-router-dom';
import { useFiling, useCreateFiling, useCreateConsolidation, useUpdateFiling, useFilingAutosave, useAmendFiling } from '@/hooks/useFilings';
import { useManifestQuery } from '@/hooks/useManifestQuery';
import { useCurrentUser } from '@/hooks/useAuth';
import { DocumentExtraction, type AppliedDocuments } from '@/components/doc-extraction/DocumentExtraction';
import { SourceNote, SourceNotesProvider } from '@/components/doc-extraction/SourceNote';
import { sourceNotes, useStableNotes } from '@/components/doc-extraction/sourceNotes';
import { applyExtraction, formValue, type AcceptedValue } from '@/lib/extractionApply';
import { useExtraction, useOpenExtractions } from '@/hooks/useExtraction';
import type { Filing, PartyInfo, CommodityInfo, ContainerInfo } from '@/types/shipment';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Skeleton } from '@/components/ui/skeleton';
import { Badge } from '@/components/ui/badge';
import { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider } from '@/components/ui/tooltip';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Separator } from '@/components/ui/separator';
import {
  ArrowLeft, ArrowRight, Check, ChevronsUpDown, Loader2, Info, Ship, Package, Users, FileText,
  Building2, MapPin, Plus, Trash2, AlertCircle, CheckCircle2, Sparkles, Container, X, Layers,
} from '@/components/icons';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import { matchesEveryWord } from '@/components/wizard/optionSearch';
import { OptionText } from '@/components/wizard/OptionText';
import { StepProgress } from '@/components/wizard/StepProgress';
// Every country dropdown in this wizard now uses the full ISO 3166-1
// list from src/data/geo.ts (~250 entries) via ComboboxField below.
import { COUNTRIES as ALL_COUNTRIES } from '@/data/geo';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { CBP_PORTS_4DIGIT } from '@/data/schedule-d-ports';
import { SCHEDULE_K_PORTS } from '@/data/schedule-k-ports';
import { HTSAutocomplete } from '@/components/HTSAutocomplete';
import { useQuery } from '@tanstack/react-query';
import { TransmitConfirmDialog } from '@/components/TransmitConfirmDialog';
import { lastWords, useApprovalHistory, useSendApproval } from '@/hooks/useApprovals';
import { canAmend } from '@/components/shipments/status';
import { SameBillNotice } from '@/components/wizard/SameBillNotice';
import { extractionsApi, organizationApi } from '@/api/client';

// ─── Reference Data for Dropdowns ──────────────────────────

const BOND_TYPES = [
  { value: 'continuous', label: '8 — Continuous Bond' },
  { value: 'single', label: '9 — Single Transaction Bond' },
];



// ─── Wizard Step Definitions ───────────────────────────────

const STEPS_ISF10 = [
  { id: 'filing',    label: 'Filing info',      icon: FileText,  desc: 'ISF type, bill numbers and bond' },
  { id: 'importer',  label: 'IOR & consignee',  icon: Building2, desc: 'Importer of record and consignee' },
  { id: 'parties',   label: 'Trade parties',     icon: Users,     desc: 'Buyer, seller, ship-to and manufacturer' },
  { id: 'transport', label: 'Transport',         icon: Ship,      desc: 'Vessel, voyage, ports and dates' },
  { id: 'cargo',     label: 'Cargo',             icon: Package,   desc: 'Commodities, HTS codes and containers' },
  { id: 'review',    label: 'Review & submit',   icon: Check,     desc: 'Check everything before you create the filing' },
];

const STEPS_ISF5 = [
  { id: 'filing',    label: 'Filing info',          icon: FileText,  desc: 'ISF-5 type, bill numbers and bond' },
  { id: 'filer',     label: 'Filer & booking party', icon: Building2, desc: 'ISF filer (carrier or NVOCC) and booking party' },
  { id: 'parties',   label: 'Ship-to & manufacturer', icon: Users,   desc: 'Ship-to party and manufacturer' },
  { id: 'cargo',     label: 'Cargo',                 icon: Package,  desc: 'Commodities, HTS codes and containers' },
  { id: 'review',    label: 'Review & submit',       icon: Check,    desc: 'Check everything before you create the filing' },
];

// ─── Types ─────────────────────────────────────────────────

interface PartyFormData {
  name: string;
  address1: string;
  address2: string;
  city: string;
  state: string;
  zip: string;
  country: string;
}

interface CommodityFormData {
  /** Which manufacturer produced this line: 0 = the main one, n = additional n-1; absent until chosen. */
  manufacturerIndex?: number;
  htsCode: string;
  description: string;
  countryOfOrigin: string;
  quantity: string;
  quantityUOM: string;
  weight: string;
  weightUOM: string;
}

interface ContainerFormData {
  number: string;
  type: string;
}

interface ISFFormState {
  // Filing Identity
  filingType: 'ISF-10' | 'ISF-5';
  masterBol: string;
  houseBol: string;
  /**
   * Extra house bills filed under the same Master BOL.
   * Empty array = single-HBL flow (current behaviour).
   * One or more entries = consolidation: on save we POST to
   * /api/v1/filings/consolidation and N draft filings are created,
   * each consuming its own plan slot at /submit.
   */
  additionalHouseBills: string[];
  /**
   * Consolidation type — chosen by the operator when they add a second HBL.
   *   • 'buyer' = one importer/consignee/buyer/ship-to across all HBLs,
   *     vendors differ per HBL (retail import scenario).
   *   • 'lcl'   = each HBL has its own importer/consignee/buyer/ship-to
   *     alongside its own vendors. Only the carrier-level data is shared
   *     (vessel, voyage, port, MBL).
   * Drives which steps render tab strips vs single inputs.
   */
  consolidationMode: 'buyer' | 'lcl';
  /**
   * Per-HBL overrides for fields that differ between sibling filings.
   * Length is kept in sync with `1 + additionalHouseBills.length`:
   * index 0 = primary HBL, indices 1..N = additionalHouseBills[i-1].
   * Each field on an entry is optional: undefined / empty array means
   * "inherit the shared value." Different mode = different fields the
   * UI exposes for editing, but the shape is the same.
   */
  perHblOverrides: Array<{
    // LCL-mode importer/consignee
    importerName?: string;
    importerNumber?: string;
    consigneeName?: string;
    consigneeNumber?: string;
    consigneeAddress?: PartyFormData;
    // Trade parties
    buyer?: PartyFormData;
    seller?: PartyFormData;
    shipToParty?: PartyFormData;
    manufacturer?: PartyFormData;
    // Cargo
    commodities?: CommodityFormData[];
    containers?: ContainerFormData[];
  }>;
  bondType: string;
  /** Single-transaction bond (type 9): surety code and bond reference (SF20 V1 / SBN). */
  bondSuretyCode: string;
  bondReferenceNumber: string;
  /** REGULAR = straight/master bill only (SF15 OB); HOUSE = house bill (BM) under the master. */
  billType: 'HOUSE' | 'REGULAR';
  /** SCAC of the house-bill issuer (NVOCC); blank = the carrier SCAC. */
  houseBillScac: string;
  /** Who files this ISF: '' = org default, SIGMA = MyCargoLens under S7P, CLIENT = own code. */
  isfFilerMode: '' | 'SIGMA' | 'CLIENT';

  /** The client chosen for it: kept beside the filing, never sent to CBP. */
  clientId: string | null;

  // IOR & Filer
  importerName: string;
  importerNumber: string;

  // Consignee
  consigneeName: string;
  consigneeNumber: string;
  consigneeAddress: PartyFormData;

  // Trade Parties
  buyer: PartyFormData;
  seller: PartyFormData;
  shipToParty: PartyFormData;
  manufacturer: PartyFormData;
  /** ISF-10 shipments with more than one manufacturer (each HTS line names its own). */
  additionalManufacturers: PartyFormData[];
  consolidator: PartyFormData;
  containerStuffingLocation: PartyFormData;

  // Transport
  scacCode: string;
  vesselName: string;
  voyageNumber: string;
  foreignPortOfUnlading: string;
  estimatedDeparture: string;
  /** Estimated lading at the foreign port: the ISF deadline is 24h before it. */
  estimatedLading: string;
  estimatedArrival: string;

  // Cargo
  commodities: CommodityFormData[];
  containers: ContainerFormData[];

  // ISF-5 Specific
  isf5: {
    bookingPartyName: string;
    bookingPartyTaxID: string;
    bookingPartyIdentifierCode: string;
    bookingPartyAddress1: string;
    bookingPartyAddress2: string;
    bookingPartyCity: string;
    bookingPartyStateOrProvince: string;
    bookingPartyPostalCode: string;
    bookingPartyCountry: string;
    ISFFilerName: string;
    ISFFilerLastName: string;
    ISFFilerIDCodeQualifier: string;
    ISFFilerNumber: string;
    ISFShipmentTypeCode: string;
    bondActivityCode: string;
    bondHolderID: string;
    USPortOfArrival: string;
  };
}

const emptyParty = (): PartyFormData => ({ name: '', address1: '', address2: '', city: '', state: '', zip: '', country: '' });
const emptyCommodity = (): CommodityFormData => ({ htsCode: '', description: '', countryOfOrigin: '', quantity: '', quantityUOM: 'PKG', weight: '', weightUOM: 'K' });
const emptyContainer = (): ContainerFormData => ({ number: '', type: 'CN' });

const emptyISF5 = () => ({
  bookingPartyName: '', bookingPartyTaxID: '', bookingPartyIdentifierCode: '',
  bookingPartyAddress1: '', bookingPartyAddress2: '', bookingPartyCity: '',
  bookingPartyStateOrProvince: '', bookingPartyPostalCode: '', bookingPartyCountry: '',
  ISFFilerName: '', ISFFilerLastName: '', ISFFilerIDCodeQualifier: '24', ISFFilerNumber: '',
  ISFShipmentTypeCode: '01', bondActivityCode: '01', bondHolderID: '', USPortOfArrival: '',
});

const initialForm = (): ISFFormState => ({
  filingType: 'ISF-10',
  masterBol: '',
  houseBol: '',
  additionalHouseBills: [],
  consolidationMode: 'buyer',
  perHblOverrides: [{}],
  bondType: 'continuous',
  bondSuretyCode: '',
  bondReferenceNumber: '',
  billType: 'HOUSE',
  houseBillScac: '',
  isfFilerMode: '',
  clientId: null,
  importerName: '',
  importerNumber: '',
  consigneeName: '',
  consigneeNumber: '',
  consigneeAddress: emptyParty(),
  buyer: emptyParty(),
  seller: emptyParty(),
  shipToParty: emptyParty(),
  manufacturer: emptyParty(),
  additionalManufacturers: [],
  consolidator: emptyParty(),
  containerStuffingLocation: emptyParty(),
  scacCode: '',
  vesselName: '',
  voyageNumber: '',
  foreignPortOfUnlading: '',
  estimatedDeparture: '',
  estimatedLading: '',
  estimatedArrival: '',
  commodities: [emptyCommodity()],
  containers: [emptyContainer()],
  isf5: emptyISF5(),
});

/** A party from the database: an object, a JSON string or a plain name. */
function parseParty(raw: any): PartyFormData {
  if (!raw) return emptyParty();
  let obj = raw;
  if (typeof raw === 'string') {
    try { obj = JSON.parse(raw); } catch { return { ...emptyParty(), name: raw }; }
  }
  if (Array.isArray(obj)) obj = obj[0] || {};
  return {
    name: obj.name || '',
    address1: obj.address1 || obj.street || '',
    address2: obj.address2 || '',
    city: obj.city || '',
    state: obj.state || obj.stateOrProvince || '',
    zip: obj.zip || obj.postalCode || '',
    country: obj.country || '',
  };
}

/** A stored filing as the form shows it. */
function formFromFiling(filing: Filing): ISFFormState {
  return {
    filingType: filing.filingType || 'ISF-10',
    masterBol: filing.masterBol || '',
    houseBol: filing.houseBol || '',
    // Edit mode is per-filing, so consolidation list is empty in this path.
    additionalHouseBills: [],
    consolidationMode: 'buyer',
    perHblOverrides: [{}],
    bondType: filing.bondType || 'continuous',
    bondSuretyCode: filing.bondSuretyCode || '',
    bondReferenceNumber: filing.bondReferenceNumber || '',
    billType: billTypeOf(filing),
    houseBillScac: filing.houseBillScac || '',
    isfFilerMode: filing.isfFilerMode || '',
    clientId: filing.clientId ?? null,
    importerName: filing.importerName || '',
    importerNumber: filing.importerNumber || '',
    consigneeName: filing.consigneeName || '',
    consigneeNumber: filing.consigneeNumber || '',
    consigneeAddress: parseParty(filing.consigneeAddress),
    buyer: parseParty(filing.buyer),
    seller: parseParty(filing.seller),
    shipToParty: parseParty(filing.shipToParty),
    manufacturer: parseParty(Array.isArray(filing.manufacturer) ? filing.manufacturer[0] : filing.manufacturer),
    additionalManufacturers: Array.isArray(filing.manufacturer) ? (filing.manufacturer as unknown[]).slice(1).map(parseParty) : [],
    consolidator: parseParty(filing.consolidator),
    containerStuffingLocation: parseParty(filing.containerStuffingLocation),
    scacCode: filing.scacCode || '',
    vesselName: filing.vesselName || '',
    voyageNumber: filing.voyageNumber || '',
    foreignPortOfUnlading: filing.foreignPortOfUnlading || '',
    estimatedDeparture: filing.estimatedDeparture ? filing.estimatedDeparture.split('T')[0] : '',
    estimatedLading: filing.estimatedLading ? filing.estimatedLading.split('T')[0] : '',
    estimatedArrival: filing.estimatedArrival ? filing.estimatedArrival.split('T')[0] : '',
    commodities: withManufacturers(toCommodityForms(filing.commodities, emptyCommodity), filing.manufacturer),
    containers: toContainerForms(filing.containers, emptyContainer),
    isf5: filing.isf5Data ? {
      bookingPartyName: filing.isf5Data.bookingPartyName || '',
      bookingPartyTaxID: filing.isf5Data.bookingPartyTaxID || '',
      bookingPartyIdentifierCode: filing.isf5Data.bookingPartyIdentifierCode || '',
      bookingPartyAddress1: filing.isf5Data.bookingPartyAddress1 || '',
      bookingPartyAddress2: filing.isf5Data.bookingPartyAddress2 || '',
      bookingPartyCity: filing.isf5Data.bookingPartyCity || '',
      bookingPartyStateOrProvince: filing.isf5Data.bookingPartyStateOrProvince || '',
      bookingPartyPostalCode: filing.isf5Data.bookingPartyPostalCode || '',
      bookingPartyCountry: filing.isf5Data.bookingPartyCountry || '',
      ISFFilerName: filing.isf5Data.ISFFilerName || '',
      ISFFilerLastName: filing.isf5Data.ISFFilerLastName || '',
      ISFFilerIDCodeQualifier: filing.isf5Data.ISFFilerIDCodeQualifier || '24',
      ISFFilerNumber: filing.isf5Data.ISFFilerNumber || '',
      ISFShipmentTypeCode: filing.isf5Data.ISFShipmentTypeCode || '01',
      bondActivityCode: filing.isf5Data.bondActivityCode || '01',
      bondHolderID: filing.isf5Data.bondHolderID || '',
      USPortOfArrival: filing.isf5Data.USPortOfArrival || '',
    } : emptyISF5(),
  };
}

/** Why a stored filing cannot be changed here, or null when it can. */
function editBlock(f: Filing, amending: boolean): string | null {
  if (f.status === 'draft' || f.status === 'rejected') return null;
  if (canAmend(f)) return amending ? null : 'CBP has accepted this ISF. To change it, send an amendment.';
  if (f.pendingAction || ['submitted', 'pending_cbp', 'amended'].includes(f.status)) {
    return "This ISF is waiting for CBP's answer. It can be changed once CBP has answered.";
  }
  return 'This ISF can no longer be changed.';
}

/** Sections inside a step are divided by a hairline, not boxed: the step itself is the card. */
const FLAT = 'rounded-none border-0 border-t border-border/70 bg-transparent shadow-none first:border-t-0';

// ─── Reusable Field Components ─────────────────────────────

// htmlFor wires the Label to its input by id so clicking the label focuses
// the input and screen readers announce the label when the input is read
// (audit Phase 8.4). Pre-fix Label was rendered next to Input with no
// id/htmlFor pairing — Radix doesn't auto-associate by proximity.
const HintLabel = memo(function HintLabel({ label, hint, required, htmlFor }: { label: string; hint?: string; required?: boolean; htmlFor?: string }) {
  return (
    <div className="flex items-center gap-1.5">
      <Label htmlFor={htmlFor} className="text-[13px] font-medium">{label}{required && <span className="ml-0.5 text-urgent" aria-hidden>*</span>}</Label>
      {hint && (
        <TooltipProvider delayDuration={200}>
          <Tooltip>
            <TooltipTrigger asChild>
              <Info className="h-3.5 w-3.5 text-muted-foreground cursor-help" />
            </TooltipTrigger>
            <TooltipContent side="top" className="max-w-xs text-xs">{hint}</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      )}
    </div>
  );
});

const TextField = memo(function TextField({
  label, hint, required, placeholder, value, onChange, maxLength, pattern, error, className: cls, path,
}: {
  label: string; hint?: string; required?: boolean; placeholder?: string;
  value: string; onChange: (v: string) => void; maxLength?: number; pattern?: string;
  error?: string; className?: string;
  /** The field's place in the form ("seller.name"), so a value read from a document can say where it came from. */
  path?: string;
}) {
  const fieldId = useId();
  const errorId = `${fieldId}-error`;
  return (
    <div className={cn('space-y-1.5', cls)}>
      <HintLabel label={label} hint={hint} required={required} htmlFor={fieldId} />
      <Input
        id={fieldId}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        value={value}
        onChange={e => onChange(e.target.value)}
        placeholder={placeholder}
        maxLength={maxLength}
        pattern={pattern}
        className={cn(error && 'border-urgent focus-visible:ring-urgent')}
      />
      <SourceNote path={path} />
      {error && <p id={errorId} className="flex items-center gap-1 text-[12px] text-urgent"><AlertCircle className="h-3 w-3" />{error}</p>}
      {maxLength && value.length > maxLength * 0.8 && !error && (
        <p className="text-xs text-muted-foreground text-right">{value.length}/{maxLength}</p>
      )}
    </div>
  );
});

const SelectField = memo(function SelectField({
  label, hint, required, value, onChange, options, placeholder, error, className: cls, path,
}: {
  label: string; hint?: string; required?: boolean;
  value: string; onChange: (v: string) => void;
  options: { value: string; label: string }[];
  placeholder?: string; error?: string; className?: string; path?: string;
}) {
  const fieldId = useId();
  const errorId = `${fieldId}-error`;
  return (
    <div className={cn('space-y-1.5', cls)}>
      <HintLabel label={label} hint={hint} required={required} htmlFor={fieldId} />
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger
          id={fieldId}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          className={cn(error && 'border-urgent')}
        >
          <SelectValue placeholder={placeholder || 'Select...'} />
        </SelectTrigger>
        <SelectContent>
          {options.map(o => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
        </SelectContent>
      </Select>
      <SourceNote path={path} />
      {error && <p id={errorId} className="flex items-center gap-1 text-[12px] text-urgent"><AlertCircle className="h-3 w-3" />{error}</p>}
    </div>
  );
});

// ─── Searchable Port Combobox ──────────────────────────────

// PortSelectField is the searchable combobox used for ports + countries.
// Each option may carry a `keywords` array (e.g. country alt-spellings
// "USA", "America" for United States) that cmdk uses alongside the
// visible label when matching the user's query. `searchPlaceholder` and
// `emptyMessage` are optional so a country field can show "No country
// found." instead of "No port found."
const PortSelectField = memo(function PortSelectField({
  label, hint, required, value, onChange, options, placeholder, error, className: cls,
  searchPlaceholder, emptyMessage, path,
}: {
  label: string; hint?: string; required?: boolean;
  value: string; onChange: (v: string) => void;
  options: { value: string; label: string; keywords?: string[] }[];
  placeholder?: string; error?: string; className?: string;
  searchPlaceholder?: string; emptyMessage?: string; path?: string;
}) {
  const [open, setOpen] = useState(false);
  const selected = options.find(o => o.value === value);
  const fieldId = useId();
  const errorId = `${fieldId}-error`;
  return (
    <div className={cn('space-y-1.5', cls)}>
      <HintLabel label={label} hint={hint} required={required} htmlFor={fieldId} />
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button id={fieldId} variant="outline" role="combobox" aria-expanded={open}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            className={cn('h-9 w-full justify-between px-3 font-normal hover:bg-muted/60 hover:text-foreground data-[state=open]:border-ring data-[state=open]:bg-card', !selected && 'text-muted-foreground hover:text-muted-foreground', error && 'border-urgent')}>
            <span className="flex min-w-0 items-baseline gap-2">{selected ? <OptionText label={selected.label} oneLine /> : (placeholder || 'Select…')}</span>
            <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-[max(var(--radix-popover-trigger-width),24rem)] max-w-[calc(100vw-2rem)] p-0" align="start">
          <Command filter={matchesEveryWord}>
            <CommandInput placeholder={searchPlaceholder || 'Search by code or city…'} />
            <CommandList className="max-h-[320px]">
              <CommandEmpty>{emptyMessage || 'No match.'}</CommandEmpty>
              <CommandGroup>
                {options.map(o => (
                  <CommandItem
                    key={o.value}
                    value={o.label}
                    keywords={o.keywords}
                    onSelect={() => { onChange(o.value); setOpen(false); }}
                    className="items-start gap-2.5 rounded-md px-2.5 py-2 data-[selected='true']:bg-muted data-[selected=true]:text-foreground"
                  >
                    <OptionText label={o.label} />
                    <Check className={cn('mt-0.5 h-4 w-4 shrink-0 text-primary', value === o.value ? 'opacity-100' : 'opacity-0')} />
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      <SourceNote path={path} />
      {error && <p id={errorId} className="flex items-center gap-1 text-[12px] text-urgent"><AlertCircle className="h-3 w-3" />{error}</p>}
    </div>
  );
});

// ─── Party Card Component ──────────────────────────────────

const PartyCard = memo(function PartyCard({
  title, icon: Icon, party, onChange, showTaxId, taxIdLabel, taxIdHint, nameMaxLen = 35, errors, path,
}: {
  /** The party's place in the form ("seller"); absent for parties the documents never fill. */
  path?: string;
  title: string; icon: React.ElementType; party: PartyFormData;
  onChange: (p: PartyFormData) => void; showTaxId?: boolean;
  taxIdLabel?: string; taxIdHint?: string; nameMaxLen?: number;
  errors?: Partial<Record<'name' | 'address1' | 'city' | 'country', string>>;
}) {
  const up = (field: keyof PartyFormData, val: string) => onChange({ ...party, [field]: val });
  const at = (part: keyof PartyFormData) => (path ? `${path}.${part}` : undefined);
  return (
    <Card className="rounded-none border-0 bg-transparent shadow-none">
      <CardHeader className="px-0 pb-3 pt-2">
        <div className="flex items-center gap-2">
          <div className="h-8 w-8 rounded-lg bg-muted flex items-center justify-center">
            <Icon className="h-4 w-4 text-muted-foreground" />
          </div>
          <CardTitle className="text-[14px] font-semibold">{title}</CardTitle>
        </div>
      </CardHeader>
      <CardContent className="space-y-3 px-0 pb-5">
        <TextField label="Company / Name" required path={at('name')} value={party.name} onChange={v => up('name', v)}
          maxLength={nameMaxLen} placeholder="Letters, numbers, spaces, dashes only"
          hint={`Max ${nameMaxLen} chars. No periods or special characters.`} error={errors?.name} />
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <TextField label="Address Line 1" required path={at('address1')} value={party.address1} onChange={v => up('address1', v)}
            maxLength={35} placeholder="Street address" hint="Max 35 characters" error={errors?.address1} />
          <TextField label="Address Line 2" path={at('address2')} value={party.address2} onChange={v => up('address2', v)}
            maxLength={35} placeholder="Suite, unit, floor" hint="Optional. Don't use a single period." />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <TextField label="City" required path={at('city')} value={party.city} onChange={v => up('city', v)}
            placeholder="City" maxLength={35} error={errors?.city} />
          <TextField label="State" path={at('state')} value={party.state} onChange={v => up('state', v)}
            placeholder="ST" maxLength={4} />
          <TextField label="Postal Code" path={at('zip')} value={party.zip} onChange={v => up('zip', v)}
            placeholder="00000" maxLength={10} />
          <PortSelectField label="Country" required path={at('country')} value={party.country} onChange={v => up('country', v)}
            options={ALL_COUNTRIES} placeholder="Search country…"
            searchPlaceholder="Country, ISO code, or alias…" emptyMessage="No country found." error={errors?.country} />
        </div>
      </CardContent>
    </Card>
  );
});

// ─── Progress Calculation ──────────────────────────────────

function calcProgress(form: ISFFormState): number {
  let filled = 0;
  let total = 0;
  const check = (v: string, weight = 1) => { total += weight; if (v.trim()) filled += weight; };
  // Filing
  check(form.masterBol, 2); check(form.houseBol, 2); check(form.bondType);
  // IOR
  check(form.importerName, 2); check(form.importerNumber, 2);
  // Consignee
  check(form.consigneeName, 2); check(form.consigneeNumber);
  check(form.consigneeAddress.address1); check(form.consigneeAddress.city); check(form.consigneeAddress.country);
  // Parties
  for (const p of [form.buyer, form.seller, form.shipToParty, form.manufacturer, form.consolidator, form.containerStuffingLocation]) {
    check(p.name, 2); check(p.address1); check(p.city); check(p.country);
  }
  // Transport
  check(form.scacCode, 2); check(form.vesselName, 2); check(form.voyageNumber);
  check(form.foreignPortOfUnlading); check(form.estimatedArrival, 2);
  // Cargo
  if (form.commodities.length > 0) {
    const c = form.commodities[0];
    check(c.htsCode, 2); check(c.description); check(c.countryOfOrigin, 2);
  }
  if (form.containers.length > 0) { check(form.containers[0].number); }
  return Math.round((filled / total) * 100);
}

// ─── Main Component ────────────────────────────────────────

export default function ShipmentWizard() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const isEdit = !!id;

  const { data: existing, isLoading: isLoadingFiling } = useFiling(id);
  // The org's CBP identity: decides whether filing under its own code is available.
  const { data: cbpData } = useQuery({ queryKey: ['org', 'cbp'], queryFn: () => organizationApi.cbpIdentity() });
  const cbpIdentity = cbpData?.cbp;
  const clientFilerReady = !!cbpIdentity?.filerCode && !!cbpIdentity?.serviceCenterApprovedAt;
  const createFiling = useCreateFiling();
  const createConsolidation = useCreateConsolidation();
  const updateFiling = useUpdateFiling();
  // Phase 8.2 autosave — only active in edit mode (where we have a filing
  // id to PATCH against). New-mode persistence stays explicit via the
  // submit button so the user knows when their first server-side row
  // appears.
  const autosave = useFilingAutosave(isEdit ? id : undefined);
  // Track whether the user has touched the form since hydration so we
  // don't fire an autosave PATCH from the initial useFiling load.
  const hydratedRef = useRef(false);
  // Tracks the filing id we've already hydrated from `existing`. Without
  // this, every autosave PATCH invalidates the `['filing', id]` query,
  // useFiling refetches, `existing` becomes a new object, the hydration
  // effect re-runs setForm with server data, the autosave effect sees a
  // form change and fires again → infinite Saving/Saved ping-pong.
  const hydratedIdRef = useRef<string | null>(null);
  /** The filing the form was filled from: for an amendment, the version CBP holds. */
  const baseRef = useRef<Filing | null>(null);
  /** The form exactly as loaded, before any edit. */
  const loadedRef = useRef<ISFFormState | null>(null);
  /** Fields the saved draft holds a value for: emptying one has to be saved as cleared. */
  const savedFieldsRef = useRef(new Set<string>());
  // `?amend=1` edits an ISF CBP has accepted. Nothing is saved while typing: the
  // stored filing stays the version CBP holds until CBP accepts the amendment.
  const amending = isEdit && searchParams.get('amend') === '1' && !!existing && existing.status !== 'draft' && existing.status !== 'rejected';
  const blocked = existing && isEdit ? editBlock(existing, amending) : null;
  const amendFiling = useAmendFiling();
  const [amendment, setAmendment] = useState<IsfAmendment | null>(null);
  const [amendOpen, setAmendOpen] = useState(false);
  const [rejectedUsed, setRejectedUsed] = useState(false);
  const approval = useSendApproval('filing', amending ? id : undefined, 'CORRECT', amendment?.edits);
  // A correction asked for or sent back is on the request, not on the ISF.
  const { data: asked } = useApprovalHistory(amending ? id : undefined);
  const proposal = lastWords(asked ?? []).find((r) => r.action === 'CORRECT' && r.proposed?.edits);
  const [savedRecentlyAt, setSavedRecentlyAt] = useState<number | null>(null);

  // Filing→Filing prefill chain. If `?fromFiling=<id>` is set on a NEW
  // wizard (not edit), we fetch that filing and hydrate the form from it,
  // blanking identity fields (BOL, voyage, containers, dates) so the user
  // must supply per-shipment values. Banner stays visible until cleared.
  const fromFilingId = searchParams.get('fromFiling') ?? undefined;
  const { data: sourceFiling } = useFiling(!isEdit ? fromFilingId : undefined);

  // Manifest→ISF prefill chain. If `?fromManifestQuery=<id>` is set on a
  // NEW wizard, we fetch that manifest query and pull the small set of
  // fields CC's response carries (mBOL, hBOL, carrier, port of unlading,
  // arrival date). Most ISF fields still need entry; the banner says so.
  const fromManifestQueryId = searchParams.get('fromManifestQuery') ?? undefined;
  const { data: sourceManifestQuery } = useManifestQuery(!isEdit ? fromManifestQueryId : undefined);

  const [sourceProvenance, setSourceProvenance] = useState<{
    kind: 'filing' | 'manifest';
    label: string;
    url: string;
    createdAt: string;
  } | null>(null);

  // Persist step in URL so browser back-button works (?step=0..N)
  const stepParam = parseInt(searchParams.get('step') ?? '0', 10);
  const step = Number.isNaN(stepParam) || stepParam < 0 ? 0 : stepParam;
  const setStep = (n: number) => {
    setErrors({});
    setSubmitError(null);
    setSearchParams(p => { p.set('step', String(n)); return p; }, { replace: true });
  };
  const [form, setForm] = useState<ISFFormState>(initialForm);
  const [errors, setErrors] = useState<Record<string, string>>({});
  /** Why saving or sending failed, shown beside the buttons rather than over them. */
  const [submitError, setSubmitError] = useState<string[] | null>(null);
  // Each refused step moves focus to its first field in error.
  const stepRef = useRef<HTMLDivElement>(null);
  const [refusals, setRefusals] = useState(0);
  useEffect(() => {
    if (refusals > 0) stepRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [refusals]);

  // Fill from documents (docs/specs/document-extraction.md). Offered on a new
  // filing and on a saved draft, to users the server has rolled it out to; with
  // the flag off nothing here renders and nothing is fetched.
  const { data: currentUser } = useCurrentUser();
  const docExtraction = !!currentUser?.features?.docExtraction;
  const canUseDocuments = docExtraction && (!isEdit || existing?.status === 'draft');
  // Closed, choosing documents, or looking again at a review (by its id).
  const [documentsOpen, setDocumentsOpen] = useState<false | 'choose' | { review: string }>(false);
  const [fromDocuments, setFromDocuments] = useState<(AppliedDocuments & { applied: number; kept: number }) | null>(null);
  // Dismissing the banner hides the banner. The link to the review stays: it is what attaches the files on save.
  const [documentsBannerHidden, setDocumentsBannerHidden] = useState(false);
  // A saved draft remembers the documents it was filled from: that review can be opened again after a reload.
  const filingReviews = useOpenExtractions(id, docExtraction && isEdit);
  const earlierReview = filingReviews.data?.extractions.find((e) => e.appliedAt);
  const reviewId = fromDocuments?.extractionId ?? earlierReview?.id;
  const review = useExtraction(docExtraction ? reviewId : undefined);
  const notes = useStableNotes(sourceNotes(review.data, fromDocuments?.decisions ?? review.data?.decisions, form));

  // Dynamic steps based on filing type
  const STEPS = form.filingType === 'ISF-5' ? STEPS_ISF5 : STEPS_ISF10;

  // Filing→Filing prefill: hydrate form from a source filing. Identity
  // fields are intentionally blanked (BOL, voyage, containers, dates) —
  // those must be unique per shipment, so we make the user fill them in.
  useEffect(() => {
    if (isEdit) return; // editing path uses the other useEffect below
    if (!sourceFiling) return;
    setForm({
      filingType: sourceFiling.filingType || 'ISF-10',
      // Identity fields blanked — user must supply per-shipment values.
      masterBol: '',
      houseBol: '',
      additionalHouseBills: [],
      consolidationMode: 'buyer',
      perHblOverrides: [{}],
      voyageNumber: '',
      estimatedDeparture: '',
  estimatedLading: '',
      estimatedArrival: '',
      // Carry over reusable bond + party info.
      bondType: sourceFiling.bondType || 'continuous',
      bondSuretyCode: sourceFiling.bondSuretyCode || '',
      bondReferenceNumber: '',
      billType: 'HOUSE',
      houseBillScac: sourceFiling.houseBillScac || '',
      isfFilerMode: sourceFiling.isfFilerMode || '',
      clientId: sourceFiling.clientId ?? null,
      importerName: sourceFiling.importerName || '',
      importerNumber: sourceFiling.importerNumber || '',
      consigneeName: sourceFiling.consigneeName || '',
      consigneeNumber: sourceFiling.consigneeNumber || '',
      consigneeAddress: parseParty(sourceFiling.consigneeAddress),
      buyer: parseParty(sourceFiling.buyer),
      seller: parseParty(sourceFiling.seller),
      shipToParty: parseParty(sourceFiling.shipToParty),
      manufacturer: parseParty(Array.isArray(sourceFiling.manufacturer) ? sourceFiling.manufacturer[0] : sourceFiling.manufacturer),
      additionalManufacturers: Array.isArray(sourceFiling.manufacturer) ? (sourceFiling.manufacturer as unknown[]).slice(1).map(parseParty) : [],
      consolidator: parseParty(sourceFiling.consolidator),
      containerStuffingLocation: parseParty(sourceFiling.containerStuffingLocation),
      scacCode: sourceFiling.scacCode || '',
      vesselName: sourceFiling.vesselName || '',
      foreignPortOfUnlading: sourceFiling.foreignPortOfUnlading || '',
      commodities: withManufacturers(toCommodityForms(sourceFiling.commodities, emptyCommodity), sourceFiling.manufacturer),
      // Containers blanked — different per shipment.
      containers: [emptyContainer()],
      isf5: sourceFiling.isf5Data ? {
        bookingPartyName: sourceFiling.isf5Data.bookingPartyName || '',
        bookingPartyTaxID: sourceFiling.isf5Data.bookingPartyTaxID || '',
        bookingPartyIdentifierCode: sourceFiling.isf5Data.bookingPartyIdentifierCode || '',
        bookingPartyAddress1: sourceFiling.isf5Data.bookingPartyAddress1 || '',
        bookingPartyAddress2: sourceFiling.isf5Data.bookingPartyAddress2 || '',
        bookingPartyCity: sourceFiling.isf5Data.bookingPartyCity || '',
        bookingPartyStateOrProvince: sourceFiling.isf5Data.bookingPartyStateOrProvince || '',
        bookingPartyPostalCode: sourceFiling.isf5Data.bookingPartyPostalCode || '',
        bookingPartyCountry: sourceFiling.isf5Data.bookingPartyCountry || '',
        ISFFilerName: sourceFiling.isf5Data.ISFFilerName || '',
        ISFFilerLastName: sourceFiling.isf5Data.ISFFilerLastName || '',
        ISFFilerIDCodeQualifier: sourceFiling.isf5Data.ISFFilerIDCodeQualifier || '24',
        ISFFilerNumber: sourceFiling.isf5Data.ISFFilerNumber || '',
        ISFShipmentTypeCode: sourceFiling.isf5Data.ISFShipmentTypeCode || '01',
        bondActivityCode: sourceFiling.isf5Data.bondActivityCode || '01',
        bondHolderID: sourceFiling.isf5Data.bondHolderID || '',
        USPortOfArrival: sourceFiling.isf5Data.USPortOfArrival || '',
      } : emptyISF5(),
    });
    setSourceProvenance({
      kind:      'filing',
      label:     sourceFiling.masterBol || sourceFiling.houseBol || sourceFiling.id.slice(0, 8).toUpperCase(),
      url:       `/shipments/${sourceFiling.id}`,
      createdAt: sourceFiling.createdAt,
    });
  }, [sourceFiling, isEdit]);

  // Manifest→ISF prefill: hydrate the BOL / carrier / port / arrival
  // fields. Everything else (importer, parties, bond, vessel, voyage,
  // commodities) stays empty — the banner copy is explicit about that.
  useEffect(() => {
    if (isEdit) return;
    const mq = (sourceManifestQuery as any)?.data ?? sourceManifestQuery;
    if (!mq) return;
    const resp = mq.response;
    const raw = resp?.data?.response;
    const item = Array.isArray(raw) ? raw[0] : raw;
    if (!item) return;

    const firstHouse = Array.isArray(item.houses) ? item.houses[0] : undefined;
    const masterBol: string = item.masterBOLNumber ?? resp?.data?.masterBOLNumber ?? item.awbNumber ?? '';
    const houseBol:  string = firstHouse?.hawbNumber ?? firstHouse?.awbNumber ?? '';
    const carrierCode: string = item.carrierCode ?? item.importingCarrierCode ?? '';
    const port: string = item.manifestedPortOfUnlading ?? firstHouse?.manifestedPort ?? item.actualPortOcean ?? '';
    // CC arrival dates are YYYYMMDD; the wizard form uses ISO YYYY-MM-DD.
    const arrivalRaw: string | undefined = item.scheduledArrivalDate ?? firstHouse?.scheduledArrivalDate ?? item.wr1DateOfArrival;
    const arrivalIso = arrivalRaw && /^\d{8}$/.test(arrivalRaw)
      ? `${arrivalRaw.slice(0, 4)}-${arrivalRaw.slice(4, 6)}-${arrivalRaw.slice(6, 8)}`
      : '';

    setForm(prev => ({
      ...prev,
      masterBol: prev.masterBol || masterBol,
      houseBol:  prev.houseBol  || houseBol,
      scacCode:  prev.scacCode  || carrierCode,
      foreignPortOfUnlading: prev.foreignPortOfUnlading || port,
      estimatedArrival: prev.estimatedArrival || arrivalIso,
    }));
    setSourceProvenance({
      kind:      'manifest',
      label:     mq.bolNumber || mq.id.slice(0, 8).toUpperCase(),
      url:       `/manifest-query?id=${mq.id}`,
      createdAt: mq.createdAt,
    });
  }, [sourceManifestQuery, isEdit]);

  // Populate form when editing. Runs ONCE per filing id — re-running on
  // every `existing` change would stomp the user's in-flight edits with
  // the server's pre-edit state every time the autosave PATCH invalidates
  // the cache (which is what created the Saving/Saved loop the user hit).
  useEffect(() => {
    if (!existing) return;
    if (hydratedIdRef.current === existing.id || blocked) return;
    const loaded = formFromFiling(existing);
    loadedRef.current = loaded;
    const held = payloadOf(loaded) as Record<string, unknown>;
    savedFieldsRef.current = new Set(CLEARABLE_FIELDS.filter((key) => held[key]));
    // A regular bill shows no house number, so one still stored goes with the first change.
    if (existing.houseBol) savedFieldsRef.current.add('houseBol');
    setForm(loaded);
    openedRecord(existing);
    baseRef.current = existing;
    // The autosave effect below turns this on once the loaded form is the one on
    // screen. It also runs in this same pass, still holding the empty form.
    hydratedRef.current = false;
    hydratedIdRef.current = existing.id;
  }, [existing, blocked]);

  // Autosave on form change (audit Phase 8.2). The hook debounces internally,
  // so this effect can fire on every keystroke without spamming the server.
  // Skip until hydration completes so we don't PATCH with the just-loaded
  // server state right after it lands.
  useEffect(() => {
    // Opening a draft is not an edit: what the form cannot show must not be rewritten.
    if (form === loadedRef.current) hydratedRef.current = true;
    if (!isEdit || !id || !hydratedRef.current || amending || form === loadedRef.current) return;
    autosave.save(draftChanges());
    // buildPayload is new on every render; listing it would cause infinite re-saves. We watch `form` only and trust the
    // hook's debounce + dedup to coalesce.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form, isEdit, id]);

  // Reset the "Saved" indicator a few seconds after a successful flush so
  // the user gets affirmation without it sticking on the screen forever.
  useEffect(() => {
    if (!autosave.isSaving && savedRecentlyAt) {
      const t = setTimeout(() => setSavedRecentlyAt(null), 2000);
      return () => clearTimeout(t);
    }
  }, [autosave.isSaving, savedRecentlyAt]);

  // Mark a successful save (transitions isSaving true → false).
  const prevSavingRef = useRef(false);
  useEffect(() => {
    if (prevSavingRef.current && !autosave.isSaving && !autosave.error) {
      setSavedRecentlyAt(Date.now());
    }
    prevSavingRef.current = autosave.isSaving;
  }, [autosave.isSaving, autosave.error]);

  // ─── Updaters ──────────────────────
  const set = useCallback(<K extends keyof ISFFormState>(field: K, value: ISFFormState[K]) => {
    setForm(prev => ({ ...prev, [field]: value }));
    setErrors(prev => { const n = { ...prev }; delete n[field]; return n; });
    // Reset step when filing type changes to avoid invalid step index
    if (field === 'filingType') setStep(0);
  }, []);

  const setParty = useCallback((field: keyof ISFFormState, party: PartyFormData) => {
    setForm(prev => ({ ...prev, [field]: party }));
    setErrors(prev => {
      const n = { ...prev };
      for (const part of ['name', 'address1', 'city', 'country'] as const) if (party[part].trim()) delete n[`${field}.${part}`];
      return n;
    });
  }, []);

  const setISF5 = useCallback((field: string, value: string) => {
    setForm(prev => ({ ...prev, isf5: { ...prev.isf5, [field]: value } }));
    setErrors(prev => { const n = { ...prev }; delete n[`isf5.${field}`]; return n; });
  }, []);

  const setCommodity = useCallback((idx: number, data: CommodityFormData) => {
    setForm(prev => {
      const arr = [...prev.commodities];
      arr[idx] = data;
      return { ...prev, commodities: arr };
    });
    setErrors(prev => {
      const n = { ...prev };
      if (data.htsCode.trim()) delete n[`commodities.${idx}.htsCode`];
      if (data.countryOfOrigin) delete n[`commodities.${idx}.countryOfOrigin`];
      return n;
    });
  }, []);

  const setContainer = useCallback((idx: number, data: ContainerFormData) => {
    setForm(prev => {
      const arr = [...prev.containers];
      arr[idx] = data;
      return { ...prev, containers: arr };
    });
  }, []);

  const addCommodity = useCallback(() => setForm(p => ({ ...p, commodities: [...p.commodities, emptyCommodity()] })), []);
  const removeCommodity = useCallback((i: number) => setForm(p => ({ ...p, commodities: p.commodities.filter((_, idx) => idx !== i) })), []);
  const addContainer = useCallback(() => setForm(p => ({ ...p, containers: [...p.containers, emptyContainer()] })), []);
  const removeContainer = useCallback((i: number) => setForm(p => ({ ...p, containers: p.containers.filter((_, idx) => idx !== i) })), []);

  // ─── Per-HBL commodity overrides (consolidation mode) ──
  // hblIdx 0 = primary `houseBol`, 1..N = additionalHouseBills[i-1].
  // setHblCommodities replaces the whole array on a given HBL; passing
  // undefined removes the override so the HBL inherits the shared list.
  const setHblCommodities = useCallback((hblIdx: number, next: CommodityFormData[] | undefined) => {
    setForm(prev => {
      const overrides = [...prev.perHblOverrides];
      while (overrides.length <= hblIdx) overrides.push({});
      overrides[hblIdx] = { ...overrides[hblIdx], commodities: next };
      return { ...prev, perHblOverrides: overrides };
    });
  }, []);

  // Generic per-HBL field setter — works for any key on the override entry.
  // Passing undefined clears the override (the HBL inherits the shared value).
  const setHblField = useCallback(<K extends keyof ISFFormState['perHblOverrides'][number]>(
    hblIdx: number,
    field: K,
    value: ISFFormState['perHblOverrides'][number][K] | undefined,
  ) => {
    setForm(prev => {
      const overrides = [...prev.perHblOverrides];
      while (overrides.length <= hblIdx) overrides.push({});
      overrides[hblIdx] = { ...overrides[hblIdx], [field]: value };
      return { ...prev, perHblOverrides: overrides };
    });
  }, []);

  const progress = useMemo(() => calcProgress(form), [form]);
  const isSaving = createFiling.isPending || createConsolidation.isPending || updateFiling.isPending;

  // ─── Validation per step ───────────
  /** Which per-house-bill tab is open on Trade Parties; jumps to the first one with an error. */
  const [partyHblTab, setPartyHblTab] = useState('hbl-0');

  const stepErrors = useCallback((s: number): Record<string, string> => {
    const e: Record<string, string> = {};
    const stepId = STEPS[s]?.id;

    if (stepId === 'filing') {
      if (!form.masterBol.trim()) e.masterBol = 'Master BOL is required';
      // House BOL is only required for ISF-10; ISF-5 derives it from the master BOL
      if (form.filingType === 'ISF-10' && form.billType === 'HOUSE') {
        if (!form.houseBol.trim()) e.houseBol = 'House BOL is required for a house bill (or choose "Regular bill")';
        else if (billTypeOf(form) === 'REGULAR')
          e.houseBol = 'The house BOL cannot be the same as the master BOL; choose "Regular bill" instead';
        if (form.houseBillScac.trim() && !/^[A-Z]{2,4}$/i.test(form.houseBillScac.trim()))
          e.houseBillScac = 'SCAC is 2 to 4 letters';
      }
      // A single-transaction ISF bond needs its surety and bond reference (ISF-19 Note 7).
      if (form.bondType === 'single') {
        if (!/^[A-Z0-9]{3}$/i.test(form.bondSuretyCode.trim())) e.bondSuretyCode = 'Surety code is 3 characters';
        if (!form.bondReferenceNumber.trim()) e.bondReferenceNumber = 'Bond reference number is required';
      }

      // Consolidation mode: validate each extra HBL + reject in-list dupes.
      // The primary houseBol is included in the seen-set so users can't enter
      // the same number in both the main field and an "additional" row.
      if (form.additionalHouseBills.length > 0) {
        const seen = new Set<string>();
        if (form.houseBol.trim()) seen.add(form.houseBol.trim().toUpperCase());
        form.additionalHouseBills.forEach((hbl, idx) => {
          const trimmed = hbl.trim();
          if (!trimmed) {
            e[`additionalHouseBills.${idx}`] = 'House BOL cannot be empty';
            return;
          }
          const key = trimmed.toUpperCase();
          if (seen.has(key)) {
            e[`additionalHouseBills.${idx}`] = 'Duplicate house BOL — each must be unique';
            return;
          }
          seen.add(key);
        });
      }
    }

    // ISF-10: IOR & Consignee step
    if (stepId === 'importer') {
      if (!form.importerName.trim()) e.importerName = 'Importer name is required';
      if (!form.importerNumber.trim()) e.importerNumber = 'IOR number is required';
      else if (!isImporterIdentifier(form.importerNumber))
        e.importerNumber = 'Use an EIN (XX-XXXXXXXXX), CBP-assigned number (YYDDPP-NNNNN) or SSN (NNN-NN-NNNN)';
      if (!form.consigneeName.trim()) e.consigneeName = 'Consignee name is required';
      // CBP needs the consignee number even when it is the importer's (ISF-28).
      if (!form.consigneeNumber.trim()) e.consigneeNumber = 'Consignee number is required (repeat the IOR number if it is the same)';
      else if (!isImporterIdentifier(form.consigneeNumber))
        e.consigneeNumber = 'Use an EIN (XX-XXXXXXXXX), CBP-assigned number (YYDDPP-NNNNN) or SSN (NNN-NN-NNNN)';
      // Shared by every house bill that does not bring its own.
      const everyBillHasOwn = !isEdit && form.additionalHouseBills.length > 0 && form.consolidationMode === 'lcl'
        && [form.houseBol, ...form.additionalHouseBills].every((_, i) => !!form.perHblOverrides[i]?.consigneeAddress?.address1.trim());
      if (!everyBillHasOwn) partyFieldErrors('consigneeAddress', { ...form.consigneeAddress, name: form.consigneeName || '-' }, e);
    }

    // ISF-5: Filer & Booking Party step
    if (stepId === 'filer') {
      if (!form.isf5.ISFFilerName.trim()) e['isf5.ISFFilerName'] = 'ISF Filer name is required';
      if (!form.isf5.ISFFilerNumber.trim()) e['isf5.ISFFilerNumber'] = 'ISF Filer EIN is required (XX-XXXXXXXXX)';
      else if (!/^\d{2}-[A-Z0-9]{7,9}$/i.test(form.isf5.ISFFilerNumber.trim()))
        e['isf5.ISFFilerNumber'] = 'Format: XX-XXXXXXXXX (e.g., 20-493538700)';
      if (!form.isf5.bookingPartyName.trim()) e['isf5.bookingPartyName'] = 'Booking Party name is required';
      if (!form.isf5.bookingPartyAddress1.trim()) e['isf5.bookingPartyAddress1'] = 'Booking Party street address is required';
      if (!form.isf5.bookingPartyCity.trim()) e['isf5.bookingPartyCity'] = 'Booking Party city is required';
      if (!form.isf5.bookingPartyCountry) e['isf5.bookingPartyCountry'] = 'Booking Party country is required';
      if (!form.estimatedArrival) e.estimatedArrival = 'Estimated arrival is required';
    }

    // ISF-10: Transport step
    if (stepId === 'transport') {
      if (!form.scacCode.trim()) e.scacCode = 'SCAC code is required';
      else if (!/^[A-Z]{4}$/i.test(form.scacCode.trim()))
        e.scacCode = 'Must be exactly 4 letters (e.g., MAEU)';
      if (!form.vesselName.trim()) e.vesselName = 'Vessel name is required';
      if (!form.foreignPortOfUnlading) e.foreignPortOfUnlading = 'US port of arrival is required';
      if (!form.estimatedArrival) e.estimatedArrival = 'Estimated arrival is required';
    }

    // Cargo step (same id for both ISF-10 and ISF-5)
    if (stepId === 'cargo') {
      if (form.commodities.length === 0) e['commodities.0.htsCode'] = 'At least one commodity required';
      form.commodities.forEach((c, i) => {
        if (!c.htsCode.trim()) e[`commodities.${i}.htsCode`] = 'HTS code required';
        else {
          const digits = c.htsCode.replace(/[\.\-\s]/g, '');
          if (digits.length < 6) e[`commodities.${i}.htsCode`] = 'Must be at least 6 digits';
        }
        if (!c.countryOfOrigin) e[`commodities.${i}.countryOfOrigin`] = 'Country of origin required';
      });
      if (form.filingType === 'ISF-10') {
        Object.assign(e, manufacturerLineErrors(form.commodities, [form.manufacturer, ...form.additionalManufacturers].map((m) => m.name)));
      }
    }

    // ISF-5 parties step: Ship-To & Manufacturer
    // ISF-10: every trade party needs a name, street, city and country (SF30/35/36,
    // ISF-28..35); the native mapper refuses to file without them.
    if (stepId === 'parties' && form.filingType === 'ISF-10') {
      const isConsolidation = !isEdit && form.additionalHouseBills.length > 0;
      Object.assign(e, tradePartyErrors({
        ...form,
        consolidationMode: isConsolidation ? form.consolidationMode : null,
        houseBillCount: isConsolidation ? 1 + form.additionalHouseBills.length : 0,
      }));
    }

    if (stepId === 'parties' && form.filingType === 'ISF-5') {
      partyFieldErrors('shipToParty', form.shipToParty, e);
      partyFieldErrors('manufacturer', form.manufacturer, e);
    }

    return e;
  }, [form, STEPS, isEdit]);

  const validateStep = useCallback((s: number): boolean => {
    const e = stepErrors(s);
    setErrors(e);
    const firstHbl = Object.keys(e).map((k) => /^perHbl\.(\d+)\./.exec(k)?.[1]).find(Boolean);
    if (firstHbl !== undefined && !Object.keys(e).some((k) => !k.startsWith('perHbl.'))) setPartyHblTab(`hbl-${firstHbl}`);
    if (Object.keys(e).length > 0) setRefusals((n) => n + 1);
    return Object.keys(e).length === 0;
  }, [stepErrors]);

  const goNext = useCallback(() => {
    if (step < STEPS.length - 1 && validateStep(step)) setStep(step + 1);
  }, [step, validateStep, STEPS]);

  const goBack = useCallback(() => { if (step > 0) setStep(step - 1); }, [step]);

  const partyErrors = (key: string) => ({
    name: errors[`${key}.name`], address1: errors[`${key}.address1`],
    city: errors[`${key}.city`], country: errors[`${key}.country`],
  });

  // Lifted out of buildPayload so the consolidation perHbl builder can
  // reuse it. Returns undefined for empty (name-less) parties.
  const partyObj = useCallback((p: PartyFormData): PartyInfo | undefined => {
    if (!p.name.trim()) return undefined;
    return {
      name: p.name, address1: p.address1 || undefined, address2: p.address2 || undefined,
      city: p.city || undefined, state: p.state || undefined, zip: p.zip || undefined, country: p.country || undefined,
    } as PartyInfo;
  }, []);

  // ─── Build payload ─────────────────
  /**
   * Manufacturers for the payload. With more than one, each carries the HTS
   * lines it produced (items), which the native mapper files as its own MF
   * group (audit UFF-M2); with one, it covers every line.
   */
  const buildManufacturers = (form: ISFFormState) => {
    if (!form.manufacturer.name.trim()) return undefined;
    const all = [form.manufacturer, ...(form.filingType === 'ISF-10' ? form.additionalManufacturers : [])];
    if (all.length === 1) return [partyObj(form.manufacturer)];
    return all.map((m, idx) => ({
      ...partyObj(m),
      items: form.commodities
        .filter((c) => c.htsCode.trim() && c.manufacturerIndex === idx)
        .map((c) => ({ htsCode: c.htsCode.replace(/[\.\-\s]/g, ''), countryOfOrigin: c.countryOfOrigin })),
    }));
  };

  const payloadOf = (form: ISFFormState) => {
    const commodities: CommodityInfo[] = form.commodities
      .filter(c => c.htsCode.trim())
      .map(c => ({
        // Store the FULL HTS as the user entered it (digits only — strip
        // dots/dashes/spaces). CC needs the 6-digit form, but that
        // truncation happens at the CC mapper, not here — so the full
        // 10-digit code is preserved in our DB and is available for the
        // duty calculator's filing-prefill flow.
        htsCode: c.htsCode.replace(/[\.\-\s]/g, ''),
        manufacturerIndex: form.additionalManufacturers.length > 0 ? c.manufacturerIndex : undefined,
        description: c.description || undefined,
        countryOfOrigin: c.countryOfOrigin,
        quantity: c.quantity ? Number(c.quantity) : undefined,
        quantityUOM: c.quantityUOM || undefined,
        weight: c.weight ? { value: Number(c.weight), unit: c.weightUOM || 'K' } : undefined,
      } as any));
    const containers: ContainerInfo[] = form.containers
      .filter(c => c.number.trim())
      .map(c => ({ number: c.number, type: c.type || 'CN' }));

    return {
      filingType: form.filingType,
      masterBol: form.masterBol || undefined,
      houseBol: form.filingType === 'ISF-10' && form.billType === 'REGULAR' ? undefined : form.houseBol || undefined,
      houseBillScac: form.billType === 'HOUSE' && form.houseBillScac.trim() ? form.houseBillScac.trim().toUpperCase() : undefined,
      bondType: form.bondType || undefined,
      bondSuretyCode: form.bondType === 'single' ? form.bondSuretyCode.trim().toUpperCase() || undefined : undefined,
      bondReferenceNumber: form.bondType === 'single' ? form.bondReferenceNumber.trim() || undefined : undefined,
      isfFilerMode: form.isfFilerMode || null,
      clientId: form.clientId ?? undefined,
      importerName: form.importerName || undefined,
      importerNumber: form.importerNumber || undefined,
      consigneeName: form.consigneeName || undefined,
      consigneeNumber: form.consigneeNumber || undefined,
      consigneeAddress: form.consigneeAddress.address1.trim() || (form.consigneeName.trim() && Object.values(form.consigneeAddress).some((v) => v.trim())) ? {
        name: form.consigneeName || undefined,
        address1: form.consigneeAddress.address1 || undefined,
        address2: form.consigneeAddress.address2 || undefined,
        city: form.consigneeAddress.city || undefined,
        state: form.consigneeAddress.state || undefined,
        zip: form.consigneeAddress.zip || undefined,
        country: form.consigneeAddress.country || undefined,
      } as PartyInfo : undefined,
      buyer: partyObj(form.buyer),
      seller: partyObj(form.seller),
      shipToParty: partyObj(form.shipToParty),
      manufacturer: buildManufacturers(form),
      consolidator: partyObj(form.consolidator),
      containerStuffingLocation: partyObj(form.containerStuffingLocation),
      scacCode: form.scacCode || undefined,
      vesselName: form.vesselName || undefined,
      voyageNumber: form.voyageNumber || undefined,
      foreignPortOfUnlading: form.foreignPortOfUnlading || undefined,
      estimatedDeparture: form.estimatedDeparture || undefined,
      estimatedLading: form.estimatedLading || undefined,
      estimatedArrival: form.estimatedArrival || undefined,
      commodities,
      containers,
      // Include ISF-5 specific data when applicable
      ...(form.filingType === 'ISF-5' ? {
        isf5Data: {
          bookingPartyName: form.isf5.bookingPartyName || undefined,
          bookingPartyTaxID: form.isf5.bookingPartyTaxID || undefined,
          bookingPartyIdentifierCode: form.isf5.bookingPartyIdentifierCode || undefined,
          bookingPartyAddress1: form.isf5.bookingPartyAddress1 || undefined,
          bookingPartyAddress2: form.isf5.bookingPartyAddress2 || undefined,
          bookingPartyCity: form.isf5.bookingPartyCity || undefined,
          bookingPartyStateOrProvince: form.isf5.bookingPartyStateOrProvince || undefined,
          bookingPartyPostalCode: form.isf5.bookingPartyPostalCode || undefined,
          bookingPartyCountry: form.isf5.bookingPartyCountry || undefined,
          ISFFilerName: form.isf5.ISFFilerName || undefined,
          ISFFilerLastName: form.isf5.ISFFilerLastName || form.isf5.ISFFilerName || undefined,
          ISFFilerIDCodeQualifier: form.isf5.ISFFilerIDCodeQualifier || '24',
          ISFFilerNumber: form.isf5.ISFFilerNumber || undefined,
          ISFShipmentTypeCode: form.isf5.ISFShipmentTypeCode || '01',
          bondActivityCode: form.isf5.bondActivityCode || '01',
          bondHolderID: form.isf5.bondHolderID || form.isf5.ISFFilerNumber || undefined,
          USPortOfArrival: form.isf5.USPortOfArrival || form.foreignPortOfUnlading || undefined,
        },
        // For ISF-5, store filer info also in importerName/Number for fallback
        importerName: form.isf5.ISFFilerName || form.importerName || undefined,
        importerNumber: form.isf5.ISFFilerNumber || form.importerNumber || undefined,
      } : {}),
    };
  };
  const buildPayload = () => payloadOf(form);
  /** The payload for a saved draft, where a field that is now empty is sent as null: left out, it would keep its old value. */
  const draftChanges = () => {
    const data: Record<string, unknown> = buildPayload();
    for (const key of CLEARABLE_FIELDS) {
      if (data[key]) savedFieldsRef.current.add(key);
      else if (savedFieldsRef.current.has(key)) data[key] = null;
    }
    return data;
  };

  /**
   * The filing now exists: the documents it was filled from become its
   * attachments, with the record of what was decided. The filing is already
   * saved, so a failure here is reported and nothing else.
   */
  const attachDocuments = async (filingId: string) => {
    if (!fromDocuments) return;
    try {
      await extractionsApi.decide(fromDocuments.extractionId, fromDocuments.decisions, filingId);
    } catch {
      toast.message('The filing was saved, but the documents you read could not be attached to it. You can upload them on the filing page.', { duration: 8000 });
    }
  };

  /** Every step has to hold, then what changed is shown before anything is sent. */
  const reviewAmendment = () => {
    const bad = STEPS.findIndex((_, i) => Object.keys(stepErrors(i)).length > 0);
    if (bad >= 0) {
      setStep(bad);
      validateStep(bad);
      return;
    }
    const base = baseRef.current!;
    const was: Record<string, unknown> = payloadOf(formFromFiling(base));
    const now = buildPayload();
    // A regular bill stored as both master and house shows as one number. Once the bill
    // changes, the stored house number has to go too, or CBP would still get the old bill.
    if (base.houseBol && (now.houseBol || now.masterBol !== was.masterBol || now.scacCode !== was.scacCode)) was.houseBol = base.houseBol;
    const next = isfAmendment(was, now, base.isf5Data);
    if (next.blocked.length > 0) {
      setSubmitError([`An amendment cannot remove these: ${next.blocked.join(', ')}. Enter a value for each.`]);
    } else if (next.changes.length === 0) {
      setSubmitError(['Nothing has changed, so there is nothing to send.']);
    } else {
      setSubmitError(null);
      setAmendment(next);
      approval.start();
      setAmendOpen(true);
    }
  };

  const sendAmendment = async () => {
    if (!id || !amendment) return;
    try {
      await amendFiling.mutateAsync({ id, data: amendment.edits, sendAs: approval.sendAs });
      toast.success("Amendment sent to CBP. It takes effect when CBP accepts it.");
      navigate(`/shipments/${id}`);
    } catch (err: any) {
      const about = approval.answered(err);
      if (about === 'done') navigate(`/shipments/${id}`);
      if (about) return;
      const body = err?.body;
      const issues = Array.isArray(body?.issues) ? body.issues.map((i: { field: string; message: string }) => `${i.field}: ${i.message}`)
        : Object.entries((body?.details?.fieldErrors ?? {}) as Record<string, string[]>).map(([field, msgs]) => `${field}: ${msgs.join('; ')}`);
      setSubmitError([body?.error || 'The amendment was not sent. Your changes are still here.', ...issues]);
      setAmendOpen(false);
    }
  };

  const handleSubmit = async () => {
    setSubmitError(null);
    const payload = buildPayload();
    try {
      if (isEdit && id) {
        await updateFiling.mutateAsync({ id, data: draftChanges() });
        toast.success('Filing updated successfully!');
        navigate(`/shipments/${id}`);
      } else if (form.additionalHouseBills.length > 0) {
        // Consolidation: 1 MBL + N HBLs → N drafts, each billed separately at submit.
        // The primary HBL becomes filing #1; each additional HBL becomes its own filing.
        const houseBills = [
          form.houseBol.trim(),
          ...form.additionalHouseBills.map((h) => h.trim()).filter(Boolean),
        ];

        // Build perHbl payload from local overrides. Every override field is
        // optional — missing entries inherit shared. Commodities go through
        // the same coercion used by the shared payload; party objects go
        // through partyObj which strips empty rows.
        const coerceParty = (p?: PartyFormData) =>
          p && p.name.trim() ? partyObj(p) : undefined;
        const perHblBuilt = form.perHblOverrides.map((o) => {
          const entry: Record<string, any> = {};
          if (o.importerName?.trim())    entry.importerName    = o.importerName.trim();
          if (o.importerNumber?.trim())  entry.importerNumber  = o.importerNumber.trim();
          if (o.consigneeName?.trim())   entry.consigneeName   = o.consigneeName.trim();
          if (o.consigneeNumber?.trim()) entry.consigneeNumber = o.consigneeNumber.trim();
          const consAddr = coerceParty(o.consigneeAddress);
          if (consAddr) entry.consigneeAddress = consAddr;
          const buyer = coerceParty(o.buyer);
          if (buyer) entry.buyer = buyer;
          const seller = coerceParty(o.seller);
          if (seller) entry.seller = seller;
          const ship = coerceParty(o.shipToParty);
          if (ship) entry.shipToParty = ship;
          const mfg = coerceParty(o.manufacturer);
          if (mfg) entry.manufacturer = mfg;
          if (o.commodities && o.commodities.length > 0) {
            entry.commodities = o.commodities
              .filter(c => c.htsCode.trim() && c.countryOfOrigin.trim())
              .map(c => ({
                htsCode: c.htsCode.replace(/[\.\-\s]/g, ''),
                manufacturerIndex: form.additionalManufacturers.length > 0 ? c.manufacturerIndex : undefined,
                description: c.description || undefined,
                countryOfOrigin: c.countryOfOrigin,
                quantity: c.quantity ? Number(c.quantity) : undefined,
                quantityUOM: c.quantityUOM || undefined,
                weight: c.weight ? { value: Number(c.weight), unit: c.weightUOM || 'K' } : undefined,
              }));
          }
          return entry;
        });
        // Trim trailing no-op entries so we don't send a longer array than needed.
        while (perHblBuilt.length > 0 && Object.keys(perHblBuilt[perHblBuilt.length - 1]).length === 0) {
          perHblBuilt.pop();
        }

        // Strip the single houseBol from the payload — the server expects the
        // explicit `houseBills` list on the consolidation endpoint.
        const { houseBol: _stripped, ...sharedPayload } = payload;
        const result = await createConsolidation.mutateAsync({
          ...sharedPayload,
          houseBills,
          consolidationMode: form.consolidationMode,
          ...(perHblBuilt.length > 0 ? { perHbl: perHblBuilt } : {}),
        });
        const overrideCount = perHblBuilt.filter((o) => Object.keys(o).length > 0).length;
        const modeLabel = form.consolidationMode === 'lcl' ? 'LCL' : 'buyer';
        toast.success(
          overrideCount > 0
            ? `${modeLabel} consolidation created — ${result.count} ISF drafts (${overrideCount} with per-HBL overrides). Each will count as 1 filing when submitted.`
            : `${modeLabel} consolidation created — ${result.count} ISF drafts (one per house bill). Each will count as 1 filing when submitted.`,
          { duration: 6500 },
        );
        // The documents describe the primary house bill, so they go with the first filing.
        await attachDocuments(result.filings[0].id);
        navigate(`/shipments/${result.filings[0].id}`);
      } else {
        const created = await createFiling.mutateAsync(payload);
        toast.success('ISF filing created! You can now review and submit it to CBP.', { duration: 5000 });
        await attachDocuments(created.id);
        navigate(`/shipments/${created.id}`);
      }
    } catch (err: any) {
      const body = err.body;
      if (body?.validationErrors) {
        setSubmitError(['The filing was not saved.', ...body.validationErrors.map((e: any) => e.message)]);
      } else if (body?.details) {
        // Zod flatten shape: { formErrors: string[], fieldErrors: Record<string, string[]> }.
        // Render human-readable lines, never raw JSON.
        const fieldErrors: Record<string, string[]> = body.details.fieldErrors ?? {};
        const lines = [
          ...((body.details.formErrors ?? []) as string[]),
          ...Object.entries(fieldErrors).map(([field, msgs]) => `${field}: ${msgs.join('; ')}`),
        ];
        setSubmitError(['The filing was not saved.', ...lines]);
      } else {
        setSubmitError([body?.error || 'The filing was not saved. Try again.']);
      }
    }
  };

  // ─── Loading State ─────────────────
  if (isEdit && isLoadingFiling) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-10 w-64" /><Skeleton className="h-2 w-full" />
        <div className="grid grid-cols-3 gap-4"><Skeleton className="h-40" /><Skeleton className="h-40" /><Skeleton className="h-40" /></div>
      </div>
    );
  }

  if (existing && blocked && hydratedIdRef.current !== existing.id) {
    return (
      <div className="mx-auto max-w-[1200px] py-16 text-center">
        <p className="text-[14px] font-medium">{blocked}</p>
        <div className="mt-4 flex justify-center gap-2">
          <Button variant="outline" size="sm" asChild><Link to={`/shipments/${existing.id}`}>Back to the shipment</Link></Button>
          {canAmend(existing) && <Button size="sm" onClick={() => setSearchParams({ amend: '1' }, { replace: true })}>Amend</Button>}
        </div>
      </div>
    );
  }

  // ─── Step Renderers ────────────────

  const renderFilingInfo = () => (
    <div className="space-y-6">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {amending ? (
          <div>
            <p className="text-[13px] font-medium">Filing type and filer</p>
            <p className="mt-1.5 text-sm">{form.filingType}, filed under {existing?.isfFilerCode ?? 'the same filer code'}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">An amendment keeps both.</p>
          </div>
        ) : (
          <SelectField label="Filing Type" required value={form.filingType}
            onChange={v => set('filingType', v as 'ISF-10' | 'ISF-5')}
            options={[{ value: 'ISF-10', label: 'ISF-10 — Importer Security Filing (10+2)' }, { value: 'ISF-5', label: 'ISF-5 — Carrier Security Filing' }]}
            hint="ISF-10 is required for most ocean shipments to the US" />
        )}
        <SelectField label="Bond Type" required value={form.bondType}
          onChange={v => set('bondType', v)} options={BOND_TYPES}
          hint="Continuous bond (type 8) covers multiple shipments; Single transaction (type 9) for one-time" />
      </div>
      {form.filingType === 'ISF-10' && form.bondType === 'single' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <TextField label="Surety Code" required value={form.bondSuretyCode}
            onChange={v => set('bondSuretyCode', v.toUpperCase())} placeholder="e.g., 891"
            hint="3-character CBP surety code of the single-transaction bond" error={errors.bondSuretyCode} maxLength={3} />
          <TextField label="Bond Reference Number" required value={form.bondReferenceNumber}
            onChange={v => set('bondReferenceNumber', v)} placeholder="e.g., AB12345678"
            hint="Reference number of the single-transaction bond" error={errors.bondReferenceNumber} maxLength={35} />
        </div>
      )}
      {form.filingType === 'ISF-10' && !amending && (
        <div className="space-y-2">
          <Label className="text-sm font-medium">Who files this ISF with CBP?</Label>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {([
              { value: 'SIGMA', title: `MyCargoLens files as ISF filer (${cbpIdentity?.sigmaFilerCode ?? 'S7P'})`, desc: 'No filer code of your own needed.', disabled: false },
              {
                value: 'CLIENT',
                title: `We file under our own code${cbpIdentity?.filerCode ? ` (${cbpIdentity.filerCode})` : ''}`,
                desc: clientFilerReady ? 'Through our approved service-center queue.' : 'Available once your filer code is set up and CBP approves our queue.',
                disabled: !clientFilerReady,
              },
            ] as const).map((opt) => {
              const effective = form.isfFilerMode || cbpIdentity?.isfFilerModeDefault || 'SIGMA';
              const selected = effective === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  disabled={opt.disabled}
                  aria-pressed={selected}
                  onClick={() => set('isfFilerMode', opt.value)}
                  className={cn(
                    'rounded-lg border p-3 text-left transition-colors',
                    selected ? 'border-primary bg-primary/5 ring-1 ring-primary' : 'hover:bg-muted/50',
                    opt.disabled && 'cursor-not-allowed opacity-60 hover:bg-transparent',
                  )}
                >
                  <div className="text-sm font-medium">{opt.title}</div>
                  <div className="mt-0.5 text-xs text-muted-foreground">{opt.desc}</div>
                </button>
              );
            })}
          </div>
          {!form.isfFilerMode && (
            <p className="text-xs text-muted-foreground">Using your organization&apos;s default. You can change it in Settings, CBP identity.</p>
          )}
        </div>
      )}
      <Separator />
      <div>
        <h3 className="text-sm font-semibold mb-3 flex items-center gap-2">
          <FileText className="h-4 w-4 text-primary" /> Bills of Lading
        </h3>
        {form.filingType === 'ISF-10' && (
          <div className="mb-4 max-w-md">
            <SelectField label="Bill type" required value={form.billType}
              onChange={v => set('billType', v as 'HOUSE' | 'REGULAR')}
              options={[
                { value: 'HOUSE', label: 'House bill (issued by a forwarder / NVOCC)' },
                { value: 'REGULAR', label: 'Regular bill (straight master bill, no house bill)' },
              ]}
              hint="CBP files a house bill as BM and a regular bill as OB" />
          </div>
        )}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <TextField label="Master Bill of Lading" path="masterBol" required value={form.masterBol}
            onChange={v => set('masterBol', v)} placeholder="e.g., MAEU1234567890"
            hint="Master BOL issued by the ocean carrier" error={errors.masterBol} maxLength={50} />
          {(form.filingType === 'ISF-5' || form.billType === 'HOUSE') && (
            <TextField label="House Bill of Lading" path="houseBol" required={form.filingType === 'ISF-10'} value={form.houseBol}
              onChange={v => set('houseBol', v)} placeholder="e.g., HCLA12345678"
              hint={form.filingType === 'ISF-5' ? 'Optional for ISF-5 — will be auto-derived from Master BOL if left blank.' : 'House BOL from your freight forwarder.'}
              error={errors.houseBol} maxLength={50} />
          )}
          {form.filingType === 'ISF-10' && form.billType === 'HOUSE' && (
            <TextField label="House bill issuer SCAC" path="houseBillScac" value={form.houseBillScac}
              onChange={v => set('houseBillScac', v.toUpperCase())} placeholder="e.g., NVOC"
              hint="SCAC of the forwarder that issued the house bill. Leave blank if the house bill number already starts with it (e.g. HLCU1234567890) or if the carrier issued it." error={errors.houseBillScac} maxLength={4} />
          )}
        </div>

        <SameBillNotice
          masterBol={form.masterBol}
          houseBol={form.filingType === 'ISF-10' && form.billType === 'REGULAR' ? '' : form.houseBol}
          excludeId={isEdit ? id : undefined}
        />

        {/* Multi-HBL consolidation editor. Hidden in edit mode (per-filing) and
            for ISF-5 (single-bill flow). When the user adds one or more extra
            HBLs we POST to /api/v1/filings/consolidation on save and create N
            sibling drafts — each will consume its own plan slot at /submit. */}
        {!isEdit && form.filingType === 'ISF-10' && (
          <div className="mt-4 space-y-2">
            {form.additionalHouseBills.map((hbl, idx) => (
              <div key={idx} className="flex items-end gap-2">
                <div className="flex-1">
                  <TextField
                    label={idx === 0 ? 'Additional House Bills (same Master BOL)' : ''}
                    value={hbl}
                    onChange={(v) =>
                      setForm((prev) => {
                        const next = [...prev.additionalHouseBills];
                        next[idx] = v;
                        return { ...prev, additionalHouseBills: next };
                      })
                    }
                    placeholder="e.g., HCLA12345679"
                    hint={idx === 0
                      ? 'Each extra house bill becomes its own ISF filing (CBP requires one ISF per house bill). Each filing counts separately toward your plan.'
                      : undefined}
                    error={errors[`additionalHouseBills.${idx}`]}
                    maxLength={50}
                  />
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="text-muted-foreground hover:text-destructive shrink-0"
                  onClick={() =>
                    setForm((prev) => ({
                      ...prev,
                      additionalHouseBills: prev.additionalHouseBills.filter((_, i) => i !== idx),
                      // perHblOverrides[0] = primary HBL, so the i-th additional
                      // maps to perHblOverrides[i+1]. Drop that slot.
                      perHblOverrides: prev.perHblOverrides.filter((_, i) => i !== idx + 1),
                    }))
                  }
                  aria-label={`Remove house bill ${idx + 2}`}
                >
                  <X className="h-4 w-4" />
                </Button>
              </div>
            ))}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="gap-1.5 h-auto min-h-9 max-w-full whitespace-normal text-left"
              onClick={() =>
                setForm((prev) => ({
                  ...prev,
                  additionalHouseBills: [...prev.additionalHouseBills, ''],
                  perHblOverrides: [...prev.perHblOverrides, {}],
                }))
              }
              disabled={form.additionalHouseBills.length >= 49}
            >
              <Plus className="h-3.5 w-3.5" />
              Add another house bill under this Master BOL
            </Button>
            {form.additionalHouseBills.length > 0 && (
              <p className="text-xs text-muted-foreground">
                This shipment will create{' '}
                <span className="font-semibold text-foreground">
                  {1 + form.additionalHouseBills.length} ISF filings
                </span>{' '}
                — one per house bill, all sharing this Master BOL.
              </p>
            )}

            {/* Consolidation type — only meaningful when there are 2+ HBLs.
                Picks the right shared/per-HBL field layout for later steps
                (buyer = one importer + N suppliers; LCL = N independent
                importers each with their own buyer + supplier). */}
            {form.additionalHouseBills.length > 0 && (
              <div className="rounded-md border border-border/60 bg-muted/30 p-3 mt-2 space-y-2">
                <p className="text-xs font-semibold text-foreground">Consolidation type</p>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => set('consolidationMode', 'buyer')}
                    className={cn(
                      'text-left rounded-md border px-3 py-2 transition-colors',
                      form.consolidationMode === 'buyer'
                        ? 'border-primary bg-primary/5 ring-1 ring-primary/30'
                        : 'border-border/70 hover:bg-muted/60'
                    )}
                  >
                    <p className="text-xs font-semibold">Buyer consolidation</p>
                    <p className="text-[11px] text-muted-foreground mt-0.5">
                      One importer, multiple suppliers. Different vendors per HBL.
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => set('consolidationMode', 'lcl')}
                    className={cn(
                      'text-left rounded-md border px-3 py-2 transition-colors',
                      form.consolidationMode === 'lcl'
                        ? 'border-primary bg-primary/5 ring-1 ring-primary/30'
                        : 'border-border/70 hover:bg-muted/60'
                    )}
                  >
                    <p className="text-xs font-semibold">LCL consolidation</p>
                    <p className="text-[11px] text-muted-foreground mt-0.5">
                      Independent shipments share a container. Importer + buyer + supplier differ per HBL.
                    </p>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );

  // An amendment keeps its client: one that names another importer goes by that number.
  const clientPicker = !amending && (
    <ClientPicker
      clientId={form.clientId}
      number={form.filingType === 'ISF-5' ? form.isf5.ISFFilerNumber : form.importerNumber}
      onChoose={(file, before, numberId) => {
        if (!file) return setForm((p) => ({ ...p, clientId: null }));
        const clientId = file.client.id;
        if (form.filingType === 'ISF-5') {
          const { isf5, report } = fillIsf5(form.isf5, { file, before, numberId });
          setForm((p) => ({ ...p, clientId, isf5 }));
          return report;
        }
        const { form: next, report } = fillIsf(form, { file, before, numberId });
        setForm({ ...next, clientId });
        return report;
      }}
    />
  );

  const renderImporterConsignee = () => {
    const isConsolidation = !isEdit && form.additionalHouseBills.length > 0;
    const isLcl = isConsolidation && form.consolidationMode === 'lcl';
    const allHouseBills = isConsolidation
      ? [form.houseBol || '(primary)', ...form.additionalHouseBills.map((h, i) => h || `HBL ${i + 2}`)]
      : [];
    return (
    <div className="space-y-6">
      {isLcl && (
        <div className="flex items-center gap-2 rounded-lg bg-info-tint px-3 py-2">
          <Layers className="h-3.5 w-3.5 text-info" />
          <p className="text-[12px] text-foreground/80">
            LCL mode — fields below are the shared baseline. Use the per-HBL section at the bottom to set
            distinct importer + consignee for each house bill.
          </p>
        </div>
      )}
      {clientPicker}
      <Card className={FLAT}>
        <CardHeader className="px-0 pb-3 pt-5">
          <div className="flex items-center gap-2">
            <div className="h-8 w-8 rounded-lg bg-muted flex items-center justify-center">
              <Building2 className="h-4 w-4 text-muted-foreground" />
            </div>
            <div>
              <CardTitle className="text-[14px] font-semibold">Importer of Record (IOR)</CardTitle>
              <CardDescription className="text-xs">The entity responsible for the ISF filing. Uses EIN (XX-XXXXXXXXX) format.</CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-3 px-0 pb-5">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <TextField label="Importer Name" path="importerName" required value={form.importerName}
              onChange={v => set('importerName', v)} maxLength={35} error={errors.importerName}
              placeholder="e.g., Acme Imports Inc" hint="Max 35 characters. Leave out periods." />
            <TextField label="IOR Number (EIN)" required value={form.importerNumber}
              onChange={v => set('importerNumber', v)} placeholder="XX-XXXXXXXXX"
              hint="Employer Identification Number. Format: 2 digits, dash, 9 digits." error={errors.importerNumber} maxLength={12} />
          </div>
        </CardContent>
      </Card>

      <Card className={FLAT}>
        <CardHeader className="px-0 pb-3 pt-5">
          <div className="flex items-center gap-2">
            <div className="h-8 w-8 rounded-lg bg-muted flex items-center justify-center">
              <Building2 className="h-4 w-4 text-muted-foreground" />
            </div>
            <div>
              <CardTitle className="text-[14px] font-semibold">Consignee</CardTitle>
              <CardDescription className="text-xs">The party to whom the shipment is ultimately delivered.</CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-3 px-0 pb-5">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <TextField label="Consignee Name" path="consigneeName" required value={form.consigneeName}
              onChange={v => set('consigneeName', v)} maxLength={35} error={errors.consigneeName}
              placeholder="e.g., Acme Imports Inc" hint="Max 35 chars. No periods." />
            <TextField label="Consignee Number" required value={form.consigneeNumber}
              onChange={v => set('consigneeNumber', v)} placeholder="XX-XXXXXXXXX"
              hint="EIN, CBP-assigned number or SSN. Repeat the IOR number if the consignee is the importer."
              error={errors.consigneeNumber} maxLength={14} />
          </div>
          <Separator className="my-2" />
          <p className="text-xs font-medium text-muted-foreground">Consignee Address</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <TextField label="Address Line 1" path="consigneeAddress.address1" required value={form.consigneeAddress.address1}
              onChange={v => setParty('consigneeAddress', { ...form.consigneeAddress, address1: v })}
              maxLength={35} placeholder="Street address" error={errors['consigneeAddress.address1']} />
            <TextField label="Address Line 2" path="consigneeAddress.address2" value={form.consigneeAddress.address2}
              onChange={v => setParty('consigneeAddress', { ...form.consigneeAddress, address2: v })}
              maxLength={35} placeholder="Suite, floor" hint="Optional. Don't use just a period." />
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <TextField label="City" path="consigneeAddress.city" required value={form.consigneeAddress.city}
              onChange={v => setParty('consigneeAddress', { ...form.consigneeAddress, city: v })} maxLength={35} error={errors['consigneeAddress.city']} />
            <TextField label="State" path="consigneeAddress.state" value={form.consigneeAddress.state}
              onChange={v => setParty('consigneeAddress', { ...form.consigneeAddress, state: v })} maxLength={4} placeholder="ST" />
            <TextField label="Postal Code" path="consigneeAddress.zip" value={form.consigneeAddress.zip}
              onChange={v => setParty('consigneeAddress', { ...form.consigneeAddress, zip: v })} maxLength={10} placeholder="00000" />
            <PortSelectField label="Country" path="consigneeAddress.country" required value={form.consigneeAddress.country}
              onChange={v => setParty('consigneeAddress', { ...form.consigneeAddress, country: v })}
              options={ALL_COUNTRIES} placeholder="Search country…"
              searchPlaceholder="Country, ISO code, or alias…" emptyMessage="No country found." error={errors['consigneeAddress.country']} />
          </div>
        </CardContent>
      </Card>

      {isLcl && (
        <div>
          <div className="flex items-center gap-2 mb-2">
            <Layers className="h-3.5 w-3.5 text-soon" />
            <h3 className="text-sm font-semibold">Per-house-bill importer + consignee</h3>
            <span className="text-[11px] text-muted-foreground">
              LCL — each HBL has its own IOR + consignee. Empty fields inherit the shared baseline above.
            </span>
          </div>
          <Tabs defaultValue="hbl-0" className="w-full">
            <TabsList className="w-full justify-start h-auto flex-wrap gap-1 bg-muted/60 p-1">
              {allHouseBills.map((hbl, idx) => {
                const o = form.perHblOverrides[idx];
                const customCount = (['importerName','importerNumber','consigneeName','consigneeNumber','consigneeAddress'] as const)
                  .filter(k => !!o?.[k]).length;
                return (
                  <TabsTrigger key={idx} value={`hbl-${idx}`} className="text-xs">
                    HBL {idx + 1}: {hbl.length > 14 ? hbl.slice(0, 14) + '…' : hbl}
                    {customCount > 0 && <span className="ml-1 text-soon">·{customCount}</span>}
                  </TabsTrigger>
                );
              })}
            </TabsList>
            {allHouseBills.map((hbl, idx) => {
              const o = form.perHblOverrides[idx] ?? {};
              return (
                <TabsContent key={idx} value={`hbl-${idx}`} className="mt-3 space-y-3">
                  <p className="text-[11px] text-muted-foreground">
                    HBL {idx + 1}: <span className="font-mono">{hbl}</span>
                  </p>
                  <Card className={FLAT}>
                    <CardHeader className="px-0 pb-3 pt-5">
                      <CardTitle className="text-[14px] font-semibold">Importer (HBL {idx + 1})</CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-3 px-0 pb-5">
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <TextField label="Importer Name" value={o.importerName ?? ''}
                          onChange={v => setHblField(idx, 'importerName', v || undefined)}
                          maxLength={35} placeholder="Inherit shared if blank" />
                        <TextField label="IOR Number (EIN)" value={o.importerNumber ?? ''}
                          onChange={v => setHblField(idx, 'importerNumber', v || undefined)}
                          maxLength={12} placeholder="XX-XXXXXXXXX" />
                      </div>
                    </CardContent>
                  </Card>
                  <Card className={FLAT}>
                    <CardHeader className="px-0 pb-3 pt-5">
                      <CardTitle className="text-[14px] font-semibold">Consignee (HBL {idx + 1})</CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-3 px-0 pb-5">
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <TextField label="Consignee Name" value={o.consigneeName ?? ''}
                          onChange={v => setHblField(idx, 'consigneeName', v || undefined)}
                          maxLength={35} placeholder="Inherit shared if blank" />
                        <TextField label="Consignee Number (EIN)" value={o.consigneeNumber ?? ''}
                          onChange={v => setHblField(idx, 'consigneeNumber', v || undefined)}
                          maxLength={12} placeholder="XX-XXXXXXXXX" />
                      </div>
                      {!o.consigneeAddress ? (
                        <Button type="button" variant="outline" size="sm" className="text-xs h-7"
                          onClick={() => setHblField(idx, 'consigneeAddress', emptyParty())}>
                          Customize consignee address for this HBL
                        </Button>
                      ) : (
                        <>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <TextField label="Address Line 1" value={o.consigneeAddress.address1}
                              onChange={v => setHblField(idx, 'consigneeAddress', { ...o.consigneeAddress!, address1: v })}
                              maxLength={35} />
                            <TextField label="Address Line 2" value={o.consigneeAddress.address2}
                              onChange={v => setHblField(idx, 'consigneeAddress', { ...o.consigneeAddress!, address2: v })}
                              maxLength={35} />
                          </div>
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                            <TextField label="City" value={o.consigneeAddress.city}
                              onChange={v => setHblField(idx, 'consigneeAddress', { ...o.consigneeAddress!, city: v })}
                              maxLength={35} />
                            <TextField label="State" value={o.consigneeAddress.state}
                              onChange={v => setHblField(idx, 'consigneeAddress', { ...o.consigneeAddress!, state: v })}
                              maxLength={4} placeholder="ST" />
                            <TextField label="Postal Code" value={o.consigneeAddress.zip}
                              onChange={v => setHblField(idx, 'consigneeAddress', { ...o.consigneeAddress!, zip: v })}
                              maxLength={10} />
                            <PortSelectField label="Country" value={o.consigneeAddress.country}
                              onChange={v => setHblField(idx, 'consigneeAddress', { ...o.consigneeAddress!, country: v })}
                              options={ALL_COUNTRIES} placeholder="Search country…"
                              searchPlaceholder="Country, ISO code, or alias…" emptyMessage="No country found." />
                          </div>
                          <Button type="button" variant="ghost" size="sm" className="text-[11px] h-6 text-muted-foreground"
                            onClick={() => setHblField(idx, 'consigneeAddress', undefined)}>
                            Reset consignee address to shared
                          </Button>
                        </>
                      )}
                    </CardContent>
                  </Card>
                </TabsContent>
              );
            })}
          </Tabs>
        </div>
      )}
    </div>
    );
  };

  const renderTradeParties = () => {
    const isConsolidation = !isEdit && form.additionalHouseBills.length > 0;
    const isLcl = isConsolidation && form.consolidationMode === 'lcl';
    const allHouseBills = isConsolidation
      ? [form.houseBol || '(primary)', ...form.additionalHouseBills.map((h, i) => h || `HBL ${i + 2}`)]
      : [];

    // Which party fields belong in the per-HBL section per the locked spec.
    //   Buyer mode: seller + manufacturer differ per HBL (Adnan's "vendors differ").
    //   LCL mode:   all of buyer + seller + shipToParty + manufacturer differ.
    // Consolidator + Container Stuffing Location are ALWAYS shared.
    const perHblKeys = perHblPartyKeys(isConsolidation ? form.consolidationMode : null);
    const hblHasError = (idx: number) => Object.keys(errors).some((k) => k.startsWith(`perHbl.${idx}.`));

    return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Always shared: Consolidator + Container Stuffing Location. */}
        {!isLcl && (
          <PartyCard title="Buyer" icon={Users} path="buyer" party={form.buyer} onChange={p => setParty('buyer', p)} errors={partyErrors('buyer')} />
        )}
        {!isConsolidation && (
          <PartyCard title="Seller" icon={Users} path="seller" party={form.seller} onChange={p => setParty('seller', p)} errors={partyErrors('seller')} />
        )}
        {!isLcl && (
          <PartyCard title="Ship-To Party" icon={MapPin} path="shipToParty" party={form.shipToParty} onChange={p => setParty('shipToParty', p)} errors={partyErrors('shipToParty')} />
        )}
        {!isConsolidation && (
          <PartyCard title={form.additionalManufacturers.length ? 'Manufacturer / Supplier 1' : 'Manufacturer / Supplier'} icon={Building2} path="manufacturer" party={form.manufacturer} onChange={p => setParty('manufacturer', p)} errors={partyErrors('manufacturer')} />
        )}
        {!isConsolidation && form.additionalManufacturers.map((m, i) => (
          <div key={`mfr-${i}`} className="relative">
            <PartyCard
              title={`Manufacturer / Supplier ${i + 2}`}
              icon={Building2}
              path={`additionalManufacturers[${i}]`}
              party={m}
              onChange={(p) => setForm((prev) => ({ ...prev, additionalManufacturers: prev.additionalManufacturers.map((x, k) => (k === i ? p : x)) }))}
              errors={partyErrors(`additionalManufacturers.${i}`)}
            />
            <Button
              type="button" variant="ghost" size="sm"
              className="absolute right-3 top-3 h-7 px-2 text-destructive hover:text-destructive"
              onClick={() => setForm((prev) => ({
                ...prev,
                additionalManufacturers: prev.additionalManufacturers.filter((_, k) => k !== i),
                // Lines of the removed manufacturer have to be chosen again; later ones shift down.
                commodities: prev.commodities.map((c) => {
                  const idx = c.manufacturerIndex;
                  return { ...c, manufacturerIndex: idx === undefined || idx === i + 1 ? undefined : idx > i + 1 ? idx - 1 : idx };
                }),
              }))}
            >
              <Trash2 className="h-3.5 w-3.5 mr-1" /> Remove
            </Button>
          </div>
        ))}
        {!isConsolidation && form.filingType === 'ISF-10' && (
          <div className="md:col-span-2">
            <Button type="button" variant="outline" size="sm" className="gap-1.5"
              onClick={() => setForm((prev) => ({
                ...prev,
                additionalManufacturers: [...prev.additionalManufacturers, emptyParty()],
                // Lines entered while there was one manufacturer are that one's.
                commodities: prev.additionalManufacturers.length > 0 ? prev.commodities
                  : prev.commodities.map((c) => (c.htsCode.trim() ? { ...c, manufacturerIndex: 0 } : c)),
              }))}
              disabled={form.additionalManufacturers.length >= 9}>
              <Plus className="h-3.5 w-3.5" /> Add another manufacturer
            </Button>
            <p className="mt-1 text-xs text-muted-foreground">If the goods come from several manufacturers, add each one; you will link every HTS line to its manufacturer on the Cargo step.</p>
          </div>
        )}
        <PartyCard title="Consolidator" icon={Container} path="consolidator" party={form.consolidator} onChange={p => setParty('consolidator', p)} errors={partyErrors('consolidator')} />
        <PartyCard title="Container Stuffing Location" icon={Package} path="containerStuffingLocation" party={form.containerStuffingLocation} onChange={p => setParty('containerStuffingLocation', p)} errors={partyErrors('containerStuffingLocation')} />
      </div>

      {isConsolidation && perHblKeys.length > 0 && (
        <div>
          <div className="flex items-center gap-2 mb-2">
            <Layers className="h-3.5 w-3.5 text-soon" />
            <h3 className="text-sm font-semibold">
              Per-house-bill parties
            </h3>
            <span className="text-[11px] text-muted-foreground">
              {isLcl
                ? 'LCL mode — each HBL has its own buyer / seller / ship-to / manufacturer.'
                : 'Buyer-consolidation mode — vendors differ per HBL.'}
            </span>
          </div>

          <Tabs value={partyHblTab} onValueChange={setPartyHblTab} className="w-full">
            <TabsList className="w-full justify-start h-auto flex-wrap gap-1 bg-muted/60 p-1">
              {allHouseBills.map((hbl, idx) => {
                const o = form.perHblOverrides[idx];
                const customCount = perHblKeys.filter((k) => !!o?.[k]).length;
                const hasError = hblHasError(idx);
                return (
                  <TabsTrigger key={idx} value={`hbl-${idx}`} className={hasError ? 'text-xs text-red-600 dark:text-red-400' : 'text-xs'}
                    aria-label={hasError ? `HBL ${idx + 1}: ${hbl}, has missing parties` : undefined}>
                    {hasError && <AlertCircle className="h-3 w-3 mr-1" aria-hidden="true" />}
                    HBL {idx + 1}: {hbl.length > 14 ? hbl.slice(0, 14) + '…' : hbl}
                    {customCount > 0 && <span className="ml-1 text-soon">·{customCount}</span>}
                  </TabsTrigger>
                );
              })}
            </TabsList>
            {allHouseBills.map((hbl, idx) => (
              <TabsContent key={idx} value={`hbl-${idx}`} className="mt-3 space-y-3">
                <p className="text-[11px] text-muted-foreground">
                  HBL {idx + 1}: <span className="font-mono">{hbl}</span> — leave a card unset to inherit; click
                  "Customize for this HBL" to fill in a value just for this filing.
                </p>
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  {perHblKeys.map((field) => {
                    const labelMap: Record<typeof field, { title: string; icon: React.ElementType }> = {
                      buyer:       { title: 'Buyer',                    icon: Users },
                      seller:      { title: 'Seller',                   icon: Users },
                      shipToParty: { title: 'Ship-To Party',            icon: MapPin },
                      manufacturer:{ title: 'Manufacturer / Supplier',  icon: Building2 },
                    };
                    const cfg = labelMap[field];
                    const override = form.perHblOverrides[idx]?.[field];
                    const errKey = `perHbl.${idx}.${field}`;
                    if (!override) {
                      // Missing card, or an inherited shared value that is incomplete.
                      const cardError = errors[errKey]
                        ?? (Object.keys(errors).some((k) => k.startsWith(`${errKey}.`)) ? `The shared ${cfg.title} is incomplete; customize it for this house bill` : undefined);
                      return (
                        <div
                          key={field}
                          className={`rounded-md border border-dashed px-3 py-4 flex flex-col items-start gap-2 bg-muted/20 ${cardError ? 'border-red-400' : 'border-border/60'}`}
                        >
                          <div className="flex items-center gap-1.5 text-xs font-semibold">
                            <cfg.icon className="h-3.5 w-3.5 text-muted-foreground" />
                            {cfg.title}
                          </div>
                          <p className="text-[11px] text-muted-foreground">
                            {field === 'seller' || field === 'manufacturer'
                              ? 'Required for ISF-10 — fill in this HBL\'s vendor.'
                              : 'Inheriting shared value (if any). Click to set a different value for this HBL.'}
                          </p>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="text-xs h-7"
                            onClick={() => setHblField(idx, field, emptyParty())}
                          >
                            Customize for this HBL
                          </Button>
                          {cardError && <p className="flex items-center gap-1 text-[12px] text-urgent"><AlertCircle className="h-3 w-3" />{cardError}</p>}
                        </div>
                      );
                    }
                    return (
                      <div key={field} className="relative">
                        <PartyCard
                          title={cfg.title}
                          icon={cfg.icon}
                          party={override}
                          onChange={(p) => setHblField(idx, field, p)}
                          errors={partyErrors(errKey)}
                        />
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="absolute top-3 right-2 text-[11px] h-7 text-muted-foreground hover:text-foreground"
                          onClick={() => setHblField(idx, field, undefined)}
                        >
                          Reset to shared
                        </Button>
                      </div>
                    );
                  })}
                </div>
              </TabsContent>
            ))}
          </Tabs>
        </div>
      )}
    </div>
    );
  };

  const renderTransport = () => (
    <div className="space-y-6">
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <TextField label="SCAC Code" path="scacCode" required value={form.scacCode}
          onChange={v => set('scacCode', v.toUpperCase())} placeholder="MAEU"
          hint="Standard Carrier Alpha Code — exactly 4 uppercase letters" error={errors.scacCode} maxLength={4} />
        <TextField label="Vessel Name" path="vesselName" required value={form.vesselName}
          onChange={v => set('vesselName', v)} placeholder="e.g., EVER GIVEN"
          hint="Full vessel name" error={errors.vesselName} maxLength={35} />
        <TextField label="Voyage Number" path="voyageNumber" value={form.voyageNumber}
          onChange={v => set('voyageNumber', v)} placeholder="e.g., V001"
          hint="Voyage or trip number" maxLength={20} />
      </div>
      <Separator />
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <PortSelectField label="US Port of Arrival" path="foreignPortOfUnlading" required value={form.foreignPortOfUnlading}
          onChange={v => set('foreignPortOfUnlading', v)} options={CBP_PORTS_4DIGIT}
          placeholder="Search ports…" hint="4-digit CBP port code for the US port of arrival." error={errors.foreignPortOfUnlading} />
        <div className="space-y-1.5">
          <HintLabel label="Est. Departure Date" hint="When the vessel departs the foreign port" htmlFor="isf-est-departure" />
          <Input id="isf-est-departure" type="date" value={form.estimatedDeparture} onChange={e => set('estimatedDeparture', e.target.value)} />
          <SourceNote path="estimatedDeparture" />
        </div>
        <div className="space-y-1.5">
          <HintLabel label="Est. Lading Date" hint="When the cargo is loaded at the foreign port. The ISF is due 24 hours before lading; without this date we estimate it conservatively from departure." htmlFor="isf-est-lading" />
          <Input id="isf-est-lading" type="date" value={form.estimatedLading} onChange={e => set('estimatedLading', e.target.value)} />
          <SourceNote path="estimatedLading" />
        </div>
        <div className="space-y-1.5">
          <HintLabel label="Est. Arrival Date" required hint="When the vessel arrives at the US port" htmlFor="isf-est-arrival" />
          <Input id="isf-est-arrival" type="date" value={form.estimatedArrival} onChange={e => set('estimatedArrival', e.target.value)}
            aria-invalid={errors.estimatedArrival ? true : undefined} aria-describedby={errors.estimatedArrival ? 'isf-est-arrival-error' : undefined}
            className={cn(errors.estimatedArrival && 'border-urgent')} />
          <SourceNote path="estimatedArrival" />
          {errors.estimatedArrival && <p id="isf-est-arrival-error" className="flex items-center gap-1 text-[12px] text-urgent"><AlertCircle className="h-3 w-3" />{errors.estimatedArrival}</p>}
        </div>
      </div>
    </div>
  );

  const renderCargo = () => {
    // ── Inline commodities editor — reused for the shared list AND each
    // per-HBL tab in consolidation mode. Driven by the caller's
    // commodities array + onChange so the same JSX can edit either the
    // top-level shared list or a perHblOverrides[i].commodities entry.
    const renderCommoditiesEditor = (
      commodities: CommodityFormData[],
      onChange: (next: CommodityFormData[]) => void,
      errorPrefix: string,
    ) => (
      <div className="space-y-4">
        {errorPrefix === 'commodities' && Object.entries(errors).filter(([k]) => k.startsWith('manufacturers.')).map(([k, message]) => (
          <p key={k} className="flex items-center gap-1 text-[12px] text-urgent"><AlertCircle className="h-3 w-3 shrink-0" />{message}</p>
        ))}
        {commodities.map((c, i) => {
          // Only the filing's own lines are filled from documents; a per-HBL override never is.
          const at = (key: string) => (errorPrefix === 'commodities' ? `commodities[${i}].${key}` : undefined);
          return (
          <Card key={i} className="border-border/60">
            <CardContent className="pt-4 pb-4 px-4 space-y-3">
              <div className="flex items-center justify-between">
                <Badge variant="secondary" className="text-xs">Item {i + 1}</Badge>
                {commodities.length > 1 && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => onChange(commodities.filter((_, idx) => idx !== i))}
                    className="text-destructive hover:text-destructive h-7 px-2"
                  >
                    <Trash2 className="h-3.5 w-3.5 mr-1" /> Remove
                  </Button>
                )}
              </div>
              {errorPrefix === 'commodities' && form.filingType === 'ISF-10' && form.additionalManufacturers.length > 0 && (
                <div className="max-w-sm">
                  <SelectField
                    label="Manufacturer"
                    required
                    value={c.manufacturerIndex === undefined ? '' : String(c.manufacturerIndex)}
                    placeholder="Choose who made it"
                    error={errors[`commodities.${i}.manufacturerIndex`]}
                    onChange={(v) => {
                      onChange(commodities.map((x, idx) => (idx === i ? { ...x, manufacturerIndex: Number(v) } : x)));
                      setErrors((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) => k !== `commodities.${i}.manufacturerIndex` && !k.startsWith('manufacturers.'))));
                    }}
                    options={[form.manufacturer, ...form.additionalManufacturers].map((m, k) => ({
                      value: String(k),
                      label: m.name.trim() || `Manufacturer ${k + 1}`,
                    }))}
                  />
                </div>
              )}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <TextField label="Description" path={at('description')} value={c.description}
                  onChange={v => onChange(commodities.map((x, idx) => idx === i ? { ...x, description: v } : x))}
                  placeholder="e.g., Steel Bolts" hint="Short commodity description" maxLength={50} />
                <HTSAutocomplete
                  value={c.htsCode}
                  onChange={v => onChange(commodities.map((x, idx) => idx === i ? { ...x, htsCode: v } : x))}
                  description={c.description}
                  error={errors[`${errorPrefix}.${i}.htsCode`]}
                  maxLength={10}
                  footer={<SourceNote path={at('htsCode')} />}
                />
                <PortSelectField label="Country of Origin" required path={at('countryOfOrigin')} value={c.countryOfOrigin}
                  onChange={v => onChange(commodities.map((x, idx) => idx === i ? { ...x, countryOfOrigin: v } : x))}
                  options={ALL_COUNTRIES} placeholder="Search country…"
                  searchPlaceholder="Country, ISO code, or alias…" emptyMessage="No country found."
                  error={errors[`${errorPrefix}.${i}.countryOfOrigin`]}
                  hint="Where the goods were manufactured" />
              </div>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <TextField label="Quantity" path={at('quantity')} value={c.quantity}
                  onChange={v => onChange(commodities.map((x, idx) => idx === i ? { ...x, quantity: v } : x))}
                  placeholder="100" />
                <SelectField label="Qty Unit" path={at('quantityUOM')} value={c.quantityUOM}
                  onChange={v => onChange(commodities.map((x, idx) => idx === i ? { ...x, quantityUOM: v } : x))}
                  options={QUANTITY_UOMS} />
                <TextField label="Weight" path={at('weight')} value={c.weight}
                  onChange={v => onChange(commodities.map((x, idx) => idx === i ? { ...x, weight: v } : x))}
                  placeholder="500" />
                <SelectField label="Weight Unit" path={at('weightUOM')} value={c.weightUOM}
                  onChange={v => onChange(commodities.map((x, idx) => idx === i ? { ...x, weightUOM: v } : x))}
                  options={WEIGHT_UOMS} />
              </div>
            </CardContent>
          </Card>
          );
        })}
        <div>
          <Button variant="outline" size="sm" onClick={() => onChange([...commodities, emptyCommodity()])}>
            <Plus className="h-3.5 w-3.5 mr-1" /> Add Item
          </Button>
        </div>
      </div>
    );

    // Consolidation mode → tab strip: Shared + one tab per HBL.
    // Each HBL tab can either inherit the shared commodities ("Customize"
    // initialises an override copied from the shared list) or hold its own.
    const isConsolidation = !isEdit && form.additionalHouseBills.length > 0;
    const allHouseBills = isConsolidation
      ? [form.houseBol || '(primary)', ...form.additionalHouseBills.map((h, i) => h || `HBL ${i + 2}`)]
      : [];

    return (
    <div className="space-y-6">
      {/* Commodities */}
      <div>
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-sm font-semibold flex items-center gap-2">
            <Package className="h-4 w-4 text-primary" /> Commodities
          </h3>
          {!isConsolidation && (
            <Button variant="outline" size="sm" onClick={addCommodity}>
              <Plus className="h-3.5 w-3.5 mr-1" /> Add Item
            </Button>
          )}
        </div>

        {isConsolidation ? (
          <Tabs defaultValue="shared" className="w-full">
            <TabsList className="w-full justify-start h-auto flex-wrap gap-1 bg-muted/60 p-1">
              <TabsTrigger value="shared" className="text-xs">
                Shared ({form.commodities.length})
              </TabsTrigger>
              {allHouseBills.map((hbl, idx) => {
                const override = form.perHblOverrides[idx]?.commodities;
                return (
                  <TabsTrigger key={idx} value={`hbl-${idx}`} className="text-xs">
                    HBL {idx + 1}: {hbl.length > 14 ? hbl.slice(0, 14) + '…' : hbl}
                    {override && <span className="ml-1 text-soon">·{override.length}</span>}
                  </TabsTrigger>
                );
              })}
            </TabsList>
            <TabsContent value="shared" className="mt-4 space-y-3">
              <p className="text-xs text-muted-foreground">
                These commodities apply to all {allHouseBills.length} house bills unless overridden in a specific HBL tab.
              </p>
              {renderCommoditiesEditor(
                form.commodities,
                (next) => setForm(p => ({ ...p, commodities: next })),
                'commodities',
              )}
            </TabsContent>
            {allHouseBills.map((hbl, idx) => {
              const override = form.perHblOverrides[idx]?.commodities;
              const hasOverride = !!override;
              return (
                <TabsContent key={idx} value={`hbl-${idx}`} className="mt-4 space-y-3">
                  <div className="flex items-center justify-between rounded-md border border-border/60 bg-muted/30 px-3 py-2">
                    <div className="text-xs">
                      <span className="font-semibold">HBL {idx + 1}: {hbl || '(unset)'}</span>
                      <span className="text-muted-foreground ml-2">
                        {hasOverride ? 'Using HBL-specific commodities' : 'Inheriting shared commodities'}
                      </span>
                    </div>
                    {hasOverride ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-xs h-7"
                        onClick={() => setHblCommodities(idx, undefined)}
                      >
                        Reset to shared
                      </Button>
                    ) : (
                      <Button
                        variant="outline"
                        size="sm"
                        className="text-xs h-7"
                        onClick={() =>
                          setHblCommodities(
                            idx,
                            form.commodities.length > 0
                              ? form.commodities.map(c => ({ ...c }))
                              : [emptyCommodity()],
                          )
                        }
                      >
                        Customize for this HBL
                      </Button>
                    )}
                  </div>
                  {hasOverride
                    ? renderCommoditiesEditor(
                        override,
                        (next) => setHblCommodities(idx, next),
                        `perHbl.${idx}.commodities`,
                      )
                    : (
                      <p className="text-xs text-muted-foreground pl-1">
                        This filing will use the shared commodities list ({form.commodities.length} items). Click
                        "Customize for this HBL" to define a different set just for this house bill.
                      </p>
                    )}
                </TabsContent>
              );
            })}
          </Tabs>
        ) : (
          renderCommoditiesEditor(
            form.commodities,
            (next) => setForm(p => ({ ...p, commodities: next })),
            'commodities',
          )
        )}
      </div>

      <Separator />

      {/* Containers */}
      <div>
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-sm font-semibold flex items-center gap-2">
            <Container className="h-4 w-4 text-primary" /> Containers
          </h3>
          <Button variant="outline" size="sm" onClick={addContainer}>
            <Plus className="h-3.5 w-3.5 mr-1" /> Add Container
          </Button>
        </div>
        <div className="space-y-3">
          {form.containers.map((ct, i) => (
            <div key={i} className="flex items-end gap-3">
              <TextField label={`Container ${i + 1} Number`} path={`containers[${i}].number`} value={ct.number} className="flex-1"
                onChange={v => setContainer(i, { ...ct, number: v })} placeholder="e.g., TEMU1234567"
                hint="ISO 6346 format: 4 letters + 7 digits" maxLength={15} />
              <SelectField label="Type" value={ct.type} className="w-48"
                onChange={v => setContainer(i, { ...ct, type: v })} options={CONTAINER_TYPES} />
              {form.containers.length > 1 && (
                <Button variant="ghost" size="icon" onClick={() => removeContainer(i)} className="text-destructive hover:text-destructive shrink-0 mb-0.5">
                  <Trash2 className="h-4 w-4" />
                </Button>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
    );
  };

  // ─── ISF-5: Filer & Booking Party Step ─────
  const renderISF5FilerBookingParty = () => (
    <div className="space-y-6">
      {clientPicker}
      {/* ISF Filer (carrier/NVOCC) */}
      <Card className={FLAT}>
        <CardHeader className="px-0 pb-3 pt-5">
          <div className="flex items-center gap-2">
            <div className="h-8 w-8 rounded-lg bg-muted flex items-center justify-center">
              <Building2 className="h-4 w-4 text-muted-foreground" />
            </div>
            <div>
              <CardTitle className="text-[14px] font-semibold">ISF Filer (Carrier / NVOCC)</CardTitle>
              <CardDescription className="text-xs">The carrier or NVOCC filing the ISF-5. Uses EIN (XX-XXXXXXXXX) format.</CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-3 px-0 pb-5">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <TextField label="Filer Name" required value={form.isf5.ISFFilerName}
              onChange={v => setISF5('ISFFilerName', v)} maxLength={25} error={errors['isf5.ISFFilerName']}
              placeholder="e.g., Acme Shipping LLC" hint="Max 25 chars. Carrier/NVOCC name." />
            <TextField label="Filer EIN Number" required value={form.isf5.ISFFilerNumber}
              onChange={v => setISF5('ISFFilerNumber', v)} placeholder="XX-XXXXXXXXX"
              hint="Employer Identification Number of the filer." error={errors['isf5.ISFFilerNumber']} maxLength={12} />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <TextField label="Bond Holder ID" value={form.isf5.bondHolderID}
              onChange={v => setISF5('bondHolderID', v)} placeholder="XX-XXXXXXXXX"
              hint="EIN of the bond holder. Defaults to the filer's EIN." maxLength={12} />
            <PortSelectField label="US Port of Arrival" value={form.isf5.USPortOfArrival}
              onChange={v => setISF5('USPortOfArrival', v)} options={CBP_PORTS_4DIGIT}
              placeholder="Search ports…" hint="4-digit CBP port code for the US port of arrival" />
          </div>
        </CardContent>
      </Card>

      {/* Booking Party */}
      <Card className={FLAT}>
        <CardHeader className="px-0 pb-3 pt-5">
          <div className="flex items-center gap-2">
            <div className="h-8 w-8 rounded-lg bg-muted flex items-center justify-center">
              <Users className="h-4 w-4 text-muted-foreground" />
            </div>
            <div>
              <CardTitle className="text-[14px] font-semibold">Booking Party</CardTitle>
              <CardDescription className="text-xs">The party that booked the cargo space with the carrier.</CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-3 px-0 pb-5">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <TextField label="Booking Party Name" path="isf5.bookingPartyName" required value={form.isf5.bookingPartyName}
              onChange={v => setISF5('bookingPartyName', v)} maxLength={35} error={errors['isf5.bookingPartyName']}
              placeholder="e.g., ABC Trading Co" hint="Max 35 chars. No periods or special characters." />
            <TextField label="Tax ID" value={form.isf5.bookingPartyTaxID}
              onChange={v => setISF5('bookingPartyTaxID', v)} placeholder="Optional"
              hint="Tax ID if available" maxLength={20} />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <TextField label="Address Line 1" path="isf5.bookingPartyAddress1" required value={form.isf5.bookingPartyAddress1}
              onChange={v => setISF5('bookingPartyAddress1', v)} maxLength={35} placeholder="Street address" error={errors['isf5.bookingPartyAddress1']} />
            <TextField label="Address Line 2" path="isf5.bookingPartyAddress2" value={form.isf5.bookingPartyAddress2}
              onChange={v => setISF5('bookingPartyAddress2', v)} maxLength={35} placeholder="Suite, floor" />
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <TextField label="City" path="isf5.bookingPartyCity" required value={form.isf5.bookingPartyCity}
              onChange={v => setISF5('bookingPartyCity', v)} maxLength={35} placeholder="City" error={errors['isf5.bookingPartyCity']} />
            <TextField label="State" path="isf5.bookingPartyStateOrProvince" value={form.isf5.bookingPartyStateOrProvince}
              onChange={v => setISF5('bookingPartyStateOrProvince', v)} maxLength={4} placeholder="ST" />
            <TextField label="Postal Code" path="isf5.bookingPartyPostalCode" value={form.isf5.bookingPartyPostalCode}
              onChange={v => setISF5('bookingPartyPostalCode', v)} maxLength={10} placeholder="00000" />
            <PortSelectField label="Country" path="isf5.bookingPartyCountry" required value={form.isf5.bookingPartyCountry}
              onChange={v => setISF5('bookingPartyCountry', v)} options={ALL_COUNTRIES}
              placeholder="Search country…" searchPlaceholder="Country, ISO code, or alias…"
              emptyMessage="No country found." error={errors['isf5.bookingPartyCountry']} />
          </div>
        </CardContent>
      </Card>

      {/* Estimated Arrival & Transport basics for ISF-5 */}
      <Card className={FLAT}>
        <CardHeader className="px-0 pb-3 pt-5">
          <CardTitle className="text-sm font-semibold flex items-center gap-2">
            <Ship className="h-4 w-4 text-primary" /> Shipment Details
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4 px-0 pb-5">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <HintLabel label="Est. Arrival Date" required hint="When the shipment arrives at the US port" htmlFor="isf5-est-arrival" />
              <Input id="isf5-est-arrival" type="date" value={form.estimatedArrival} onChange={e => set('estimatedArrival', e.target.value)}
                aria-invalid={errors.estimatedArrival ? true : undefined} aria-describedby={errors.estimatedArrival ? 'isf5-est-arrival-error' : undefined}
                className={cn(errors.estimatedArrival && 'border-urgent')} />
              <SourceNote path="estimatedArrival" />
              {errors.estimatedArrival && <p id="isf5-est-arrival-error" className="flex items-center gap-1 text-[12px] text-urgent"><AlertCircle className="h-3 w-3" />{errors.estimatedArrival}</p>}
            </div>
            <PortSelectField label="Foreign Port of Unlading" path="foreignPortOfUnlading" value={form.foreignPortOfUnlading}
              onChange={v => set('foreignPortOfUnlading', v)} options={SCHEDULE_K_PORTS}
              placeholder="Search ports…" hint="5-digit CBP Schedule K code for the foreign port where the cargo is unladen" />
          </div>
        </CardContent>
      </Card>
    </div>
  );

  // ─── ISF-5: Ship-To & Manufacturer Step ────
  const renderISF5Parties = () => (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      <PartyCard title="Ship-To Party" icon={MapPin} party={form.shipToParty}
        onChange={p => setParty('shipToParty', p)} errors={partyErrors('shipToParty')} />
      <PartyCard title="Manufacturer / Supplier" icon={Building2} party={form.manufacturer}
        onChange={p => setParty('manufacturer', p)} errors={partyErrors('manufacturer')} />
    </div>
  );

  const renderReview = () => {
    const Section = ({ title, children }: { title: string; children: React.ReactNode }) => (
      <div>
        <h4 className="text-[13px] font-semibold mb-2">{title}</h4>
        <div className="grid grid-cols-2 md:grid-cols-3 gap-x-6 gap-y-1 text-sm">{children}</div>
      </div>
    );
    const Item = ({ label, value }: { label: string; value?: string }) => (
      <div className="flex flex-col">
        <span className="text-xs text-muted-foreground">{label}</span>
        <span className={cn('font-medium truncate', !value && 'text-muted-foreground italic')}>{value || 'Not set'}</span>
      </div>
    );
    const PartyReview = ({ title, p }: { title: string; p: PartyFormData }) => (
      <div className="rounded-lg border p-3 space-y-1">
        <p className="text-[13px] font-semibold">{title}</p>
        <p className="text-sm font-semibold">{p.name || <span className="italic text-muted-foreground">Not set</span>}</p>
        {p.address1 && <p className="text-xs text-muted-foreground">{p.address1}{p.address2 ? `, ${p.address2}` : ''}</p>}
        {(p.city || p.state || p.zip) && <p className="text-xs text-muted-foreground">{[p.city, p.state, p.zip].filter(Boolean).join(', ')}</p>}
        {p.country && <Badge variant="outline" className="text-xs mt-1">{p.country}</Badge>}
      </div>
    );

    return (
      <div className="space-y-6">
        <div className="rounded-lg bg-info-tint px-4 py-3">
          <p className="text-[13.5px] font-semibold">{isEdit ? 'Check your changes.' : 'Check the details, then create the filing.'}</p>
          <p className="mt-0.5 text-[12.5px] text-foreground/75">
            {amending
              ? 'You see each change once more before anything goes to CBP. This shipment keeps the version CBP accepted until CBP accepts the amendment.'
              : 'Nothing goes to CBP at this step. You send the ISF from its shipment page, after one more check.'}
          </p>
        </div>

        <Section title="Filing & BOL">
          <Item label="Filing Type" value={form.filingType} />
          <Item label="Master BOL" value={form.masterBol} />
          {form.filingType === 'ISF-10' && (
            <Item label="Bill type" value={form.billType === 'HOUSE' ? 'House bill (BM)' : 'Regular bill (OB)'} />
          )}
          {(form.filingType === 'ISF-5' || form.billType === 'HOUSE') && <Item label="House BOL" value={form.houseBol} />}
          {form.billType === 'HOUSE' && form.houseBillScac && <Item label="House bill SCAC" value={form.houseBillScac} />}
          {form.filingType === 'ISF-10' && (
            <Item
              label="ISF filer"
              value={amending ? existing?.isfFilerCode ?? undefined : (form.isfFilerMode || cbpIdentity?.isfFilerModeDefault || 'SIGMA') === 'CLIENT'
                ? `Your filer code${cbpIdentity?.filerCode ? ` (${cbpIdentity.filerCode})` : ''}`
                : `MyCargoLens (${cbpIdentity?.sigmaFilerCode ?? 'S7P'})`}
            />
          )}
          {form.bondType === 'single' && <Item label="Surety / bond ref." value={`${form.bondSuretyCode} / ${form.bondReferenceNumber}`} />}
          <Item label="Bond Type" value={BOND_TYPES.find(b => b.value === form.bondType)?.label} />
        </Section>

        <Separator />

        {form.filingType === 'ISF-10' ? (
          <>
            <Section title="IOR & Consignee">
              <Item label="Importer Name" value={form.importerName} />
              <Item label="IOR Number" value={form.importerNumber} />
              <Item label="Consignee" value={form.consigneeName} />
              <Item label="Consignee Number" value={form.consigneeNumber} />
              <Item label="Consignee Address" value={[form.consigneeAddress.address1, form.consigneeAddress.city, form.consigneeAddress.country].filter(Boolean).join(', ')} />
            </Section>

            <Separator />

            <div>
              <h4 className="text-[13px] font-semibold mb-2">Trade Parties</h4>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                <PartyReview title="Buyer" p={form.buyer} />
                <PartyReview title="Seller" p={form.seller} />
                <PartyReview title="Ship-To" p={form.shipToParty} />
                <PartyReview title="Manufacturer" p={form.manufacturer} />
                {form.additionalManufacturers.map((m, i) => <PartyReview key={i} title={`Manufacturer ${i + 2}`} p={m} />)}
                <PartyReview title="Consolidator" p={form.consolidator} />
                <PartyReview title="Container Stuffing" p={form.containerStuffingLocation} />
              </div>
            </div>

            <Separator />

            <Section title="Transport">
              <Item label="SCAC" value={form.scacCode} />
              <Item label="Vessel" value={form.vesselName} />
              <Item label="Voyage" value={form.voyageNumber} />
              <Item label="US Port" value={CBP_PORTS_4DIGIT.find(p => p.value === form.foreignPortOfUnlading)?.label || form.foreignPortOfUnlading} />
              <Item label="Departure" value={form.estimatedDeparture} />
              <Item label="Lading" value={form.estimatedLading} />
              <Item label="Arrival" value={form.estimatedArrival} />
            </Section>
          </>
        ) : (
          <>
            <Section title="ISF Filer (Carrier / NVOCC)">
              <Item label="Filer Name" value={form.isf5.ISFFilerName} />
              <Item label="Filer EIN" value={form.isf5.ISFFilerNumber} />
              <Item label="Bond Holder ID" value={form.isf5.bondHolderID || form.isf5.ISFFilerNumber} />
              <Item label="US Port" value={CBP_PORTS_4DIGIT.find(p => p.value === (form.isf5.USPortOfArrival || form.foreignPortOfUnlading))?.label || form.isf5.USPortOfArrival || form.foreignPortOfUnlading} />
              <Item label="Foreign Port" value={SCHEDULE_K_PORTS.find(p => p.value === form.foreignPortOfUnlading)?.label || form.foreignPortOfUnlading || 'Not set'} />
              <Item label="Arrival" value={form.estimatedArrival} />
            </Section>

            <Separator />

            <Section title="Booking Party">
              <Item label="Name" value={form.isf5.bookingPartyName} />
              <Item label="Tax ID" value={form.isf5.bookingPartyTaxID} />
              <Item label="Address" value={[form.isf5.bookingPartyAddress1, form.isf5.bookingPartyCity, form.isf5.bookingPartyCountry].filter(Boolean).join(', ')} />
            </Section>

            <Separator />

            <div>
              <h4 className="text-[13px] font-semibold mb-2">Parties</h4>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <PartyReview title="Ship-To" p={form.shipToParty} />
                <PartyReview title="Manufacturer" p={form.manufacturer} />
              </div>
            </div>
          </>
        )}

        <Separator />

        <div>
          <h4 className="text-[13px] font-semibold mb-2">Commodities</h4>
          {form.commodities.filter(c => c.htsCode).map((c, i) => (
            <div key={i} className="rounded-lg border p-3 flex flex-wrap gap-x-6 gap-y-1 text-sm mb-2">
              <Item label="HTS" value={c.htsCode} /><Item label="Description" value={c.description} />
              {form.filingType === 'ISF-10' && form.additionalManufacturers.length > 0 && (
                <Item label="Manufacturer" value={c.manufacturerIndex === undefined ? 'Not chosen' : [form.manufacturer, ...form.additionalManufacturers][c.manufacturerIndex]?.name || `Manufacturer ${c.manufacturerIndex + 1}`} />
              )}
              <Item label="Origin" value={c.countryOfOrigin} /><Item label="Qty" value={c.quantity ? `${c.quantity} ${c.quantityUOM}` : undefined} />
              <Item label="Weight" value={c.weight ? `${c.weight} ${c.weightUOM}` : undefined} />
            </div>
          ))}
        </div>

        {form.containers.some(c => c.number) && <>
          <div>
            <h4 className="text-[13px] font-semibold mb-2">Containers</h4>
            <div className="flex flex-wrap gap-2">
              {form.containers.filter(c => c.number).map((c, i) => (
                <Badge key={i} variant="outline" className="text-sm py-1 px-3 font-mono">{c.number} ({c.type})</Badge>
              ))}
            </div>
          </div>
        </>}
      </div>
    );
  };

  // Build step content array based on filing type
  const stepContent = form.filingType === 'ISF-5'
    ? [renderFilingInfo, renderISF5FilerBookingParty, renderISF5Parties, renderCargo, renderReview]
    : [renderFilingInfo, renderImporterConsignee, renderTradeParties, renderTransport, renderCargo, renderReview];

  /**
   * Puts the values the user accepted in the review step onto the form. On a
   * new filing nothing is saved by this; a draft saves as it always does when
   * its form changes.
   */
  const applyFromDocuments = (values: AcceptedValue[], applied: AppliedDocuments) => {
    const result = applyExtraction(form, values, { party: emptyParty, commodity: emptyCommodity, container: emptyContainer });
    setForm(result.form);
    setErrors({});
    setFromDocuments({ ...applied, applied: result.applied.length, kept: result.kept.length });
    setDocumentsBannerHidden(false);
    setDocumentsOpen(false);
    setStep(0);
  };
  /** What the form holds at a path, for the review to show beside what a document says. */
  const onForm = (path: string, value: string) => formValue(form, path, value);

  // ─── Render ────────────────────────
  return (
    <SourceNotesProvider value={notes}>
    <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-5 pb-10">
      <header>
        <Link to="/shipments" className="inline-flex items-center gap-1.5 text-[13px] text-muted-foreground transition-colors duration-150 hover:text-foreground">
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden />Shipments
        </Link>
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
          <h1 className="text-[24px] font-semibold leading-8 tracking-[-0.015em]">{amending ? 'Amend ISF' : isEdit ? 'Edit ISF filing' : 'New ISF filing'}</h1>
          {/* Autosave indicator (audit Phase 8.2), only in edit mode. */}
          {isEdit && autosave.isSaving && (
            <span className="inline-flex items-center gap-1.5 text-[12.5px] text-muted-foreground">
              <Loader2 className="h-3 w-3 animate-spin motion-reduce:animate-none" />
              Saving…
            </span>
          )}
          {isEdit && !autosave.isSaving && savedRecentlyAt && (
            <span className="inline-flex items-center gap-1.5 text-[12.5px] text-done">
              <Check className="h-3 w-3" />
              Saved
            </span>
          )}
          {isEdit && autosave.error && (
            <span className="inline-flex items-center gap-1.5 text-[12.5px] text-urgent">
              <AlertCircle className="h-3 w-3" />
              {saveErrorText(autosave.error)}
            </span>
          )}
          {canUseDocuments && !documentsOpen && (
            <Button type="button" variant="outline" size="sm" className="ml-auto gap-1.5" onClick={() => setDocumentsOpen('choose')}>
              <FileText className="h-3.5 w-3.5" aria-hidden />{isEdit ? 'Fill from documents' : 'Start from documents'}
            </Button>
          )}
        </div>
      </header>

      {proposal && !rejectedUsed && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl bg-info-tint p-4">
          <p className="min-w-0 flex-1 basis-64 break-words text-[13px]">
            This form shows the version CBP holds. {proposal.status === 'RETURNED'
              ? `${proposal.decidedByName ?? 'An approver'} sent the last changes back: ${proposal.note}`
              : `The changes ${proposal.requestedByName} asked approval for are not on it. Asking again with other changes replaces that request.`}
          </p>
          <Button type="button" variant="outline" size="sm" onClick={() => {
            setForm(formFromFiling({ ...baseRef.current!, ...proposal.proposed!.edits } as Filing));
            setErrors({});
            setRejectedUsed(true);
          }}>
            Use those changes
          </Button>
        </div>
      )}

      {amending && existing?.rejectedChanges && !rejectedUsed && !proposal && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl bg-info-tint p-4">
          <p className="min-w-0 flex-1 basis-64 text-[13px]">
            This form shows the version CBP holds. CBP rejected the last changes sent; you can put them back on the form and correct them.
          </p>
          <Button type="button" variant="outline" size="sm" onClick={() => {
            setForm(formFromFiling({ ...baseRef.current!, ...existing.rejectedChanges } as Filing));
            setErrors({});
            setRejectedUsed(true);
          }}>
            Use the rejected changes
          </Button>
        </div>
      )}

      {fromDocuments && !documentsBannerHidden && !documentsOpen && (
        <div className="flex items-start gap-3 rounded-xl bg-info-tint p-4">
          <FileText className="mt-0.5 h-4 w-4 shrink-0 text-info" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="text-[13px] font-medium text-foreground">
              {fromDocuments.applied} {fromDocuments.applied === 1 ? 'value' : 'values'} filled from {fromDocuments.documents} {fromDocuments.documents === 1 ? 'document' : 'documents'}
            </p>
            <p className="mt-0.5 text-[12.5px] leading-snug text-foreground/75">
              {fromDocuments.kept > 0 && `${fromDocuments.kept} ${fromDocuments.kept === 1 ? 'field' : 'fields'} already had a value and ${fromDocuments.kept === 1 ? 'was' : 'were'} left as ${fromDocuments.kept === 1 ? 'it was' : 'they were'}. `}
              {isEdit
                ? `Check each step. ${fromDocuments.recorded ? 'The documents are attached to this filing' : 'The documents could not be attached to this filing'}, and the draft saves as you edit. Nothing has been sent to CBP.`
                : 'Check each step before you create the filing. Nothing has been saved or sent.'}
            </p>
          </div>
          <Button variant="ghost" size="sm" onClick={() => setDocumentsOpen({ review: fromDocuments.extractionId })} className="h-7 shrink-0 text-[12.5px] text-foreground/75 hover:text-foreground">
            Review again
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setDocumentsBannerHidden(true)} className="h-7 shrink-0 text-[12.5px] text-foreground/75 hover:text-foreground">
            <X className="mr-1 h-3.5 w-3.5" /> Dismiss
          </Button>
        </div>
      )}

      {/* Filled from documents earlier (an earlier visit to this draft, or a dismissed banner): the review is still there. */}
      {canUseDocuments && reviewId && (!fromDocuments || documentsBannerHidden) && !documentsOpen && (() => {
        const count = review.data?.documents.length ?? earlierReview?.documents.length ?? 0;
        return (
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-muted-foreground">
            <FileText className="h-3.5 w-3.5 shrink-0" aria-hidden />
            <span>{count === 1 ? '1 document was' : `${count} documents were`} read for this filing.</span>
            <button type="button" onClick={() => setDocumentsOpen({ review: reviewId })} className="font-medium text-foreground underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none">
              Review them again
            </button>
          </p>
        );
      })()}

      {documentsOpen && (
        <section aria-labelledby="documents-title" className="min-w-0 rounded-xl border border-border/70 bg-card shadow-card">
          <div className="border-b border-border/70 px-5 pb-4 pt-5 sm:px-6">
            <h2 id="documents-title" className="text-[20px] font-semibold leading-7 tracking-[-0.01em]">{documentsOpen === 'choose' ? (isEdit ? 'Fill from documents' : 'Start from documents') : 'Documents read for this filing'}</h2>
            <p className="text-[13.5px] text-muted-foreground">We read the documents and show you each value with the place it came from. You decide what goes on the form.</p>
          </div>
          <DocumentExtraction
            key={documentsOpen === 'choose' ? 'choose' : documentsOpen.review}
            filingType={form.filingType} filingId={isEdit ? id : undefined}
            openId={documentsOpen === 'choose' ? undefined : documentsOpen.review} hideId={fromDocuments?.extractionId}
            onForm={onForm} onApply={applyFromDocuments} onClose={() => setDocumentsOpen(false)}
          />
        </section>
      )}

      {/* Pre-fill banner: copy varies by source kind. */}
      {sourceProvenance && !isEdit && (
        <div className="flex items-start gap-3 rounded-xl bg-info-tint p-4">
          <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-info" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="text-[13px] font-medium text-foreground">
              Started from {sourceProvenance.kind === 'filing' ? 'filing' : 'manifest query'}{' '}
              <Link to={sourceProvenance.url} className="font-mono underline-offset-2 hover:underline">
                {sourceProvenance.label}
              </Link>
            </p>
            <p className="mt-0.5 text-[12.5px] leading-snug text-foreground/75">
              {sourceProvenance.kind === 'filing'
                ? 'We carried over parties, bond, vessel and the first commodity. Bills, voyage, dates and containers are blank, because they must be unique to each shipment.'
                : 'We carried over the bill, carrier, port of unlading and arrival date. Importer, consignee, parties, bond, vessel and commodities still need to be filled in.'}
            </p>
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setSourceProvenance(null);
              setSearchParams(p => {
                p.delete('fromFiling');
                p.delete('fromManifestQuery');
                return p;
              }, { replace: true });
              setForm(initialForm());
            }}
            className="h-7 shrink-0 text-[12.5px] text-foreground/75 hover:text-foreground"
          >
            <X className="mr-1 h-3.5 w-3.5" /> Clear
          </Button>
        </div>
      )}

      <section aria-labelledby="step-title" hidden={!!documentsOpen} className="min-w-0 rounded-xl border border-border/70 bg-card shadow-card">
        <StepProgress steps={STEPS} current={step} onSelect={setStep} />
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-1 border-b border-border/70 px-5 pb-4 pt-5 sm:px-6">
          <div className="min-w-0">
            <p className="text-[12.5px] tabular-nums text-muted-foreground md:hidden">Step {step + 1} of {STEPS.length}</p>
            <h2 id="step-title" className="text-[20px] font-semibold leading-7 tracking-[-0.01em]">{STEPS[step].label}</h2>
            <p className="text-[13.5px] text-muted-foreground">{STEPS[step].desc}</p>
          </div>
          <p className="text-[12.5px] tabular-nums text-muted-foreground" aria-label="Form completion"><span className="font-medium text-foreground">{progress}%</span> filled in</p>
        </div>
        <div ref={stepRef} className="px-5 py-6 sm:px-6">
          {stepContent[step]()}
        </div>
          {(submitError || Object.keys(errors).length > 0) && (
            <div role="alert" className="flex items-start gap-2 border-t border-border/70 px-5 py-3 text-[13px] text-urgent sm:px-6">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              <div className="min-w-0 break-words">
                {submitError
                  ? submitError.map((line, i) => <p key={i} className={cn(i === 0 && 'font-medium')}>{line}</p>)
                  : <p className="font-medium">{Object.keys(errors).length === 1 ? '1 field needs' : `${Object.keys(errors).length} fields need`} attention before you continue.</p>}
              </div>
            </div>
          )}
          <div className="flex items-center justify-between gap-3 border-t border-border/70 px-5 py-4 sm:px-6">
            <Button variant="outline" onClick={goBack} disabled={step === 0}>
              <ArrowLeft className="mr-2 h-4 w-4" /> Back
            </Button>
            {step < STEPS.length - 1 ? (
              <Button onClick={goNext}>
                Next <ArrowRight className="ml-2 h-4 w-4" />
              </Button>
            ) : amending ? (
              <Button onClick={reviewAmendment} disabled={amendFiling.isPending}>Review amendment</Button>
            ) : (
              <Button onClick={handleSubmit} disabled={isSaving} className="min-w-[180px]">
                {isSaving ? (
                  <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Saving...</>
                ) : (
                  <><CheckCircle2 className="mr-2 h-4 w-4" /> {isEdit ? 'Save Changes' : 'Create ISF Filing'}</>
                )}
              </Button>
            )}
          </div>
      </section>

      {amending && existing && amendment && (
        <TransmitConfirmDialog
          open={amendOpen}
          onOpenChange={setAmendOpen}
          filings={[existing]}
          actionLabel="Send this amendment to CBP"
          onConfirm={sendAmendment}
          pending={amendFiling.isPending}
          changes={amendment.changes}
          approval={approval}
        />
      )}
    </div>
    </SourceNotesProvider>
  );
}
