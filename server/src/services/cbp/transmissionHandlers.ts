/**
 * Dispatcher handlers for native filings (native go-live D3).
 *
 * taggedTransmissionHandler: CBP echoes our B-record user data ("MCL" +
 * transmission id), so a tagged response settles exactly that transmission
 * (status, respondedAt, and any key CBP assigned, e.g. the ISF transaction
 * number). Informational messages never change status.
 *
 * businessKeyHandler: unsolicited messages carry no tag (ISF SA advisories,
 * cargo release SO, UC notifications). They are matched to the latest
 * transmission CBP could have seen with the same ISF transaction or entry
 * number, without changing its status; the filing-level verdict logic decides
 * what they mean.
 */
import type { CbpTransmission } from '@prisma/client';
import { prisma } from '../../config/database.js';
import { DIS_APPLICATION, type InboundHandler, type InboundRow } from './dispatcher.js';
import { ANSWERED_AFTER_ALL } from './airAmsVerdicts.js';
import { summarizeResponse, type ResponseSummary } from './responses.js';
import { latestSend } from './latestSend.js';
import { applyIsfVerdict } from './isfVerdicts.js';
import { applyCargoRelease, applyEntryVerdict, applySummaryRevocation } from './entryVerdicts.js';
import { applyEntryStatusNotice, applySummaryStatusNotice } from './entryStatusNotices.js';
import { applyReleaseDate, applyReleaseVerdict, heldSend, liveReleaseFor, releaseNumberEnded, repeatsRejection, showsOnFile } from './releaseVerdicts.js';
import { mayHave } from './releaseSends.js';
import { applyInbondVerdict, applyInbondStatusNotification } from './inbondVerdicts.js';
import { recordPgaStatuses } from './pgaStatus.js';

/** SO and UC carry agency (PGA) statuses for an entry: store them on it (docs/specs/fda-pga.md). */
async function recordEntryAgencyStatus(row: InboundRow, tx: { entityType: string | null; entityId: string | null; entryNumber: string | null }): Promise<void> {
  const app = (row.application ?? '').trim();
  if ((app !== 'SO' && app !== 'UC') || tx.entityType !== 'abi_document' || !tx.entityId) return;
  await recordPgaStatuses({ docId: tx.entityId, inboundMessageId: row.id, application: app, lines: row.lines, entryNumber: tx.entryNumber ?? undefined });
}

/** What an entry says is worked out from its stored messages, so the one being handled is recorded first. */
const store = (row: InboundRow, transmissionId: string, entityId: string, summary: ResponseSummary, entityType = 'abi_document') =>
  prisma.cbpInboundMessage.update({
    where: { id: row.id },
    data: { matchedEntityType: entityType, matchedEntityId: entityId, transmissionId, parsed: JSON.parse(JSON.stringify(summary)) },
  });

/** Returns the transmission the release turned out to be about. */
async function storeAndApplyRelease(row: InboundRow, transmissionId: string, docId: string, summary: ResponseSummary): Promise<string> {
  await store(row, transmissionId, docId, summary);
  return (await applyCargoRelease({ docId, messageId: row.id })) ?? transmissionId;
}

const hasRelease = async (id: string) => (await prisma.cargoRelease.count({ where: { id, cbpState: 'ON_FILE' } })) > 0;

/** The same for a release sent before its summary, which is a record of its own. */
async function applyToRelease(row: InboundRow, tx: CbpTransmission, summary: ResponseSummary): Promise<void> {
  const releaseId = tx.entityId!;
  await store(row, tx.id, releaseId, summary, 'cargo_release');
  if (summary.application === 'SX') await applyReleaseVerdict({ releaseId, transmissionId: tx.id, messageId: row.id, summary, at: row.receivedAt ?? new Date() });
  if (summary.application !== 'SO') return;
  const release = await prisma.cargoRelease.findUnique({ where: { id: releaseId }, select: { abiDocumentId: true } });
  if (!release || !tx.entryNumber) return;
  await recordEntryAgencyStatus(row, { entityType: 'abi_document', entityId: release.abiDocumentId, entryNumber: tx.entryNumber });
  if (showsOnFile(summary)) {
    // CBP has it, whether or not its answer reached us. Before the entry is locked, as everywhere.
    await prisma.cbpTransmission.updateMany({ where: { id: tx.id, status: { in: ['SENT', 'UNKNOWN', 'CONDITIONAL'] } }, data: { status: 'ACCEPTED', respondedAt: new Date() } });
  }
  await applyReleaseDate(releaseId, row.id);
  const cancels = summary.notices?.some((n) => n.code === '23');
  // Told there when another number stands; else the entry's own notice, which knows an old number from its own.
  if (cancels && await releaseNumberEnded(releaseId, tx.entryNumber, row.id) && await hasRelease(releaseId)) return;
  await applyEntryStatusNotice({ docId: release.abiDocumentId, summary, number: tx.entryNumber });
}

