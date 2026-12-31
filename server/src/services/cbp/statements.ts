/**
 * CBP statements in: PF (daily and periodic daily) and MS (periodic
 * monthly), stored and matched to one customer (docs/specs/cbp-ach.md,
 * task 3). CBP sends these on its own, with no tag of ours.
 *
 * A statement belongs to the org whose entries are all on it (PF), or whose
 * periodic daily statements are all on it (MS). Otherwise it is held for
 * staff: stored with orgId null and a reason, and its message is left in the
 * list of messages that match no filing, so staff are told as for any other
 * (failingMessages.ts) and no customer sees it. So is any statement under
 * our own filer code: Sigma is never a customer's statement filer (D7).
 *
 * CBP sends a statement again when it is final, and when it changes (an
 * entry taken off, Q7, or a new total). The row keeps the latest; its
 * version goes up when what is due on it changed, so an authorization built
 * on an older version can be refused later (task 6).
 *
 * Storing does not depend on CBP_STATEMENTS: that switch decides who sees
 * statements, not whether we keep them.
 */
import type { Prisma } from '@prisma/client';
import { prisma } from '../../config/database.js';
import logger from '../../config/logger.js';
import { parseStatementBatch, type DeletedEntry, type Statement } from '../../abi-engine/statements/parser.js';
import type { InboundHandler, InboundRow } from './dispatcher.js';
import { cbpDate } from './responses.js';
import { SIGMA_FILER_CODE } from './filerIdentity.js';

type Tx = Prisma.TransactionClient;

export interface StoredStatement {
  id: string;
  statementNumber: string;
  orgId: string | null;
  heldReason: string | null;
}

const STATEMENT_APPS = ['PF', 'MS'];
const OUR_FILER_CODES = new Set([SIGMA_FILER_CODE]);

