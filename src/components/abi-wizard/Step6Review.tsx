/**
 * Step 6 — Review & Submit
 *
 * Read-only summary of the drafted ABI document. Runs a lightweight
 * client-side validation of the required scalars (the server enforces the
 * full Zod schema at transmit time). The parent wizard reads validation via
 * the exported `validateAbiDraft` helper to gate the Transmit button.
 */
import {
  CheckCircle2, AlertCircle, FileCheck, Package, Receipt, Scale, Users,
  Landmark, Loader2, RefreshCw,
} from '@/components/icons';
import type { ABIDocumentDraft, AbiDocument, DutyEstimateResult, HtsUnitsByNumber } from '@/api/client';
import { useDutyEstimate } from '@/hooks/useAbiDocument';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { SectionHeader } from './shared';
import { InvoiceSummary, declaredTotal } from './InvoiceSummary';
import { CbpPreflightCard } from './CbpPreflightCard';
import { manufacturerProblem, sellerComplete, currencyDiffers, isManifestUnit, isPartyNumber, needsForeignPortOfLading } from './validators';
import { bondTypeName, entryTypeName, paymentTypeName, portName, stateName, transportName, unitName } from './codeNames';
import { readBills, vesselNameError } from './bills';
import { quantityErrors, quantityLabel } from './quantities';
import { iorStatusLabel } from './IorDeclarationFields';
import { EntryTariffReview } from './EntryTariffReview';
import { FdaReview } from './fda/FdaReview';

export interface ValidationResult {
  valid: boolean;
  missing: string[];
  /** Of those, what only the summary needs. */
  summaryOnly: string[];
}

/**
 * Lightweight scalar-required validation. Mirrors the required fields in
 * `abiDocumentBodySchema` at server/src/schemas/abiDocument.ts.
 */