/**
 * Our staff had found that CBP did not have this send (resolveSend.ts), and it
 * answers after all. The message is filed under the send, not its record, and
 * changes nothing; unanswered.ts alerts our staff.
 */
const answeredAfterAll = (transmissionId: string, summary: ResponseSummary) =>
  ({ entityType: 'cbp_transmission', entityId: transmissionId, transmissionId, parsed: summary });

/**
 * The same for a release sent before its summary, but one CBP turns out to
 * have is recorded as such: blocking the entry until somebody corrects it by
 * hand helps nobody, and the summary must not ask for release again.
 */
async function lateAnswer(row: InboundRow, tx: CbpTransmission, summary: ResponseSummary) {
  if (tx.entityType !== 'cargo_release' || !tx.entityId || !(summary.verdict === 'ACCEPTED' || summary.application === 'SO')) return answeredAfterAll(tx.id, summary);
  await prisma.cbpTransmission.updateMany({ where: { id: tx.id, status: 'NOT_RECEIVED' }, data: { lastError: ANSWERED_AFTER_ALL } });
  await applyToRelease(row, tx, summary);
  return { entityType: tx.entityType, entityId: tx.entityId, transmissionId: tx.id, parsed: summary };
}

const bare = (number: string | null | undefined) => number?.replace(/[^0-9A-Z]/gi, '') || null;
/** Whether an answer names the filing we sent; null when it, or our record, has no number to tell by. */
function namesOurs(tx: CbpTransmission, { keys }: ResponseSummary, lines: string[]): boolean | null {
  const entry = bare(tx.entryNumber);
  if (entry && keys.entryNumber !== undefined && !/^[A-Z0-9]{3}\d{8}$/i.test(bare(keys.entryNumber) ?? '')) {
    // Not an entry number: CBP writes it in other columns than we read.
    return new RegExp(`${entry.slice(0, 3)} *${entry.slice(3)}`).test(lines.join('\n')) || null;
  }
  const inbond = bare(keys.inbondNumber);
  // An in-bond event can go out under another number than the in-bond itself has.
  if (inbond && tx.wireText.includes(inbond)) return true;
  const pairs = [[entry, bare(keys.entryNumber)], [bare(tx.isfTransactionNumber), bare(keys.isfTransactionNumber)], [bare(tx.inbondNumber), inbond]]
    .filter(([ours, theirs]) => ours && theirs);
  return pairs.length === 0 ? null : pairs.every(([ours, theirs]) => ours === theirs);
}

/** Our tag came back, so CBP has the send, whatever we thought of it and whatever the answer says. */
async function cbpHasIt(tx: CbpTransmission): Promise<void> {
  if (!['QUEUED', 'UNKNOWN', 'FAILED', 'NOT_RECEIVED'].includes(tx.status)) return;
  const sent = { status: 'SENT', sentAt: tx.sentAt ?? tx.sendStartedAt ?? tx.createdAt, lastError: null };
  await prisma.cbpTransmission.updateMany({ where: { id: tx.id, status: { in: ['QUEUED', 'UNKNOWN'] } }, data: sent });
  // Whoever sent it was told it failed, so it may go out twice: unanswered.ts warns our staff by this mark.
  await prisma.cbpTransmission.updateMany({ where: { id: tx.id, status: 'FAILED' }, data: { ...sent, alertedFor: 'NOT_SENT' } });
  await prisma.cbpTransmission.updateMany({ where: { id: tx.id, status: 'NOT_RECEIVED' }, data: { lastError: ANSWERED_AFTER_ALL } });
}