const cents = (n: number | undefined): bigint | null => (n === undefined ? null : BigInt(n));
const day = (mmddyy: string | undefined): Date | null => (mmddyy ? cbpDate(mmddyy) ?? null : null);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What is due on a statement, as text: a change raises its version. */
async function dueOn(tx: Tx, statementId: string): Promise<string> {
  const s = await tx.cbpStatement.findUniqueOrThrow({
    where: { id: statementId },
    select: {
      amountDueCents: true,
      entries: { where: { deletedAt: null }, select: { entryFilerCode: true, entryNumber: true, dutyCents: true, taxCents: true, payIndicator: true }, orderBy: [{ entryFilerCode: 'asc' }, { entryNumber: 'asc' }] },
      rollups: { select: { statementNumber: true, amountCents: true }, orderBy: { statementNumber: 'asc' } },
    },
  });
  return JSON.stringify(s, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
}

/** Entry numbers as abi_documents may hold them: XXX-NNNNNNN-N, or without the hyphens. */
const entryForms = (filer: string, number: string) => [`${filer}-${number.slice(0, 7)}-${number.slice(7)}`, `${filer}${number}`];

async function upsertEntries(tx: Tx, statementId: string, s: Statement): Promise<void> {
  const forms = s.entries.flatMap((e) => entryForms(e.entryFilerCode, e.entryNumber));
  const docs = forms.length ? await tx.abiDocument.findMany({ where: { entryNumber: { in: forms } }, select: { id: true, entryNumber: true } }) : [];
  const docOf = new Map(docs.map((d) => [d.entryNumber!.replace(/-/g, ''), d.id]));
  for (const e of s.entries) {
    const data = {
      abiDocumentId: docOf.get(`${e.entryFilerCode}${e.entryNumber}`) ?? null,
      port: e.port ?? null,
      importerNumber: e.importerNumber ?? null,
      entryType: e.entryType ?? null,
      brokerReference: e.brokerReference ?? null,
      dutyCents: cents(e.dutyCents),
      taxCents: cents(e.taxCents),
      deferredTax: e.deferredTax ?? null,
      addCents: cents(e.addCents),
      cvdCents: cents(e.cvdCents),
      paymentTypeIndicator: e.paymentTypeIndicator ?? null,
      payIndicator: e.payIndicator ?? null,
      addIndicator: e.addIndicator ?? null,
      cvdIndicator: e.cvdIndicator ?? null,
      fees: e.fees as unknown as Prisma.InputJsonValue,
    };
    await tx.cbpStatementEntry.upsert({
      where: { statementId_entryFilerCode_entryNumber: { statementId, entryFilerCode: e.entryFilerCode, entryNumber: e.entryNumber } },
      create: { statementId, entryFilerCode: e.entryFilerCode, entryNumber: e.entryNumber, ...data },
      // Listed again: it is on the statement, whatever an earlier version said.
      update: { ...data, deletedAt: null, deletedSource: null },
    });
  }
}

async function upsertRollups(tx: Tx, environment: string, monthlyId: string, s: Statement): Promise<void> {
  const known = await tx.cbpStatement.findMany({ where: { environment, statementNumber: { in: s.periodicDaily.map((d) => d.statementNumber) } }, select: { id: true, statementNumber: true } });
  const idOf = new Map(known.map((k) => [k.statementNumber, k.id]));
  for (const d of s.periodicDaily) {
    const data = {
      periodicDailyStatementId: idOf.get(d.statementNumber) ?? null,
      port: d.port ?? null,
      presentationDate: day(d.presentationDate),
      dutyCents: cents(d.dutyCents),
      taxCents: cents(d.taxCents),
      addCents: cents(d.addCents),
      cvdCents: cents(d.cvdCents),
      amountCents: cents(d.amountCents),
      fees: d.fees as unknown as Prisma.InputJsonValue,
    };
    await tx.cbpStatementRollup.upsert({
      where: { monthlyStatementId_statementNumber: { monthlyStatementId: monthlyId, statementNumber: d.statementNumber } },
      create: { monthlyStatementId: monthlyId, statementNumber: d.statementNumber, ...data },
      update: data,
    });
  }
}

/** Takes entries off the statements CBP names. Returns the ids of those it changed. */
async function applyDeletions(tx: Tx, environment: string, deleted: DeletedEntry[]): Promise<string[]> {
  const changed = new Set<string>();
  for (const d of deleted) {
    const s = await tx.cbpStatement.findUnique({ where: { environment_statementNumber: { environment, statementNumber: d.statementNumber } }, select: { id: true } });
    if (!s) continue;
    const { count } = await tx.cbpStatementEntry.updateMany({
      where: { statementId: s.id, entryFilerCode: d.entryFilerCode, entryNumber: d.entryNumber, deletedAt: null },
      data: { deletedAt: new Date(), deletedSource: d.source ?? null },
    });
    if (count > 0) changed.add(s.id);
  }
  return [...changed];
}

/** Who a statement belongs to, or why it is held. */
async function assign(tx: Tx, statementId: string): Promise<StoredStatement> {
  const s = await tx.cbpStatement.findUniqueOrThrow({
    where: { id: statementId },
    select: {
      id: true, statementNumber: true, kind: true, filerCode: true,
      entries: { where: { deletedAt: null }, select: { abiDocument: { select: { orgId: true } } } },
      rollups: { select: { periodicDaily: { select: { orgId: true } } } },
    },
  });
  const held = (reason: string) => ({ orgId: null, heldReason: reason });
  let verdict: { orgId: string | null; heldReason: string | null };
  if (s.filerCode && OUR_FILER_CODES.has(s.filerCode)) {
    verdict = held('under our own filer code');
  } else if (s.kind === 'PERIODIC_MONTHLY') {
    const missing = s.rollups.filter((r) => !r.periodicDaily).length;
    const orgs = new Set(s.rollups.map((r) => r.periodicDaily?.orgId ?? null));
    if (s.rollups.length === 0) verdict = held('no periodic daily statements on it');
    else if (missing > 0) verdict = held(`${plural(missing, 'periodic daily statement on it is', 'periodic daily statements on it are')} not here`);
    else if (orgs.has(null)) verdict = held('a periodic daily statement on it is held');
    else if (orgs.size > 1) verdict = held('its periodic daily statements belong to more than one customer');
    else verdict = { orgId: [...orgs][0], heldReason: null };
  } else {
    const missing = s.entries.filter((e) => !e.abiDocument).length;
    const orgs = new Set(s.entries.flatMap((e) => (e.abiDocument ? [e.abiDocument.orgId] : [])));
    if (s.entries.length === 0) verdict = held('no entries on it');
    else if (missing > 0) verdict = held(`${plural(missing, 'entry matches', 'entries match')} no filing here`);
    else if (orgs.size > 1) verdict = held('entries belong to more than one customer');
    else verdict = { orgId: [...orgs][0], heldReason: null };
  }
  await tx.cbpStatement.update({ where: { id: s.id }, data: verdict });
  return { id: s.id, statementNumber: s.statementNumber, ...verdict };
}

async function recordOne(tx: Tx, row: Pick<InboundRow, 'id' | 'environment'>, s: Statement): Promise<{ stored: StoredStatement; touched: string[] }> {
  const { environment } = row;
  const existing = await tx.cbpStatement.findUnique({ where: { environment_statementNumber: { environment, statementNumber: s.statementNumber } } });
  const before = existing ? await dueOn(tx, existing.id) : null;
  const fields = {
    kind: s.kind,
    filerCode: s.filerCode ?? null,
    processingPort: s.processingPort ?? existing?.processingPort ?? null,
    printDate: day(s.printDate) ?? existing?.printDate ?? null,
    dueDate: day(s.dueDate) ?? existing?.dueDate ?? null,
    // Never back to preliminary: a final is final.
    stage: existing?.stage === 'FINAL' ? 'FINAL' : s.stage,
    amountDueCents: cents(s.preliminary?.amountCents),
    amountPaidCents: cents(s.final?.amountCents) ?? existing?.amountPaidCents ?? null,
    preliminaryTotals: (s.preliminary ?? undefined) as Prisma.InputJsonValue | undefined,
    ...(s.final && { finalTotals: s.final as unknown as Prisma.InputJsonValue }),
    latestMessageId: row.id,
  };
  const saved = existing
    ? await tx.cbpStatement.update({ where: { id: existing.id }, data: fields })
    : await tx.cbpStatement.create({ data: { environment, statementNumber: s.statementNumber, firstMessageId: row.id, ...fields } });

  if (s.kind === 'PERIODIC_MONTHLY') await upsertRollups(tx, environment, saved.id, s);
  else await upsertEntries(tx, saved.id, s);
  const elsewhere = (await applyDeletions(tx, environment, s.deleted)).filter((id) => id !== saved.id);

  // A periodic daily statement that came after the monthly one listing it.
  const waiting = s.kind === 'PERIODIC_MONTHLY' ? [] : await tx.cbpStatementRollup.findMany({
    where: { statementNumber: s.statementNumber, periodicDailyStatementId: null, monthly: { environment } },
    select: { id: true, monthlyStatementId: true },
  });
  if (waiting.length) await tx.cbpStatementRollup.updateMany({ where: { id: { in: waiting.map((w) => w.id) } }, data: { periodicDailyStatementId: saved.id } });

  if (existing && before !== (await dueOn(tx, saved.id))) {
    await tx.cbpStatement.update({ where: { id: saved.id }, data: { version: { increment: 1 } } });
  }
  return { stored: await assign(tx, saved.id), touched: [...elsewhere, ...waiting.map((w) => w.monthlyStatementId)] };
}

/** Stores every statement in a PF or MS message. Null when it holds none we can read. */
export async function recordStatements(row: Pick<InboundRow, 'id' | 'environment' | 'lines'>): Promise<{ statements: StoredStatement[]; problems: string[] } | null> {
  const batch = parseStatementBatch(row.lines);
  if (batch.problems.length) logger.warn({ inboundId: row.id, problems: batch.problems }, '[CBP] Parts of a statement message could not be read');
  if (batch.statements.length === 0) return null;
  const statements = await prisma.$transaction(async (tx) => {
    const out: StoredStatement[] = [];
    const touched = new Set<string>();
    for (const s of batch.statements) {
      const r = await recordOne(tx, row, s);
      out.push(r.stored);
      r.touched.forEach((id) => touched.add(id));
    }
    // Statements this one changed: an entry CBP took off, or a monthly statement waiting for it.
    for (const id of touched) {
      const before = await dueOn(tx, id);
      await assign(tx, id);
      if (before !== (await dueOn(tx, id))) await tx.cbpStatement.update({ where: { id }, data: { version: { increment: 1 } } });
    }
    return out;
  });
  return { statements, problems: batch.problems };
}

const summaryOf = (statements: StoredStatement[], problems: string[]) => ({
  application: 'STATEMENT',
  verdict: 'INFO' as const,
  conditions: [],
  keys: {},
  statements: statements.map((s) => s.statementNumber),
  ...(problems.length && { problems }),
});

/**
 * Dispatcher handler. Matches the message to its statement only when every
 * statement in it belongs to one customer; otherwise it stays unmatched for
 * staff.
 */
export const statementHandler: InboundHandler = async (row) => {
  if (!STATEMENT_APPS.includes((row.application ?? '').trim())) return null;
  const result = await recordStatements(row);
  if (!result || result.statements.some((s) => !s.orgId)) return null;
  return { entityType: 'cbp_statement', entityId: result.statements[0].id, parsed: summaryOf(result.statements, result.problems) };
};

/**
 * Reads statements stored before this was built, or while it was held:
 * PF and MS messages that matched no filing and staff have not settled.
 * Safe to repeat.
 */
export async function readStoredStatements(environment: string, limit = 500): Promise<{ read: number; matched: number; held: number }> {
  const rows = await prisma.cbpInboundMessage.findMany({
    where: { environment, application: { in: STATEMENT_APPS }, dispatchedAt: { not: null }, matchedEntityType: null, reviewedAt: null },
    orderBy: [{ receivedAt: 'asc' }, { part: 'asc' }],
    take: limit,
    select: { id: true, environment: true, rawText: true },
  });
  const out = { read: 0, matched: 0, held: 0 };
  for (const r of rows) {
    const result = await recordStatements({ id: r.id, environment: r.environment, lines: r.rawText.split('\n') });
    if (!result) continue;
    out.read++;
    if (result.statements.some((s) => !s.orgId)) {
      out.held++;
      continue;
    }
    await prisma.cbpInboundMessage.update({
      where: { id: r.id },
      data: { matchedEntityType: 'cbp_statement', matchedEntityId: result.statements[0].id, parsed: summaryOf(result.statements, result.problems) },
    });
    out.matched++;
  }
  return out;
}
