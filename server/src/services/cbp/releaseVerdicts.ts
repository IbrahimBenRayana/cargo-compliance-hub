/**
 * What CBP's messages make of a release sent before its summary
 * (cargo_releases; docs/specs/release-first.md): the answer to it (SX), and
 * the release date in its status notices (SO). Messages are stored on their
 * inbound row first. The entry's row is locked before the release's, as every
 * send and undo does.
 */
import type { CargoRelease, Prisma } from '@prisma/client';
import { prisma } from '../../config/database.js';
import { notifyIn } from '../notifications.js';
import { afterAnswer, isLive, RELEASED, releaseDateFrom, type ReleaseState } from './releaseLifecycle.js';
import { formatCbpDate, type ResponseSummary } from './responses.js';
import { summaryDueDate } from './summaryDue.js';

type Tx = Prisma.TransactionClient;

/** The release and its entry, held until the transaction ends. */
async function lockRelease(tx: Tx, releaseId: string) {
  await tx.$queryRaw`SELECT id FROM abi_documents WHERE id = (SELECT abi_document_id FROM cargo_releases WHERE id = ${releaseId}::uuid) FOR UPDATE`;
  return tx.cargoRelease.findUnique({ where: { id: releaseId }, include: { abiDocument: { select: { id: true, entryType: true, mbolNumber: true, status: true, cbpState: true, pendingAction: true } } } });
}
type Held = NonNullable<Awaited<ReturnType<typeof lockRelease>>>;

const tell = (tx: Tx, r: Held, kind: string, severity: 'info' | 'warning' | 'critical', title: string, message: string, about: string) => notifyIn(tx, {
  kind, severity, title, message,
  audience: { orgId: r.orgId, roles: ['OPERATOR', 'ADMIN', 'OWNER'] },
  linkUrl: `/abi-documents/${r.abiDocumentId}`,
  metadata: { entryNumber: r.entryNumber, entryType: r.abiDocument.entryType, mbolNumber: r.abiDocument.mbolNumber },
  abiDocumentId: r.abiDocumentId,
  dedupeKey: `release_${r.id}_${about}`,
});

/** Runs it on the locked release; what it returns is called once that is committed. */
async function onRelease(releaseId: string, run: (tx: Tx, r: Held) => Promise<Array<() => void>>): Promise<void> {
  const publish = await prisma.$transaction(async (tx) => {
    const release = await lockRelease(tx, releaseId);
    return release ? run(tx, release) : [];
  });
  for (const show of publish) show();
}

/** CBP's answer to the release that is waiting. One about an earlier send changes nothing. */
export async function applyReleaseVerdict(opts: { releaseId: string; transmissionId: string; messageId: string; summary: ResponseSummary; at: Date }): Promise<void> {
  const { summary, transmissionId } = opts;
  const { verdict } = summary;
  if (verdict !== 'ACCEPTED' && verdict !== 'REJECTED') return;
  await onRelease(opts.releaseId, async (tx, r) => {
    if (r.lastTransmissionId !== transmissionId) return [];
    const change = afterAnswer(r as unknown as ReleaseState, verdict, opts.at);
    if (!change) return [];
    if (verdict === 'REJECTED') {
      // CBP lists warnings next to the errors that caused the rejection.
      const causes = summary.conditions.filter((c) => c.blocking);
      const reasons = (causes.length > 0 ? causes : summary.conditions).map((c) => c.narrative).join('; ') || summary.narrative || 'see details';
      await tx.cargoRelease.update({ where: { id: r.id }, data: { ...change, lastError: JSON.stringify({ summary: summary.narrative ?? 'Rejected by CBP', errors: summary.conditions }) } });
      return [await tell(tx, r, 'entry_rejected', 'critical', 'CBP rejected the cargo release', `CBP rejected the cargo release of entry ${r.entryNumber}: ${reasons}.`, `${transmissionId}_rejected`)];
    }
    const now = await accept(tx, r, change);
    if (!now) return [await filedTwice(tx, r)];
    const accepted = await tell(tx, r, 'entry_accepted', 'info', 'CBP accepted the cargo release', `CBP accepted the cargo release of entry ${r.entryNumber}. The goods are not released until CBP says so.`, `${transmissionId}_accepted`);
    // Its release date can have come before we handled this.
    return [accepted, ...(await followDate(tx, now, opts.messageId))];
  });
}

/** Records that CBP has the last send. Null when the release was given up and the entry was filed together since. */
async function accept(tx: Tx, r: Held, change: Partial<ReleaseState>): Promise<Held | null> {
  const { abiDocument: entry, lastTransmissionId: transmissionId } = r;
  if (r.givenUpAt && (entry.pendingAction || entry.cbpState !== 'NOT_ON_FILE' || !['DRAFT', 'REJECTED'].includes(entry.status))) return null;
  const sent = await tx.cbpTransmission.findUnique({ where: { id: transmissionId! }, select: { payloadSnapshot: true } });
  const { payload } = (sent?.payloadSnapshot ?? {}) as { payload?: Prisma.InputJsonValue };
  const now = await tx.cargoRelease.update({ where: { id: r.id }, data: { ...change, lastError: null, givenUpAt: null, acceptedVersion: { payload: payload ?? null, transmissionId } } });
  return { ...r, ...now };
}