/**
 * What CBP writes about an entry on its own. About a send we took for not
 * received, a UC is told but changes nothing. Returns the transmission it is about.
 */
async function applyNotices(row: InboundRow, tx: CbpTransmission, summary: ResponseSummary): Promise<string> {
  if (tx.entityType !== 'abi_document' || !tx.entityId) return tx.id;
  // Cargo release status notices: holds, documents, CBP cancelling the entry.
  if (summary.application === 'SO' && tx.status !== 'NOT_RECEIVED') await applyEntryStatusNotice({ docId: tx.entityId, summary, number: tx.entryNumber });
  if (summary.application !== 'UC') return tx.id;
  // What CBP did to the entry summary since: documents it wants, a rejection, a detention.
  const known = tx.status !== 'NOT_RECEIVED';
  if (known) await store(row, tx.id, tx.entityId, summary);
  const standing = known ? await applySummaryRevocation(tx.entityId, row.receivedAt ?? new Date()) : null;
  await applySummaryStatusNotice({ docId: tx.entityId, messageId: row.id, summary, standing });
  return standing?.about ?? tx.id;
}

export const taggedTransmissionHandler: InboundHandler = async (row) => {
  if (!row.userDataTag?.startsWith('MCL')) return null;
  const tx = await prisma.cbpTransmission.findUnique({ where: { userDataTag: row.userDataTag } });
  if (!tx) return null;
  const summary = summarizeResponse(row.application, row.lines);
  // We send one filing under a tag. An answer that names another is not ours, and of several under it ours has to name it.
  const ours = namesOurs(tx, summary, row.lines);
  await cbpHasIt(tx);
  if (ours === false || (ours === null && row.sharesTag)) return null;
  const about = await applyNotices(row, tx, summary);
  if (tx.status === 'NOT_RECEIVED') return lateAnswer(row, tx, summary);
  // CBP answers an entry twice: AX for the summary, SX for its release. Only
  // AX settles the send, or nobody would notice when that one never comes.
  const releaseOnly = tx.application === 'AE' && tx.entityType === 'abi_document' && summary.application === 'SX';
  if (summary.verdict !== 'INFO') {
    const { count } = await prisma.cbpTransmission.updateMany({
      where: { id: tx.id, status: { not: 'NOT_RECEIVED' } },
      data: {
        ...(!releaseOnly && { status: summary.verdict, respondedAt: new Date() }),
        isfTransactionNumber: tx.isfTransactionNumber ?? summary.keys.isfTransactionNumber,
        entryNumber: tx.entryNumber ?? summary.keys.entryNumber,
        inbondNumber: tx.inbondNumber ?? summary.keys.inbondNumber,
      },
    });
    if (count === 0) return lateAnswer(row, tx, summary); // marked so just now
    // The filing itself follows CBP's verdict (status, notify, webhook, billing).
    if (tx.entityType === 'filing' && tx.entityId) {
      await applyIsfVerdict({ filingId: tx.entityId, transmissionId: tx.id, filerCode: tx.filerCode, summary });
    }
    if (tx.entityType === 'abi_document' && tx.entityId) {
      if (summary.application === 'SX') await storeAndApplyRelease(row, tx.id, tx.entityId, summary);
      else await applyEntryVerdict({ docId: tx.entityId, transmissionId: tx.id, summary, receivedAt: row.receivedAt });
    }
    if ((tx.entityType === 'inbond_filing' || tx.entityType === 'inbond_event') && tx.entityId) {
      await applyInbondVerdict({ entityType: tx.entityType, entityId: tx.entityId, transmissionId: tx.id, summary });
    }
  }
  if (tx.entityType === 'cargo_release' && tx.entityId) await applyToRelease(row, tx, summary);
  await recordEntryAgencyStatus(row, { ...tx, entryNumber: tx.entryNumber ?? summary.keys.entryNumber ?? null });
  return {
    entityType: tx.entityType ?? 'cbp_transmission',
    entityId: tx.entityId ?? tx.id,
    transmissionId: about,
    parsed: summary,
  };
};