export function validateAbiDraft(draft: ABIDocumentDraft, units: HtsUnitsByNumber = {}): ValidationResult {
  const missing: string[] = [];
  const summaryOnly: string[] = [];
  /** What a release can go without (entries/release.ts: SUMMARY_ONLY). */
  const later = (field: string) => { missing.push(field); summaryOnly.push(field); };

  if (!draft.entryType) missing.push('Entry Type');
  if (!draft.modeOfTransport) missing.push('Mode of Transport');
  if (!draft.entryNumber) {
    missing.push('Entry Number');
  } else if (!/^[A-Z0-9-]{9,13}$/.test(draft.entryNumber)) {
    missing.push('Entry Number (9–13 alphanumeric chars; hyphens allowed)');
  }

  if (!draft.dates?.entryDate) later('Entry Date');
  if (!draft.dates?.importDate) later('Import Date');
  if (!draft.dates?.arrivalDate) later('Arrival Date');

  if (!draft.location?.portOfEntry) missing.push('Port of Entry');
  if (!draft.location?.destinationStateUS) later('Destination State');

  if (!draft.ior?.number) missing.push('IOR Number');
  else if (!isPartyNumber(draft.ior.number)) missing.push('IOR Number format, for example 12-3456789');
  if (!draft.ior?.name) missing.push('IOR Name');
  if (draft.ior?.usImporterOfRecord === undefined) missing.push('Importer of record status (U.S. or foreign)');
  else if (draft.ior.usImporterOfRecord && !draft.ior.usIorAttested) missing.push('U.S. importer of record confirmation');

  if (!draft.bond?.type) missing.push('Bond Type');
  if (!draft.bond?.suretyCode) missing.push('Bond Surety Code');
  if (draft.bond?.type === '9' && !draft.bond.stbAmount) missing.push('Single Transaction Bond Amount');
  if (!draft.bond?.taxId) missing.push('Bond Tax ID');

  if (draft.payment?.typeCode === undefined || draft.payment?.typeCode === null) {
    later('Payment Type');
  }
  const paymentType = draft.payment?.typeCode;
  const statement = paymentType !== undefined && paymentType !== null && paymentType !== 1;
  const monthly = paymentType === 6 || paymentType === 7 || paymentType === 8;
  if (monthly && !draft.payment?.periodicStatementMonth) later('Statement Month');
  if (!statement) {
    // Individual payment (type 1): no statement fields.
  } else if (!draft.payment?.preliminaryStatementDate) {
    later('Preliminary Statement Date');
  } else if (
    draft.dates?.entryDate &&
    draft.payment.preliminaryStatementDate < draft.dates.entryDate
  ) {
    later('Preliminary Statement Date must be on or after the Entry Date');
  }

  if (!draft.firms) later('FIRMS Code');

  const c = draft.entryConsignee;
  if (!c?.name) missing.push('Consignee Name');
  if (!c?.taxId) {
    missing.push('Consignee Tax ID');
  } else if (!isPartyNumber(c.taxId)) {
    missing.push('Consignee Tax ID format, for example 12-3456789');
  }
  if (!c?.address) missing.push('Consignee Address');
  if (!c?.city) missing.push('Consignee City');
  if (!c?.state) missing.push('Consignee State');
  if (!c?.postalCode) missing.push('Consignee Postal Code');
  if (!c?.country) missing.push('Consignee Country');

  const m = draft.manifest?.[0];
  if (!m) {
    missing.push('Manifest');
  } else {
    if (!m.bill?.type) missing.push('Bill Type');
    if (!m.bill?.mBOL) missing.push('Master BOL');
    if (!m.bill?.hBOL) missing.push('House BOL (use Master BOL value if no separate house bill)');
    const { master, house } = readBills(draft);
    if (master?.error) missing.push('Master bill issuer (SCAC)');
    if (house?.error) missing.push('House bill issuer (SCAC)');
    if (!m.carrier?.code) missing.push('Carrier SCAC');
    const vessel = vesselNameError(draft);
    if (vessel) missing.push(vessel === 'long' ? 'Vessel name (20 characters at most)' : 'Vessel name');
    if (!m.ports?.portOfUnlading) later('Port of Unlading');
    if (!m.ports?.foreignPortOfLading && needsForeignPortOfLading(draft)) later('Foreign Port of Lading');
    if (!m.quantity) missing.push('Manifest Quantity');
    if (!m.quantityUOM) {
      later('Manifest Quantity UOM');
    } else if (!isManifestUnit(m.quantityUOM)) {
      later(`Manifest quantity unit (${m.quantityUOM} is not one of CBP's packaging codes)`);
    }

    const invoices = m.invoices ?? [];
    if (invoices.length === 0) {
      missing.push('At least one invoice');
    } else {
      invoices.forEach((inv, i) => {
        const prefix = `Invoice ${i + 1}`;
        if (!inv?.purchaseOrder) later(`${prefix}: Purchase Order`);
        if (!inv?.invoiceNumber) later(`${prefix}: Invoice Number`);
        if (!inv?.exportDate) later(`${prefix}: Export Date`);
        if (!inv?.relatedParties) later(`${prefix}: Related parties, Yes or No`);
        if (!inv?.countryOfExport) later(`${prefix}: Country of Export`);
        if (!inv?.currency) missing.push(`${prefix}: Currency`);

        const items = inv?.items ?? [];
        if (items.length === 0) {
          missing.push(`${prefix}: at least one item`);
        } else {
          items.forEach((it, j) => {
            const ipref = `${prefix} Item ${j + 1}`;
            if (!it?.sku) later(`${ipref}: SKU`);
            if (!it?.htsNumber || !/^\d{10}$/.test(it.htsNumber)) {
              missing.push(`${ipref}: HTS (10 digits)`);
            }
            if (!it?.description) missing.push(`${ipref}: Description`);
            if (!it?.origin?.country) missing.push(`${ipref}: Country of Origin`);
            if (it?.values?.totalValueOfGoods === undefined) {
              missing.push(`${ipref}: Total Value`);
            }
            if (currencyDiffers(inv, it)) missing.push(`${ipref}: Currency differs from the invoice`);
            const tariffUnits = units[it?.htsNumber ?? ''];
            const quantities = quantityErrors(it ?? {}, tariffUnits);
            if (quantities.quantity1) later(`${ipref}: ${quantityLabel(tariffUnits, 0)}`);
            if (quantities.quantity2) later(`${ipref}: ${quantityLabel(tariffUnits, 1)}`);
            if (!it?.weight?.gross) later(`${ipref}: Gross Weight`);
            if (!(it?.parties?.length)) missing.push(`${ipref}: at least one party`);
            else if (manufacturerProblem(it.parties)) missing.push(`${ipref}: ${manufacturerProblem(it.parties)}`);
          });
        }
      });
    }
  }

  const allItems = (draft.manifest ?? []).flatMap((x) => (x?.invoices ?? []).flatMap((inv) => inv?.items ?? []));
  if (draft.entryType !== '86' && allItems.length > 0 && !sellerComplete(allItems as Parameters<typeof sellerComplete>[0])) {
    missing.push('Seller with its name, street, city and country');
  }

  return { valid: missing.length === 0, missing, summaryOnly };
}