const filedTwice = (tx: Tx, r: Held) => tell(tx, r, 'entry_cbp_notice', 'critical', 'CBP has two filings for one entry',
  `CBP accepted the separate cargo release of entry ${r.entryNumber} after it was given up and the entry was filed together with its release. Contact MyCargoLens support before you change this entry.`, `${r.lastTransmissionId}_twice`);

/** A status notice about the release is stored: bring its release date, and the summary's due date, in line with all of them. */
export const applyReleaseDate = (releaseId: string, messageId: string): Promise<void> =>
  onRelease(releaseId, (tx, r) => followDate(tx, r, messageId));

async function followDate(tx: Tx, held: Held, messageId: string): Promise<Array<() => void>> {
  let r = held;
  const stored = await tx.cbpInboundMessage.findMany({
    where: { matchedEntityType: 'cargo_release', matchedEntityId: r.id, application: 'SO' },
    orderBy: [{ receivedAt: 'asc' }, { part: 'asc' }],
    select: { parsed: true },
  });
  const notices = stored.flatMap((m) => (m.parsed as unknown as ResponseSummary | null)?.notices ?? []);
  // CBP only releases what it has, so this also stands in for an answer that got lost.
  const change = notices.some((n) => n.code === RELEASED) && r.lastTransmissionId ? afterAnswer(r as unknown as ReleaseState, 'ACCEPTED', new Date()) : null;
  if (change) {
    const now = await accept(tx, r, change);
    if (!now) return [await filedTwice(tx, r)];
    r = now;
  }
  if (r.status !== 'ACCEPTED') return [];
  const releaseDate = releaseDateFrom(notices);
  if (releaseDate === r.releaseDate) return [];
  const summaryDue = releaseDate && summaryDueDate(releaseDate);
  await tx.cargoRelease.update({ where: { id: r.id }, data: { releaseDate, summaryDue } });
  if (!releaseDate || !summaryDue) {
    return [await tell(tx, r, 'entry_cbp_notice', 'critical', 'CBP took back the release date', `The goods of entry ${r.entryNumber} are no longer shown as released by CBP. The summary has no due date until CBP releases them again.`, `date_${messageId}`)];
  }
  const due = `The entry summary is due by ${day(summaryDue)}.`;
  return [r.releaseDate
    ? await tell(tx, r, 'entry_cbp_notice', 'warning', 'CBP changed the release date', `CBP changed the release date of entry ${r.entryNumber} to ${day(releaseDate)}. ${due}`, `date_${messageId}`)
    : await tell(tx, r, 'entry_cbp_notice', 'info', 'CBP released the goods', `CBP released the goods of entry ${r.entryNumber} on ${day(releaseDate)}. ${due}`, `date_${messageId}`)];
}

const day = (ymd: string) => formatCbpDate(new Date(Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(4, 6)) - 1, Number(ymd.slice(6)))));

/** CBP cancelled the entry, so its release is over as well. In the caller's transaction, after the entry's own update. */
export const cancelRelease = (tx: Tx, abiDocumentId: string, lastError: string) => tx.cargoRelease.updateMany({
  where: { abiDocumentId, givenUpAt: null, status: { not: 'NOT_SENT' } },
  data: { status: 'CANCELLED', cbpState: 'CANCELLED', pendingAction: null, lastError, releaseDate: null, summaryDue: null },
});

/** The entry's release under this number, when CBP's untagged messages about it are the release's and not the summary's. */
export async function liveReleaseFor(entryNumber: string, db: Tx = prisma): Promise<CargoRelease | null> {
  const releases = await db.cargoRelease.findMany({ where: { entryNumber }, orderBy: { createdAt: 'desc' }, include: { abiDocument: { select: { entryNumber: true } } } });
  // After a rejection the entry can get another number, and this one can go to another entry.
  return releases.find((r) => isLive(r as unknown as ReleaseState)
    && (r.status !== 'REJECTED' || r.abiDocument.entryNumber?.replace(/-/g, '').toUpperCase() === entryNumber)) ?? null;
}

/**
 * An untagged rejection that says exactly what CBP said about an earlier send
 * of a release: it may be that answer again, or a new one to `tx`. Nobody can
 * tell, so it stays unplaced and our staff look at it.
 */
export async function repeatsRejection(tx: { id: string; environment: string }, entryNumber: string, summary: ResponseSummary): Promise<boolean> {
  if (summary.application !== 'SX' || summary.verdict !== 'REJECTED') return false;
  const said = (s: ResponseSummary | null) => JSON.stringify((s?.conditions ?? []).map((c) => [c.code, c.narrative]));
  const before = await prisma.cbpInboundMessage.findMany({
    where: { application: 'SX', matchedEntityType: 'cargo_release', transmissionId: { not: tx.id }, transmission: { entryNumber, environment: tx.environment } },
    select: { parsed: true },
  });
  return before.some(({ parsed }) => (parsed as unknown as ResponseSummary | null)?.verdict === 'REJECTED' && said(parsed as unknown as ResponseSummary) === said(summary));
}
