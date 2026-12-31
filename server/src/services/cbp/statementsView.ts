/**
 * What people read of CBP statements (docs/specs/cbp-ach.md, task 4).
 * Read only. A customer reads only statements assigned to its org; staff
 * read any, held ones too. Amounts are cents as numbers; null is "CBP left
 * it blank". Nothing here carries a payer unit number: statements have none.
 */
import type { Prisma } from '@prisma/client';
import { prisma } from '../../config/database.js';
import { labelForFeeClass } from '../dutyEstimate.js';

const FEES: Record<string, string> = {
  '499': 'Merchandise processing fee (MPF)',
  '501': 'Harbor maintenance fee (HMF)',
};
const feeLabel = (classCode: string) => FEES[classCode] ?? labelForFeeClass(classCode);

const num = (v: bigint | null | undefined): number | null => (v === null || v === undefined ? null : Number(v));
const isoDay = (d: Date | null | undefined): string | null => (d ? d.toISOString().slice(0, 10) : null);
const STATUS: Record<string, string> = { PRELIMINARY: 'Preliminary', FINAL: 'Paid' };

type Fee = { classCode: string; cents: number };
const feesOf = (json: Prisma.JsonValue): Array<Fee & { label: string }> =>
  (Array.isArray(json) ? (json as unknown as Fee[]) : []).map((f) => ({ classCode: f.classCode, label: feeLabel(f.classCode), cents: f.cents }));

const entrySelect = {
  id: true, entryFilerCode: true, entryNumber: true, abiDocumentId: true, importerNumber: true, entryType: true, brokerReference: true,
  dutyCents: true, taxCents: true, deferredTax: true, addCents: true, cvdCents: true,
  payIndicator: true, addIndicator: true, cvdIndicator: true, paymentTypeIndicator: true, fees: true, deletedAt: true, deletedSource: true,
} satisfies Prisma.CbpStatementEntrySelect;
type EntryRow = Prisma.CbpStatementEntryGetPayload<{ select: typeof entrySelect }>;

/**
 * What CBP lists for this entry on the statement: duty, the tax not
 * deferred, fees, and AD/CVD unless covered by bond (indicator N).
 */
function lineCents(e: EntryRow): number {
  const fees = feesOf(e.fees).reduce((s, f) => s + f.cents, 0);
  return (num(e.dutyCents) ?? 0) + (e.deferredTax ? 0 : num(e.taxCents) ?? 0) + fees
    + (e.addIndicator === 'N' ? 0 : num(e.addCents) ?? 0) + (e.cvdIndicator === 'N' ? 0 : num(e.cvdCents) ?? 0);
}

function entryView(e: EntryRow) {
  return {
    id: e.id,
    entryNumber: `${e.entryFilerCode}-${e.entryNumber.slice(0, 7)}-${e.entryNumber.slice(7)}`,
    abiDocumentId: e.abiDocumentId,
    importerNumber: e.importerNumber,
    entryType: e.entryType,
    brokerReference: e.brokerReference,
    dutyCents: num(e.dutyCents),
    taxCents: num(e.taxCents),
    deferredTax: e.deferredTax,
    addCents: num(e.addCents),
    cvdCents: num(e.cvdCents),
    addIndicator: e.addIndicator,
    cvdIndicator: e.cvdIndicator,
    payIndicator: e.payIndicator,
    fees: feesOf(e.fees),
    lineCents: lineCents(e),
    deleted: !!e.deletedAt,
    deletedSource: e.deletedSource,
  };
}

const listSelect = {
  id: true, statementNumber: true, kind: true, stage: true, version: true, printDate: true, dueDate: true,
  amountDueCents: true, amountPaidCents: true, orgId: true, heldReason: true, filerCode: true, updatedAt: true,
  _count: { select: { entries: { where: { deletedAt: null } } } },
  onMonthly: { select: { monthly: { select: { id: true, statementNumber: true, dueDate: true, orgId: true } } }, take: 1 },
} satisfies Prisma.CbpStatementSelect;
type ListRow = Prisma.CbpStatementGetPayload<{ select: typeof listSelect }>;

function listView(s: ListRow, staff = false) {
  const monthly = s.onMonthly[0]?.monthly;
  // A customer is pointed only to a monthly statement that is its own.
  const shownMonthly = monthly && (staff || monthly.orgId === s.orgId) ? monthly : null;
  return {
    id: s.id,
    statementNumber: s.statementNumber,
    kind: s.kind,
    stage: s.stage,
    status: STATUS[s.stage] ?? s.stage,
    changed: s.version > 1,
    printDate: isoDay(s.printDate),
    dueDate: isoDay(s.dueDate),
    amountDueCents: num(s.amountDueCents),
    amountPaidCents: num(s.amountPaidCents),
    entries: s._count.entries,
    onMonthly: shownMonthly ? { id: shownMonthly.id, statementNumber: shownMonthly.statementNumber, dueDate: isoDay(shownMonthly.dueDate) } : null,
    updatedAt: s.updatedAt.toISOString(),
  };
}