export const businessKeyHandler: InboundHandler = async (row) => {
  const summary = summarizeResponse(row.application, row.lines);
  const { isfTransactionNumber, entryNumber } = summary.keys;
  if (!isfTransactionNumber && !entryNumber) return null;
  const aboutRelease = ['SX', 'SO'].includes(summary.application);
  // A release sent before the summary has these to itself, whatever was sent after it.
  const release = aboutRelease && entryNumber ? await liveReleaseFor(entryNumber) : null;
  // Notices are about what CBP has, not about a later send that it rejected or never took.
  const held = summary.application !== 'SO' || !release ? undefined : heldSend(release)
    ?? (await prisma.cbpTransmission.findFirst({ where: { environment: row.environment, entryNumber, entityType: 'cargo_release', entityId: release.id, ...mayHave }, orderBy: { createdAt: 'desc' }, select: { id: true } }))?.id;
  const ofRelease = held ? await prisma.cbpTransmission.findUnique({ where: { id: held } }) : release && await latestSend({ environment: row.environment, entryNumber, entityType: 'cargo_release', entityId: release.id });
  const tx = ofRelease || await latestSend({
    environment: row.environment,
    ...(isfTransactionNumber ? { isfTransactionNumber } : { entryNumber, application: { notIn: aboutRelease ? [DIS_APPLICATION] : [DIS_APPLICATION, 'SE'] } }),
  });
  if (!tx || (entryNumber && await repeatsRejection(tx, entryNumber, summary))) return null;
  const about = await applyNotices(row, tx, summary);
  if (tx.status === 'NOT_RECEIVED') return lateAnswer(row, tx, summary);
  if (tx.entityType === 'cargo_release' && tx.entityId) {
    // It answers the send, though it does not carry our tag.
    if (summary.verdict !== 'INFO') {
      await prisma.cbpTransmission.updateMany({ where: { id: tx.id, status: { notIn: ['FAILED', 'NOT_RECEIVED', 'ACCEPTED', 'REJECTED'] } }, data: { status: summary.verdict, respondedAt: new Date() } });
    }
    // Our staff may have settled it as not received just now.
    if (await prisma.cbpTransmission.count({ where: { id: tx.id, status: 'NOT_RECEIVED' } })) return lateAnswer(row, tx, summary);
    await applyToRelease(row, tx, summary);
  }
  // A cargo release response (SX) may come without our tag.
  let transmissionId = about;
  if (summary.application === 'SX' && tx.entityType === 'abi_document' && tx.entityId) {
    transmissionId = await storeAndApplyRelease(row, tx.id, tx.entityId, summary);
  }
  await recordEntryAgencyStatus(row, { ...tx, entryNumber: entryNumber ?? null });
  return {
    entityType: tx.entityType ?? 'cbp_transmission',
    entityId: tx.entityId ?? tx.id,
    transmissionId,
    parsed: summary,
  };
};

/**
 * In-bond status notifications (NS) carry no tag. They are matched by in-bond
 * number to the latest in-bond transmission CBP could have seen, and recorded
 * on that in-bond (docs/specs/native-inbond.md). An NS for an in-bond we never
 * sent stays in the unmatched list.
 */
export const inbondStatusHandler: InboundHandler = async (row) => {
  if ((row.application ?? '').trim() !== 'NS') return null;
  const summary = summarizeResponse(row.application, row.lines);
  const inbondNumber = summary.keys.inbondNumber;
  if (!inbondNumber) return null;
  const tx = await latestSend({ inbondNumber, environment: row.environment, entityType: { in: ['inbond_filing', 'inbond_event'] } });
  if (!tx?.entityId) return null;
  if (tx.status === 'NOT_RECEIVED') return answeredAfterAll(tx.id, summary);
  const filingId = tx.entityType === 'inbond_event'
    ? (await prisma.inbondEvent.findUnique({ where: { id: tx.entityId }, select: { filingId: true } }))?.filingId
    : tx.entityId;
  if (!filingId) return null;
  await applyInbondStatusNotification({ filingId, summary });
  return { entityType: 'inbond_filing', entityId: filingId, transmissionId: tx.id, parsed: summary };
};