function fmtDate(yyyymmdd?: string | null): string {
  if (!yyyymmdd || yyyymmdd.length !== 8) return '—';
  return `${yyyymmdd.slice(0, 4)}-${yyyymmdd.slice(4, 6)}-${yyyymmdd.slice(6, 8)}`;
}

interface Props {
  value: ABIDocumentDraft;
  onChange: (patch: ABIDocumentDraft) => void;
  doc?: AbiDocument;
  htsUnits?: HtsUnitsByNumber;
  /** Only the cargo release goes now: what the summary still needs can wait. */
  releaseOnly?: boolean;
}

export default function Step6Review({ value, onChange, doc, htsUnits, releaseOnly = false }: Props) {
  const validation = validateAbiDraft(value, htsUnits);
  const estimate = useDutyEstimate(doc?.id).data;
  const manifest = value.manifest?.[0];
  const invoices = manifest?.invoices ?? [];

  const invoiceCount = invoices.length;
  const itemCount = invoices.reduce((sum, inv) => sum + (inv?.items?.length ?? 0), 0);
  // Declared related-party transactions get called out below — CBP treats
  // this as a valuation-review flag, so a filer should see it before
  // transmitting rather than discover it in a CF28.
  const relatedInvoices = invoices.filter((inv) => inv?.relatedParties === 'Y');

  // Total gross weight, normalized to KG.
  const totalWeightKg = invoices.reduce((sum, inv) => {
    return sum + (inv?.items ?? []).reduce((s, it) => {
      const gross = parseFloat(it?.weight?.gross ?? '') || 0;
      const uom = it?.weight?.uom ?? 'K';
      const kg = uom === 'L' ? gross * 0.45359237 : gross;
      return s + kg;
    }, 0);
  }, 0);

  return (
    <div className="space-y-6">
      <SectionHeader
        icon={<FileCheck className="h-4 w-4 text-primary" />}
        title="Review & transmit"
        description={releaseOnly ? 'Check the release, then send it. The summary goes later.' : 'Verify the summary below, then save as draft or transmit to CBP.'}
      />
      {doc?.id && <CbpPreflightCard docId={doc.id} release={releaseOnly} />}

      {/* Totals grid */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Card>
          <CardContent className="p-4">
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Receipt className="h-3.5 w-3.5" /> Invoices
            </div>
            <p className="text-2xl font-bold mt-1">{invoiceCount}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Package className="h-3.5 w-3.5" /> Line items
            </div>
            <p className="text-2xl font-bold mt-1">{itemCount}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              Total declared value
            </div>
            <p className="text-2xl font-bold mt-1">{declaredTotal(value, estimate)}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Scale className="h-3.5 w-3.5" /> Total weight
            </div>
            <p className="text-2xl font-bold mt-1">
              {totalWeightKg.toLocaleString('en-US', { maximumFractionDigits: 0 })} kg
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Related-party declaration — a valuation-review flag worth seeing */}
      {relatedInvoices.length > 0 && (
        <div className="rounded-lg border border-sky-500/30 bg-sky-500/5 p-4 flex items-start gap-3">
          <Users className="h-5 w-5 text-sky-600 dark:text-sky-400 mt-0.5 shrink-0" />
          <div>
            <p className="text-sm font-semibold text-sky-700 dark:text-sky-300">
              Related-party transaction declared
              {invoiceCount > 1 && ` on ${relatedInvoices.length} of ${invoiceCount} invoices`}
            </p>
            <p className="text-xs text-muted-foreground mt-0.5">
              You&apos;ve declared that buyer and seller are related under 19 CFR
              152.102(g). CBP may review whether the transaction value is
              acceptable. Keep your transfer-pricing support on file.
            </p>
          </div>
        </div>
      )}

      {/* Estimated duties & fees — the number a filer signs for */}
      <DutyEstimateCard docId={doc?.id} />
      <FdaReview draft={value} />
      <EntryTariffReview docId={doc?.id} value={value} onChange={onChange} />

      {/* Validation block */}
      {releaseOnly ? (
        validation.summaryOnly.length > 0 && (
          <p className="rounded-lg border px-4 py-3 text-[13px]">
            <span className="font-semibold">For the summary later: {validation.summaryOnly.length} field{validation.summaryOnly.length === 1 ? '' : 's'} to fill in.</span>{' '}
            {validation.summaryOnly.slice(0, 8).join(', ')}{validation.summaryOnly.length > 8 ? ` and ${validation.summaryOnly.length - 8} more` : ''}.
          </p>
        )
      ) : validation.valid ? (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-4 flex items-start gap-3">
          <CheckCircle2 className="h-5 w-5 text-done mt-0.5 shrink-0" />
          <div>
            <p className="text-sm font-semibold text-done">
              Every field is filled in
            </p>
            <p className="text-xs text-muted-foreground mt-0.5">
              The check against CBP&apos;s rules is at the top of this page. After CBP accepts it,
              you can still replace {doc?.cargoRelease?.live ? 'it' : 'or delete it at CBP while CBP allows it'}.
            </p>
          </div>
        </div>
      ) : (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-4">
          <div className="flex items-start gap-3">
            <AlertCircle className="h-5 w-5 text-soon mt-0.5 shrink-0" />
            <div className="flex-1">
              <p className="text-sm font-semibold text-soon">
                {validation.missing.length} field{validation.missing.length === 1 ? '' : 's'} still required
              </p>
              <p className="text-xs text-muted-foreground mt-0.5">
                Transmitting is disabled until these are filled in. You can still save the
                current state as a draft.
              </p>
              <ul className="mt-3 flex flex-wrap gap-1.5">
                {validation.missing.slice(0, 40).map((m) => (
                  <li key={m}>
                    <Badge variant="outline" className="text-xs font-normal border-amber-500/40">
                      {m}
                    </Badge>
                  </li>
                ))}
                {validation.missing.length > 40 && (
                  <Badge variant="outline" className="text-xs font-normal">
                    +{validation.missing.length - 40} more
                  </Badge>
                )}
              </ul>
            </div>
          </div>
        </div>
      )}

      <InvoiceSummary draft={value} estimate={estimate} />

      {/* Shipment summary card */}
      <Card>
        <CardContent className="p-4 space-y-3">
          <h4 className="text-sm font-semibold">Shipment</h4>
          <dl className="grid grid-cols-2 md:grid-cols-4 gap-x-4 gap-y-2 text-xs">
            <div>
              <dt className="text-muted-foreground">Entry Type</dt>
              <dd className="font-medium">{entryTypeName(value.entryType)}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Transport</dt>
              <dd className="font-medium">{transportName(value.modeOfTransport)}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Port of Entry</dt>
              <dd className="font-medium">{portName(value.location?.portOfEntry)}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Destination</dt>
              <dd className="font-medium">{stateName(value.location?.destinationStateUS)}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Entry Date</dt>
              <dd className="font-medium">{fmtDate(value.dates?.entryDate)}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Import Date</dt>
              <dd className="font-medium">{fmtDate(value.dates?.importDate)}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Arrival Date</dt>
              <dd className="font-medium">{fmtDate(value.dates?.arrivalDate)}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">FIRMS</dt>
              <dd className="font-medium">{value.firms ?? '—'}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">MBOL</dt>
              <dd className="font-medium">{manifest?.bill?.mBOL ?? '—'}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">HBOL</dt>
              <dd className="font-medium">{manifest?.bill?.hBOL || '—'}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Carrier</dt>
              <dd className="font-medium">{manifest?.carrier?.code ?? '—'}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Quantity</dt>
              <dd className="font-medium">{manifest?.quantity ? `${manifest.quantity} ${unitName(manifest.quantityUOM)}` : '—'}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Unlading Port</dt>
              <dd className="font-medium">{portName(manifest?.ports?.portOfUnlading)}</dd>
            </div>
          </dl>
        </CardContent>
      </Card>

      {/* IOR + Consignee */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <Card>
          <CardContent className="p-4 space-y-2">
            <h4 className="text-sm font-semibold">Importer of Record</h4>
            <p className="text-sm">{value.ior?.name ?? '—'}</p>
            <p className="text-xs text-muted-foreground">{value.ior?.number ?? '—'}</p>
            <p className="text-xs">
              {iorStatusLabel(value.ior) ?? <span className="text-urgent">Status not chosen</span>}
              {value.ior?.brokerActingAsIor && (
                <span className="text-muted-foreground">
                  {' · '}Broker is IOR{value.ior.principalOnPoa ? <> for <span className="font-mono">{value.ior.principalOnPoa}</span></> : ''}
                </span>
              )}
            </p>
            <div className="pt-2 border-t grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
              <div>
                <dt className="text-muted-foreground">Bond</dt>
                <dd className="font-medium">{bondTypeName(value.bond?.type)}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Payment</dt>
                <dd className="font-medium">{paymentTypeName(value.payment?.typeCode)}</dd>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4 space-y-1">
            <h4 className="text-sm font-semibold">Consignee</h4>
            <p className="text-sm">{value.entryConsignee?.name ?? '—'}</p>
            <p className="text-xs text-muted-foreground">
              {[
                value.entryConsignee?.address,
                value.entryConsignee?.city,
                value.entryConsignee?.state,
                value.entryConsignee?.postalCode,
                value.entryConsignee?.country,
              ]
                .filter(Boolean)
                .join(', ') || '—'}
            </p>
          </CardContent>
        </Card>
      </div>

      {doc && (
        <p className="text-xs text-muted-foreground">
          Last saved {new Date(doc.updatedAt).toLocaleString()} ·
          Draft ID {doc.id.slice(0, 8)}…
        </p>
      )}
    </div>
  );
}

// ─── Estimated duties & fees ─────────────────────────────────────────
//
// Priced server-side on the native engine (same math a native transmit
// would carry) from the last SAVED payload. Autosave invalidation keeps
// it current; the refresh button covers "I don't trust it" moments.

const fmtCents = (cents: number) =>
  (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });

/** Humanize a dot-path issue field ("manifest.0.invoices.0.items.1.htsNumber"). */
function humanizeIssueField(field: string): string {
  if (!field) return 'Draft';
  return field
    .split('.')
    .map((seg) => (/^\d+$/.test(seg) ? `#${Number(seg) + 1}` : seg
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/^./, (c) => c.toUpperCase())))
    .join(' › ');
}

function DutyEstimateCard({ docId }: { docId?: string }) {
  const estimate = useDutyEstimate(docId);

  return (
    <Card>
      <CardContent className="p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Landmark className="h-4 w-4 text-primary" />
            <h4 className="text-sm font-semibold">Estimated duties &amp; fees</h4>
          </div>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-xs"
            onClick={() => estimate.refetch()}
            disabled={!docId || estimate.isFetching}
          >
            {estimate.isFetching ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            <span className="ml-1.5">Recalculate</span>
          </Button>
        </div>

        {!docId || estimate.isLoading ? (
          <div className="space-y-2">
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-8 w-40" />
          </div>
        ) : estimate.isError ? (
          <p className="text-xs text-muted-foreground">
            Couldn&apos;t reach the duty engine. Use Recalculate to retry.
          </p>
        ) : estimate.data ? (
          <DutyEstimateBody result={estimate.data} />
        ) : null}
      </CardContent>
    </Card>
  );
}

/** 99038803 -> 9903.88.03; 8507600030 -> 8507.60.0030. */
function fmtHtsNumber(n: string): string {
  return `${n.slice(0, 4)}.${n.slice(4, 6)}.${n.slice(6)}`;
}

function DutyEstimateBody({ result }: { result: DutyEstimateResult }) {
  // Explicit comparison: the app tsconfig runs non-strict, where truthiness
  // checks don't narrow boolean-literal discriminants.
  if (result.estimable === false) {
    return (
      <div className="space-y-2">
        <p className="text-xs text-muted-foreground">
          Not enough of the filing is complete to price it yet. Duties and fees
          will appear once these are resolved:
        </p>
        <ul className="flex flex-wrap gap-1.5">
          {result.issues.slice(0, 12).map((issue, i) => (
            <li key={`${issue.field}-${i}`}>
              <Badge
                variant="outline"
                className="text-xs font-normal"
                title={issue.message}
              >
                {humanizeIssueField(issue.field)}
              </Badge>
            </li>
          ))}
          {result.issues.length > 12 && (
            <Badge variant="outline" className="text-xs font-normal">
              +{result.issues.length - 12} more
            </Badge>
          )}
        </ul>
      </div>
    );
  }

  const { totals } = result;
  // Fee classes beyond MPF/HMF (informal 311, mail 496…) shown by label.
  const otherFees = totals.fees.filter(
    (f) => f.classCode !== '499' && f.classCode !== '501',
  );

  return (
    <div className="space-y-3">
      <dl className="space-y-1.5 text-sm">
        <div className="flex items-center justify-between">
          <dt className="text-muted-foreground">Duty</dt>
          <dd className="font-medium tabular-nums">{fmtCents(totals.dutyCents)}</dd>
        </div>
        {totals.mpfCents > 0 && (
          <div className="flex items-center justify-between">
            <dt className="text-muted-foreground">Merchandise Processing Fee</dt>
            <dd className="font-medium tabular-nums">{fmtCents(totals.mpfCents)}</dd>
          </div>
        )}
        {totals.hmfCents > 0 && (
          <div className="flex items-center justify-between">
            <dt className="text-muted-foreground">Harbor Maintenance Fee</dt>
            <dd className="font-medium tabular-nums">{fmtCents(totals.hmfCents)}</dd>
          </div>
        )}
        {otherFees.map((fee) => (
          <div key={fee.classCode} className="flex items-center justify-between">
            <dt className="text-muted-foreground">{fee.label}</dt>
            <dd className="font-medium tabular-nums">{fmtCents(fee.amountCents)}</dd>
          </div>
        ))}
        {totals.adCvdCents > 0 && (
          <div className="flex items-center justify-between">
            <dt className="text-muted-foreground">AD/CVD deposits</dt>
            <dd className="font-medium tabular-nums">{fmtCents(totals.adCvdCents)}</dd>
          </div>
        )}
      </dl>
      {result.lines.some((l) => l.tariffs.length > 1) && (
        <details className="rounded-md border bg-muted/20 px-3 py-2 text-sm">
          <summary className="cursor-pointer text-xs font-medium text-muted-foreground">Duty by line and tariff number</summary>
          <ul className="mt-2 space-y-2">
            {result.lines.map((line) => (
              <li key={line.lineNumber}>
                <div className="text-xs text-muted-foreground">Line {line.lineNumber}</div>
                <dl className="mt-0.5 space-y-0.5">
                  {line.tariffs.map((t) => (
                    <div key={t.htsNumber} className="flex items-center justify-between gap-3">
                      <dt className="font-mono text-xs">{fmtHtsNumber(t.htsNumber)}</dt>
                      <dd className="tabular-nums text-xs">{fmtCents(t.dutyCents)}</dd>
                    </div>
                  ))}
                </dl>
              </li>
            ))}
          </ul>
        </details>
      )}
      <div className="flex items-baseline justify-between border-t pt-2">
        <span className="text-sm font-semibold">Estimated total</span>
        <span className="text-2xl font-bold tabular-nums">
          {fmtCents(totals.totalCents)}
        </span>
      </div>
      <p className="text-[13px]">
        This estimate includes only the tariff numbers on this entry. Check additional tariffs below to look for missing ones.
      </p>
      <p className="text-[11px] text-muted-foreground">
        Estimate priced by the MyCargoLens duty engine from current USITC rates
        (CBP assesses the final amounts at liquidation). Rate date:{' '}
        {fmtDate(result.applicabilityDate)}.
      </p>
    </div>
  );
}
