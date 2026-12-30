/**
 * What CBP's messages make of a release sent before its summary
 * (cargo_releases; docs/specs/release-first.md): the answer to it (SX), and
 * the release date in its status notices (SO). Messages are stored on their
 * inbound row first. The entry's row is locked before the release's, as every
 * send and undo does.
 */
import { Prisma, type CargoRelease } from '@prisma/client';
import { prisma } from '../../config/database.js';
import { notifyIn } from '../notifications.js';
import { ANSWERED_AFTER_ALL } from './airAmsVerdicts.js';
import { endedNumbers, hasIt, mayHave } from './releaseSends.js';
import { afterAnswer, isLive, releaseDateFrom, type ReleaseState } from './releaseLifecycle.js';
import { formatCbpDate, type ResponseSummary } from './responses.js';
import { summaryDueDate } from './summaryDue.js';

type Tx = Prisma.TransactionClient;

/** The release and its entry, held until the transaction ends. */
async function lockRelease(tx: Tx, releaseId: string) {
  await tx.$queryRaw`SELECT id FROM abi_documents WHERE id = (SELECT abi_document_id FROM cargo_releases WHERE id = ${releaseId}::uuid) FOR UPDATE`;
  return tx.cargoRelease.findUnique({ where: { id: releaseId }, include: { abiDocument: { select: { id: true, entryNumber: true, entryType: true, mbolNumber: true, status: true, cbpState: true, pendingAction: true } } } });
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
async function onRelease(releaseId: string, run: (tx: Tx, r: Held) => Promise<Array<() => unknown>>): Promise<void> {
  const publish = await prisma.$transaction(async (tx) => {
    const release = await lockRelease(tx, releaseId);
    return release ? run(tx, release) : [];
  });
  for (const after of publish) await after();
}

/** CBP's answer to a send of the release. A rejection only counts for the one that is waiting; an acceptance always does. */
export async function applyReleaseVerdict(opts: { releaseId: string; transmissionId: string; messageId: string; summary: ResponseSummary; at: Date }): Promise<void> {
  const { summary, transmissionId } = opts;
  const { verdict } = summary;
  if (verdict !== 'ACCEPTED' && verdict !== 'REJECTED') return;
  await onRelease(opts.releaseId, async (tx, r) => {
    if (verdict === 'REJECTED' && r.lastTransmissionId !== transmissionId) return [];
    const known = heldSend(r);
    if (verdict === 'ACCEPTED') {
      // Overtaken by CBP cancelling that number.
      const { entryNumber } = await versionSent(tx, transmissionId);
      if ((await endedNumbers(tx, { entityType: 'cargo_release', entityId: r.id })).has(entryNumber)) return [];
      if (r.abiDocument.status === 'CANCELLED') return [await tookTwo(tx, r, entryNumber, transmissionId)];
    }
    if (r.cbpState === 'ON_FILE' && verdict === 'ACCEPTED') {
      const sent = await versionSent(tx, transmissionId);
      if (sent.entryNumber !== r.entryNumber) return [await tookTwo(tx, r, sent.entryNumber, transmissionId)];
      // CBP took an earlier send first, and now the last one as well: this is what it has.
      if (r.lastTransmissionId === transmissionId && known !== transmissionId) await tx.cargoRelease.update({ where: { id: r.id }, data: { acceptedVersion: sent.version } });
      return [];
    }
    if (r.cbpState === 'ON_FILE' && known === transmissionId) return wrongSend(tx, r, transmissionId);
    if (r.abiDocument.status === 'CANCELLED') return [];
    const change = afterAnswer(r as unknown as ReleaseState, verdict, opts.at);
    if (!change) return [];
    if (verdict === 'REJECTED') {
      // CBP lists warnings next to the errors that caused the rejection.
      const causes = summary.conditions.filter((c) => c.blocking);
      const reasons = (causes.length > 0 ? causes : summary.conditions).map((c) => c.narrative).join('; ') || summary.narrative || 'see details';
      await tx.cargoRelease.update({ where: { id: r.id }, data: { ...change, lastError: JSON.stringify({ summary: summary.narrative ?? 'Rejected by CBP', errors: summary.conditions }) } });
      return [await tell(tx, r, 'entry_rejected', 'critical', 'CBP rejected the cargo release', `CBP rejected the cargo release of entry ${r.entryNumber}: ${reasons}.`, `${transmissionId}_rejected`)];
    }
    const now = await accept(tx, r, transmissionId, change);
    if (!now) return [await filedTwice(tx, r, transmissionId)];
    const accepted = await tell(tx, r, 'entry_accepted', 'info', 'CBP accepted the cargo release', `CBP accepted the cargo release of entry ${r.entryNumber}. The goods are not released until CBP says so.`, `${transmissionId}_accepted`);
    // Its release date can have come before we handled this.
    return [accepted, ...(await followDate(tx, now, opts.messageId))];
  });
}

/** The send that CBP holds, as far as we know. */
export const heldSend = (r: Pick<CargoRelease, 'cbpState' | 'acceptedVersion'> | null): string | undefined =>
  (r?.cbpState === 'ON_FILE' ? (r.acceptedVersion as { transmissionId?: string } | null)?.transmissionId : undefined);

async function versionSent(tx: Tx, transmissionId: string) {
  const sent = await tx.cbpTransmission.findUniqueOrThrow({ where: { id: transmissionId }, select: { payloadSnapshot: true, entryNumber: true } });
  const { payload } = (sent.payloadSnapshot ?? {}) as { payload?: Prisma.InputJsonValue };
  return { entryNumber: sent.entryNumber!, version: { payload: payload ?? null, transmissionId } };
}

/**
 * CBP rejects the send that a status notice made us take for the one it has.
 * With no acceptance of it, the notice was about an earlier send.
 */
async function wrongSend(tx: Tx, r: Held, transmissionId: string): Promise<Array<() => unknown>> {
  if (await tx.cbpInboundMessage.count({ where: { transmissionId, application: 'SX', parsed: { path: ['verdict'], equals: 'ACCEPTED' } } })) return [];
  const earlier = await tx.cbpTransmission.findFirst({
    where: { entityType: 'cargo_release', entityId: r.id, id: { not: transmissionId }, entryNumber: r.entryNumber, ...mayHave },
    orderBy: { createdAt: 'desc' }, select: { id: true },
  });
  if (!earlier) {
    return [await tell(tx, r, 'entry_cbp_notice', 'critical', 'CBP contradicts itself about a release',
      `CBP sent notices about the cargo release of entry ${r.entryNumber}, which means it has it, and also rejected it. Check in ACE which is right before you send the summary, or contact MyCargoLens support.`, `${transmissionId}_unclear`)];
  }
  await tx.cargoRelease.update({ where: { id: r.id }, data: { acceptedVersion: (await versionSent(tx, earlier.id)).version } });
  // Once this is committed: a send is never updated while its entry is locked. Our staff then hear that CBP had it.
  return [() => prisma.cbpTransmission.updateMany({ where: { id: earlier.id, status: 'NOT_RECEIVED' }, data: { lastError: ANSWERED_AFTER_ALL } })];
}

/** Records that CBP has this send. Null when the entry was filed together with its release since. */
async function accept(tx: Tx, r: Held, transmissionId: string, change: Partial<ReleaseState>): Promise<Held | null> {
  const { abiDocument: entry } = r;
  if ((entry.pendingAction || entry.cbpState !== 'NOT_ON_FILE' || !['DRAFT', 'REJECTED'].includes(entry.status))) return null;
  const { entryNumber, version } = await versionSent(tx, transmissionId);
  const now = await tx.cargoRelease.update({
    where: { id: r.id },
    // The number CBP knows it by, also when the entry has another one since. While a later send waits, that stays the last one: its own answer still comes.
    data: { ...change, lastError: null, givenUpAt: null, entryNumber, acceptedVersion: version, ...(!r.pendingAction && { lastTransmissionId: transmissionId }) },
  });
  return { ...r, ...now };
}

const filedTwice = (tx: Tx, r: Held, transmissionId: string) => tell(tx, r, 'entry_cbp_notice', 'critical', 'CBP has two filings for one entry',
  `CBP accepted the separate cargo release of entry ${r.entryNumber} although the entry was filed together with its release since. Contact MyCargoLens support before you change this entry.`, `${transmissionId}_twice`);

/** The entry got another number between two sends, and CBP took both. Nothing more goes then (releaseHold.ts). */
const tookTwo = (tx: Tx, r: Held, other: string, transmissionId: string) => tell(tx, r, 'entry_cbp_notice', 'critical', 'CBP has two filings for one entry',
  `CBP has a cargo release of this entry under number ${r.entryNumber} and another under number ${other}. Contact MyCargoLens support before you change this entry.`, `${transmissionId}_twice`);

/**
 * CBP cancelled this entry number, whose release this is. True when that does
 * not end the entry: it has another number now, or CBP has its release under
 * another number, which the release then follows.
 */
export async function releaseNumberEnded(releaseId: string, number: string, messageId: string): Promise<boolean> {
  let survives = false;
  await onRelease(releaseId, async (tx, r) => {
    if (r.abiDocument.status === 'CANCELLED') return [];
    const of = { entityType: 'cargo_release', entityId: r.id } as const;
    const ended = await endedNumbers(tx, of);
    const rows = await tx.cbpTransmission.findMany({ where: { ...of, ...hasIt }, orderBy: { createdAt: 'desc' }, select: { id: true, entryNumber: true } });
    const others = rows.filter((t) => t.entryNumber && !ended.has(t.entryNumber));
    const other = others.find((t) => t.id === heldSend(r)) ?? others[0];
    const entryNumber = r.abiDocument.entryNumber?.replace(/-/g, '').toUpperCase() ?? number;
    survives = !!other || entryNumber !== number;
    if (other) {
      let now: Held = r;
      if (other.id !== heldSend(r)) {
        const sent = await versionSent(tx, other.id);
        now = { ...r, ...(await tx.cargoRelease.update({
          where: { id: r.id },
          data: { status: 'ACCEPTED', cbpState: 'ON_FILE', pendingAction: null, givenUpAt: null, lastError: null, acceptedAt: r.acceptedAt ?? new Date(), releaseDate: null, summaryDue: null, entryNumber: sent.entryNumber, acceptedVersion: sent.version },
        })) };
      }
      return [
        await tell(tx, r, 'entry_cbp_notice', 'warning', 'CBP cancelled one of two entry numbers', `CBP cancelled the cargo release under entry number ${number}. The one under ${now.entryNumber} stands, and the entry goes on with that number.`, `${number}_ended`),
        ...(await followDate(tx, now, messageId)),
      ];
    }
    if (!survives || r.cbpState !== 'ON_FILE') return [];
    // CBP has nothing any more. What went out under the number the entry has now may still be waiting.
    const last = r.lastTransmissionId ? await tx.cbpTransmission.findUnique({ where: { id: r.lastTransmissionId }, select: { status: true, entryNumber: true } }) : null;
    const waits = last?.entryNumber === entryNumber && ['QUEUED', 'SENT', 'UNKNOWN', 'CONDITIONAL'].includes(last.status);
    await tx.cargoRelease.update({
      where: { id: r.id },
      data: {
        ...(waits ? { status: 'SENT', pendingAction: 'ADD' } : { status: 'REJECTED', pendingAction: null }), cbpState: 'NOT_ON_FILE', entryNumber, acceptedAt: null, acceptedVersion: Prisma.DbNull, releaseDate: null, summaryDue: null,
        lastError: waits ? null : `CBP cancelled the release under entry number ${number}.`,
      },
    });
    return [];
  });
  return survives;
}

/** A status notice about the release is stored: bring its release date, and the summary's due date, in line with all of them. */
export const applyReleaseDate = (releaseId: string, messageId: string): Promise<void> =>
  onRelease(releaseId, (tx, r) => followDate(tx, r, messageId));

/** A status notice that shows CBP has the release. A cancellation (23) says that it no longer does. */
export const showsOnFile = (summary: ResponseSummary | null): boolean => !!summary?.notices?.some((n) => n.code !== '23');

async function followDate(tx: Tx, held: Held, messageId: string): Promise<Array<() => unknown>> {
  let r = held;
  const stored = await tx.cbpInboundMessage.findMany({
    where: { matchedEntityType: 'cargo_release', matchedEntityId: r.id, application: 'SO' },
    orderBy: [{ receivedAt: 'asc' }, { part: 'asc' }],
    select: { id: true, parsed: true, transmissionId: true, transmission: { select: { entryNumber: true } } },
  });
  const noticesOf = (rows: typeof stored) => rows.flatMap((m) => (m.parsed as unknown as ResponseSummary | null)?.notices ?? []);
  // CBP only writes about what it has, so this also stands in for an answer that got lost.
  // Not for a send it cancelled since: that one is over, and the entry can have another number.
  const ended = await endedNumbers(tx, { entityType: 'cargo_release', entityId: r.id });
  const about = stored.filter((m) => !ended.has(m.transmission?.entryNumber ?? '') && showsOnFile(m.parsed as unknown as ResponseSummary | null)).at(-1)?.transmissionId;
  const change = about && r.abiDocument.status !== 'CANCELLED' ? afterAnswer(r as unknown as ReleaseState, 'ACCEPTED', new Date()) : null;
  if (about && change) {
    const now = await accept(tx, r, about, change);
    if (!now) return [await filedTwice(tx, r, about)];
    r = now;
  }
  if (r.status !== 'ACCEPTED') return [];
  const underItsNumber = (m: (typeof stored)[number]) => m.transmission?.entryNumber === r.entryNumber;
  const other = stored.find((m) => m.id === messageId && !underItsNumber(m) && !ended.has(m.transmission?.entryNumber ?? '') && showsOnFile(m.parsed as unknown as ResponseSummary | null));
  if (other?.transmission?.entryNumber) return [await tookTwo(tx, r, other.transmission.entryNumber, other.transmissionId!)];
  const releaseDate = releaseDateFrom(noticesOf(stored.filter(underItsNumber)));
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