/** The org's statements, newest printed first. */
export async function listStatements(orgId: string, environment: string) {
  const rows = await prisma.cbpStatement.findMany({ where: { orgId, environment }, orderBy: [{ printDate: 'desc' }, { createdAt: 'desc' }], take: 500, select: listSelect });
  return rows.map((r) => listView(r));
}

async function detail(where: Prisma.CbpStatementWhereInput, staff: boolean) {
  const s = await prisma.cbpStatement.findFirst({
    where,
    select: {
      ...listSelect,
      processingPort: true,
      environment: true,
      preliminaryTotals: true,
      finalTotals: true,
      org: { select: { name: true } },
      entries: { select: { ...entrySelect, abiDocument: { select: { organization: { select: { name: true } } } } }, orderBy: [{ entryFilerCode: 'asc' }, { entryNumber: 'asc' }] },
      rollups: {
        select: { statementNumber: true, periodicDailyStatementId: true, presentationDate: true, amountCents: true, dutyCents: true, taxCents: true, fees: true, periodicDaily: { select: { orgId: true } } },
        orderBy: { statementNumber: 'asc' },
      },
    },
  });
  if (!s) return null;
  const live = s.entries.filter((e) => !e.deletedAt);
  // What the entry lines add up to; CBP's total is what is due.
  const entriesCents = live.filter((e) => e.payIndicator !== 'N').reduce((sum, e) => sum + lineCents(e), 0);
  const due = num(s.amountDueCents);
  const totals = (t: Prisma.JsonValue) => (t && typeof t === 'object' && !Array.isArray(t) ? { ...(t as Record<string, unknown>), fees: feesOf((t as { fees?: Prisma.JsonValue }).fees ?? []) } : null);
  return {
    ...listView(s, staff),
    filerCode: s.filerCode,
    processingPort: s.processingPort,
    preliminaryTotals: totals(s.preliminaryTotals),
    finalTotals: totals(s.finalTotals),
    entries: s.entries.map((e) => ({ ...entryView(e), ...(staff && { orgName: e.abiDocument?.organization.name ?? null }) })),
    entriesCents: s.kind === 'PERIODIC_MONTHLY' ? null : entriesCents,
    entriesAddUp: s.kind === 'PERIODIC_MONTHLY' || due === null ? null : entriesCents === due,
    periodicDaily: s.rollups.map((r) => ({
      statementNumber: r.statementNumber,
      // A customer is pointed only to its own statement.
      statementId: staff || r.periodicDaily?.orgId === s.orgId ? r.periodicDailyStatementId : null,
      presentationDate: isoDay(r.presentationDate),
      dutyCents: num(r.dutyCents),
      taxCents: num(r.taxCents),
      amountCents: num(r.amountCents),
      fees: feesOf(r.fees),
    })),
    ...(staff && { environment: s.environment, orgName: s.org?.name ?? null, heldReason: s.heldReason, version: s.version }),
  };
}

export const readStatement = (orgId: string, environment: string, id: string) => detail({ id, orgId, environment }, false);
export const readStatementAsStaff = (id: string) => detail({ id }, true);

/** The statements an entry of the org is on, newest first. Empty while its statement is held. */
export async function statementLinesOfEntry(orgId: string, environment: string, abiDocumentId: string) {
  const rows = await prisma.cbpStatementEntry.findMany({
    where: { abiDocumentId, abiDocument: { orgId }, statement: { orgId, environment } },
    select: { ...entrySelect, statement: { select: { id: true, statementNumber: true, kind: true, stage: true, version: true, printDate: true, amountDueCents: true } } },
    orderBy: { statement: { printDate: 'desc' } },
  });
  return rows.map((r) => ({
    statementId: r.statement.id,
    statementNumber: r.statement.statementNumber,
    kind: r.statement.kind,
    stage: r.statement.stage,
    status: STATUS[r.statement.stage] ?? r.statement.stage,
    changed: r.statement.version > 1,
    printDate: isoDay(r.statement.printDate),
    ...entryView(r),
  }));
}

/** Every statement in the environment, held ones first. */
export async function listStatementsAsStaff(environment: string) {
  const select = { ...listSelect, org: { select: { name: true } } };
  const [held, assigned] = await Promise.all([
    prisma.cbpStatement.findMany({ where: { environment, orgId: null }, orderBy: { createdAt: 'desc' }, take: 200, select }),
    prisma.cbpStatement.findMany({ where: { environment, orgId: { not: null } }, orderBy: { createdAt: 'desc' }, take: 200, select }),
  ]);
  return [...held, ...assigned].map((s) => ({ ...listView(s, true), held: !s.orgId, heldReason: s.heldReason, orgName: s.org?.name ?? null, filerCode: s.filerCode }));
}
