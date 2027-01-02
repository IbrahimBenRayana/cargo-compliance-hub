/**
 * After a database was restored from a backup: catch up with what was sent to
 * CBP and received from it since, from the off-site copies (offsiteCopy.ts),
 * so that nothing is filed twice and no entry number is used twice. Run by a
 * person, with the app stopped (docs/ops/OFFSITE_BACKUP.md).
 *
 * The copies are gone through in their order, which is the order things
 * happened in. A send puts its record back as it was then, and counts as
 * UNKNOWN: a copy means it was about to leave, not that it did. An answer goes
 * through the usual handling. What is still UNKNOWN at the end is for a person
 * to settle (cbp/resolveSend.ts), and so is money: see billByHandBefore.
 *
 * Sending stays locked until the end, and a run that broke off can be repeated.
 */
import { Prisma } from '@prisma/client';
import fs from 'node:fs';
import path from 'node:path';
import { prisma } from '../config/database.js';
import { keepOriginals, type InboundEnvironment } from './cbp/inbound.js';
import { dispatchStored, inboundEnvironment } from './cbp/inboundJob.js';
import { putBackApproval, readRecord, writeRecord, type RecordRow } from './cbp/recordCopy.js';
import { settleAirBill } from './cbp/nativeAirAms.js';
import { SPLIT } from './cbp/splitAnswers.js';
import { whatOf } from './cbp/unanswered.js';
import type { PriorState } from './cbp/unsentRollback.js';
import { uploadsDir } from './docExtraction/store.js';
import { billShipment, HELD_AFTER_RESTORE } from './shipmentBilling.js';

interface Stamp { number: number; savedAt: string }
type Transmission = Pick<Prisma.CbpTransmissionUncheckedCreateInput,
  'orgId' | 'environment' | 'application' | 'action' | 'entryNumber' | 'isfTransactionNumber' | 'inbondNumber' | 'reference' | 'awbKey' | 'filerCode' | 'userDataTag' | 'wireText' | 'approvalId'>
  & { id: string; entityType: string; entityId: string };
type Sent = Stamp & { kind: 'sent'; priorState: PriorState | null; record: RecordRow[]; /** What let it go, when the broker wants approvals. */ approval?: RecordRow['row']; /** A document sent to CBP, in base64: the backup of the files can be older than its send. */ file?: { name: string; sha256: string; base64: string }; unhandled: string[] } & Transmission;
type Received = Stamp & { kind: 'received'; environment: InboundEnvironment; mqMessageId: string; rawText: string; application?: string; userDataTag?: string; receivedAt: string; raw?: string };
type Assigned = Stamp & { kind: 'entry-number'; orgId: string; blockId: string; entryNumber: string };
export type Copy = Sent | Received | Assigned;

/** Said to the person running this; nothing more is done. */
export class SettleError extends Error {}

const one = { where: { id: 1 } };
const nameOf = (t: Partial<Transmission>) => t.entryNumber ?? t.isfTransactionNumber ?? t.inbondNumber ?? t.awbKey ?? t.reference ?? `record ${t.entityId}`;
/** An ISF has no number until CBP accepts it: its bill of lading then. */
const billOf = (record?: RecordRow[]) => record?.[0]?.row.house_bol ?? record?.[0]?.row.master_bol;
/** The rows of one shipment share this one: an entry and its release, an in-bond and its events. */
const mainId = (copy: Sent) => copy.record[0]?.row.id;
const describe = (t: Transmission & { record?: RecordRow[] }) => `${whatOf(t as never).what} ${billOf(t.record) ?? nameOf(t)}`;

/** Not readline: that also ends a line at two characters that can be in a customer's text. */
export async function* linesOf(chunks: AsyncIterable<string>): AsyncGenerator<string> {
  let rest = '';
  for await (const chunk of chunks) {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop()!;
    yield* lines;
  }
  yield rest;
}

/** The copies, in order. Refuses a set with a hole in it: what is missing could be a filing. */
export async function readCopies(lines: AsyncIterable<string> | Iterable<string>): Promise<Copy[]> {
  const byNumber = new Map<number, Copy>();
  let i = -1;
  for await (const line of lines) {
    i++;
    if (!line.trim()) continue;
    let copy: Copy;
    try { copy = JSON.parse(line) as Copy; } catch { throw new SettleError(`Line ${i + 1} is not a copy.`); }
    if (!Number.isInteger(copy?.number) || !['sent', 'received', 'entry-number'].includes(copy.kind)) throw new SettleError(`Line ${i + 1} is not a copy.`);
    byNumber.set(copy.number, copy);
  }
  const copies = [...byNumber.values()].sort((a, b) => a.number - b.number);
  const { nextNumber } = await prisma.offsiteCopyState.findUniqueOrThrow(one);
  if (copies.length === 0) {
    if (nextNumber === 1) return [];
    throw new SettleError(`There are no copies, but this database made ${nextNumber - 1}.`);
  }
  const [first, last] = [copies[0].number, copies.at(-1)!.number];
  const hole = copies.find((c, i) => c.number !== first + i);
  if (hole) throw new SettleError(`Copies are missing right before number ${hole.number}.`);
  if (first > nextNumber) throw new SettleError(`Copies ${nextNumber} to ${first - 1} are missing.`);
  if (last < nextNumber - 1) throw new SettleError(`This database made copy ${nextNumber - 1}, but the last one here is ${last}. Are these the copies of this server, downloaded just now?`);
  return copies;
}

/** The same thing can be copied twice, when we did not hear that the first was stored. */
function firsts<T>(items: T[], key: (item: T) => string): T[] {
  const seen = new Set<string>();
  return items.filter((item) => !seen.has(key(item)) && seen.add(key(item)));
}

/** `sentSince` also has the sends that an earlier run, which broke off, already stored. */
async function unknownOf(copies: Copy[]): Promise<{ sent: Sent[]; sentSince: Sent[]; received: Received[]; assigned: Assigned[] }> {
  const { nextNumber } = await prisma.offsiteCopyState.findUniqueOrThrow(one);
  const sent = firsts(copies.filter((c) => c.kind === 'sent'), (c) => c.id);
  const received = firsts(copies.filter((c) => c.kind === 'received'), (c) => `${c.environment} ${c.mqMessageId}`);
  const sentIds = new Set((await prisma.cbpTransmission.findMany({ select: { id: true } })).map((t) => t.id));
  const messages = new Set((await prisma.cbpInboundMessage.findMany({ where: { part: 0 }, select: { environment: true, mqMessageId: true } })).map((m) => `${m.environment} ${m.mqMessageId}`));
  return {
    sent: sent.filter((c) => !sentIds.has(c.id)),
    sentSince: sent.filter((c) => c.number >= nextNumber),
    received: received.filter((c) => !messages.has(`${c.environment} ${c.mqMessageId}`)),
    assigned: copies.filter((c) => c.kind === 'entry-number').filter((c) => c.number >= nextNumber),
  };
}

/** What the copies hold that this database does not. Changes nothing. */
export async function reportRestore(copies: Copy[]): Promise<string[]> {
  const { sent, received, assigned } = await unknownOf(copies);
  const underway = await prisma.cbpTransmission.findMany({ where: { status: 'QUEUED' } });
  const answered = new Set(received.map((m) => m.userDataTag).filter(Boolean));
  return [
    `${copies.length} copies read. This database does not know ${sent.length} sends, ${received.length} messages from CBP and ${assigned.length} entry numbers.`,
    ...sent.map((c) => `Send ${c.number}, ${c.savedAt}: ${describe(c)}, ${answered.has(c.userDataTag) ? 'CBP answered' : 'no answer with its tag'}`),
    ...underway.map((t) => `Being sent when the backup was made, ${t.createdAt.toISOString()}: ${describe(t as Transmission)}`),
    ...assigned.map((c) => `Entry number ${c.entryNumber}, assigned ${c.savedAt}`),
  ];
}

/** Does it, and says what is left for a person. `say` hears of a problem at once, in case the run breaks off. */
export async function settleRestore(copies: Copy[], say: (line: string) => void): Promise<void> {
  // Only over the network: a psql on the database's own machine is no app.
  const [{ others }] = await prisma.$queryRaw<[{ others: bigint }]>`
    SELECT count(*) AS others FROM pg_stat_activity WHERE datname = current_database() AND client_addr <> inet_client_addr()`;
  if (others > 0) throw new SettleError('Something else is connected to this database. Stop the app first.');

  const news = await unknownOf(copies);
  const now = new Date();
  // Kept from an earlier run that broke off.
  const since = (await prisma.offsiteCopyState.findUniqueOrThrow(one)).restoredAt ?? now;
  await prisma.offsiteCopyState.update({ ...one, data: { restoredAt: since, billByHandBefore: now } });
  // Attempts since the backup are forgotten here, so another one could charge the card again.
  await prisma.shipmentCharge.updateMany({ where: { status: { in: ['processing', 'failed', 'requires_action'] } }, data: { status: 'skipped', lastError: HELD_AFTER_RESTORE } });
  // The sweeper would take these for never sent, and they may have left right after the backup.
  await prisma.$executeRaw`UPDATE cbp_transmissions SET status = 'UNKNOWN', send_started_at = COALESCE(send_started_at, created_at), last_error = ${MAYBE_SENT}, updated_at = now() WHERE status = 'QUEUED'`;

  await settleAirBills();
  await dispatchStored(inboundEnvironment());
  for (const copy of [...news.sent, ...news.received].sort((a, b) => a.number - b.number)) {
    if (copy.kind === 'received') {
      await putBackMessage(copy);
      continue;
    }
    await putBackSend(copy, say);
    if (copy.entityType === 'filing') await relink(news.sentSince); // before an answer bills the entry
  }
  await moveBlocks(copies.filter((c) => c.kind === 'entry-number'), news.assigned, say);
  await relink(news.sentSince, say);
  await billMissed(news.sentSince, say);
  for (const line of await leftToDo(news, since)) say(line);

  const last = copies.at(-1)?.number ?? 0;
  await prisma.$transaction([
    prisma.auditLog.create({ data: { action: 'offsite.restore_settled', newValue: { lastCopy: last, sends: news.sentSince.map((c) => c.id), messages: news.received.length, entryNumbers: news.assigned.map((c) => c.entryNumber) } } }),
    prisma.offsiteCopyState.update({ ...one, data: { nextNumber: last + 1, maybeStored: false, skippedOne: false, restoredAt: null } }),
  ]);
}

const MAYBE_SENT = 'Sent, or about to be, when the server was lost. CBP may have it.';

async function putBackSend(copy: Sent, say: (line: string) => void): Promise<void> {
  const { number: _number, savedAt, kind: _kind, priorState, record, unhandled, approval, file: _file, ...transmission } = copy;
  const at = new Date(savedAt);
  const store = async (db: Prisma.TransactionClient, orgId = transmission.orgId) => {
    const prior = priorState?.kind === 'abi_document'
      ? { ...priorState, releaseAnswerId: (await db.abiDocument.findUnique({ where: { id: copy.entityId }, select: { releaseAnswerId: true } }))?.releaseAnswerId ?? null }
      : priorState;
    if (approval && orgId) await putBackApproval(db, approval);
    await db.cbpTransmission.create({
      data: {
        ...transmission, orgId, status: 'UNKNOWN', lastError: MAYBE_SENT, createdAt: at, sendStartedAt: at, sendProtocol: 2,
        ...(prior && { priorState: prior as unknown as Prisma.InputJsonValue }),
      },
    });
    if (priorState) await closeUndone(db, copy, priorState);
    // The documents this correction named (dis/references.ts): their own copies are from before it.
    const named = copy.entityType === 'abi_document' ? [...(transmission.wireText ?? '').matchAll(/^SE20DIS(\S+)/gm)].map((m) => m[1]) : [];
    if (named.length > 0) await db.disSubmission.updateMany({ where: { abiDocumentId: copy.entityId!, reference: { in: named } }, data: { carriedBy: copy.id } });
  };
  let gaveUp: string[] = [];
  try {
    await prisma.$transaction(async (db) => {
      // An entry gets this only once the send is over; billing goes by it. Not from a release: its summary was not sent then.
      gaveUp = await writeRecord(db, record.map((r) => (r.table === 'abi_documents' && copy.entityType === 'abi_document' ? { ...r, row: { ...r.row, sent_at: savedAt } } : r)));
      await store(db);
      // What CBP had said already, but was not in the record yet when it was copied: once more.
      await db.cbpInboundMessage.updateMany({
        where: { environment: copy.environment, mqMessageId: { in: unhandled }, OR: [{ matchedEntityType: null }, { matchedEntityType: { not: SPLIT } }] },
        data: { dispatchedAt: null },
      });
    });
  } catch (err) {
    // Not its message: that can hold the whole record.
    const reason = /Code: `(\w+)`/.exec(String(err))?.[1] ?? (err as { code?: string }).code ?? (err as Error).name;
    say(`COULD NOT PUT BACK: ${describe(copy)}, sent ${savedAt} (error ${reason})`);
    const org = copy.orgId && (await prisma.organization.findUnique({ where: { id: copy.orgId }, select: { id: true } }));
    await prisma.$transaction((db) => store(db, org ? copy.orgId : null));
    return;
  }
  for (const id of gaveUp) say(`SAME NUMBER: draft ${id} had the number of ${describe(copy)}, which was sent. It lost that number: delete it if it is for the same shipment.`);
  await settleAirBills();
  if (unhandled.length > 0) await dispatchStored(copy.environment as InboundEnvironment);
}

/**
 * This send found its record as it was after `previous`. So those in between
 * were undone, by the app or our staff: CBP did not get them.
 */
async function closeUndone(db: Prisma.TransactionClient, copy: Sent, prior: PriorState): Promise<void> {
  if (prior.kind === 'dis_submission') return; // each has one message, so there was none before
  const previous = prior.lastTransmissionId;
  // The events of an in-bond take turns with it.
  const sameRecord = prior.kind === 'inbond'
    ? { entityType: { in: ['inbond_filing', 'inbond_event'] }, priorState: { path: ['filingId'], equals: prior.filingId } }
    : { entityType: copy.entityType, entityId: copy.entityId, priorState: { not: Prisma.AnyNull } };
  const since = previous ? (await db.cbpTransmission.findUnique({ where: { id: previous }, select: { createdAt: true } }))?.createdAt : new Date(0);
  const ofRecord = since ? [{ ...sameRecord, createdAt: { gt: since, lt: new Date(copy.savedAt) } }] : [];
  const undone = await db.cbpTransmission.findMany({
    where: { status: 'UNKNOWN', id: { not: copy.id }, OR: [...ofRecord, ...undoneBeside(copy)] },
    select: { id: true, priorState: true },
  });
  for (const { id, priorState } of undone) {
    const event = (priorState as unknown as { event?: { id: string; status: string; transmissionId: string | null; rejectionReason: string | null; respondedAt: string | null } | null }).event;
    // Unless it is the one being sent now, again.
    if (event && event.id !== copy.entityId) await db.inbondEvent.updateMany({ where: { id: event.id, transmissionId: id }, data: { ...event, id: undefined } });
  }
  await db.cbpTransmission.updateMany({
    where: { id: { in: undone.map((t) => t.id) } },
    // Settled long ago: nobody has to be told now.
    data: { status: 'NOT_RECEIVED', lastError: 'CBP did not receive this, as was found before the restore.', alertedFor: 'NOT_RECEIVED', staffAlertedFor: 'NOT_RECEIVED' },
  });
}

/** An entry and its release never wait for CBP at once: when one was sent with nothing of the other waiting or on file, CBP did not get the other. */
function undoneBeside(copy: Sent): Prisma.CbpTransmissionWhereInput[] {
  const [entityType, table] = copy.entityType === 'cargo_release' ? ['abi_document', 'abi_documents'] : ['cargo_release', 'cargo_releases'];
  if (!['cargo_release', 'abi_document'].includes(copy.entityType)) return [];
  const other = copy.record.find((r) => r.table === table)?.row;
  if (!other || other.pending_action || other.cbp_state !== 'NOT_ON_FILE') return [];
  return [{ entityType, entityId: other.id, createdAt: { lt: new Date(copy.savedAt) } }];
}

async function putBackMessage({ environment, mqMessageId, rawText, application, userDataTag, raw, receivedAt }: Received): Promise<void> {
  if (raw !== undefined) await keepOriginals(environment, [{ msgId: mqMessageId, raw }]);
  await prisma.cbpInboundMessage.create({ data: { environment, mqMessageId, rawText, application, userDataTag, receivedAt } });
  await dispatchStored(environment);
}

/** The app does this right after a send; an answer waits until it is done. */
async function settleAirBills(): Promise<void> {
  for (const bill of await prisma.airHouseWaybill.findMany({ where: { status: 'SENDING', lastTransmissionId: { not: null } }, select: { id: true, lastAction: true, lastTransmissionId: true } })) {
    await settleAirBill(bill, bill.lastTransmissionId!);
  }
}

/** An entry can have been sent before its ISF, and so come back before it. */
async function relink(sent: Sent[], say?: (line: string) => void): Promise<void> {
  const lastOf = (some: Sent[]) => new Map(some.filter((c) => c.record.length > 0).map((c) => [mainId(c)!, c]));
  const latest = lastOf(sent.filter((c) => c.entityType === 'abi_document' || c.entityType === 'cargo_release'));
  for (const copy of say ? lastOf(sent).values() : []) {
    const clientId = copy.record[0].row.client_id as string | null | undefined;
    if (clientId && !(await prisma.client.findUnique({ where: { id: clientId }, select: { id: true } }))) say!(`LINK LOST: the client chosen for ${describe(copy)} is lost. Add the client again and choose it.`);
  }
  for (const [entryId, copy] of latest) {
    const { filing_id: filingId, manifest_query_id: lookup } = copy.record[0].row as unknown as { filing_id: string | null; manifest_query_id: string | null };
    if (say && lookup && !(await prisma.manifestQuery.findUnique({ where: { id: lookup }, select: { id: true } }))) say(`LINK LOST: the bill lookup of ${describe(copy)} is lost.`);
    if (!filingId) continue;
    if (await prisma.filing.findUnique({ where: { id: filingId }, select: { id: true } })) await prisma.abiDocument.updateMany({ where: { id: entryId, filingId: null }, data: { filingId } });
    else say?.(`LINK LOST: ${describe(copy)} was linked to an ISF that was never sent, and is lost.`);
  }
}

/** On file with CBP, but the replay came to no charge: it is written down like the others, for a person to look at. */
async function billMissed(sent: Sent[], say: (line: string) => void): Promise<void> {
  const of = (entityType: string) => ({ in: sent.filter((c) => c.entityType === entityType).map((c) => c.entityId) });
  const isfs = () => prisma.filing.findMany({ where: { id: of('filing'), cbpState: 'ON_FILE', shipmentCharge: null }, select: { id: true, orgId: true } });
  const entries = () => prisma.abiDocument.findMany({ where: { id: of('abi_document'), status: 'ACCEPTED', shipmentCharge: null }, select: { id: true, orgId: true } });
  for (const { id, orgId } of await isfs()) await billShipment({ filingId: id }, orgId);
  for (const { id, orgId } of await entries()) await billShipment({ abiDocumentId: id }, orgId);
  // Such as for a customer who chose a plan after the backup.
  const none = 'was accepted, and there is no charge on record. It may have been paid.';
  for (const { id } of await isfs()) say(`CHECK IN STRIPE: ISF ${id} ${none}`);
  for (const { id } of await entries()) say(`CHECK IN STRIPE: entry ${id} ${none}`);
}

/** Whether the record is as this send, or a later one, left it. */
async function isBack(copy: Sent, sent: Sent[]): Promise<boolean> {
  // This database knows that it never reached CBP: the record was put back then.
  if (await prisma.cbpTransmission.count({ where: { id: copy.id, status: { in: ['FAILED', 'NOT_RECEIVED'] } } })) return true;
  const rows = await readRecord(copy.entityType, copy.entityId);
  const row = copy.entityType === 'cargo_release' ? rows.at(-1) : rows[0];
  if (!row) return false;
  const pointer = row.row.last_transmission_id;
  return !copy.priorState || copy.priorState.kind === 'dis_submission' || sent.some((c) => c.id === pointer && c.number >= copy.number);
}

/** Drafts for the same shipment that were never sent: one may have been deleted since the backup, and filed anew. */
async function sameShipment(copy: Sent): Promise<string[]> {
  const row = copy.record[0]?.row as Record<string, string | null> | undefined;
  if (!row || !copy.orgId || copy.action !== 'A') return [];
  const unsent = { orgId: copy.orgId, id: { not: mainId(copy) }, lastTransmissionId: null };
  if (copy.entityType === 'filing' && (row.house_bol || row.master_bol)) {
    const bill = row.house_bol ? { houseBol: row.house_bol } : { masterBol: row.master_bol };
    return (await prisma.filing.findMany({ where: { ...unsent, ...bill, status: 'draft' }, select: { id: true } })).map((r) => r.id);
  }
  if ((copy.entityType === 'abi_document' || copy.entityType === 'cargo_release') && row.mbol_number) {
    return (await prisma.abiDocument.findMany({ where: { ...unsent, cargoRelease: null, mbolNumber: row.mbol_number, hbolNumber: row.hbol_number, status: 'DRAFT' }, select: { id: true } })).map((r) => r.id);
  }
  if (copy.entityType === 'inbond_filing' && row.inbond_number) {
    return (await prisma.inbondFiling.findMany({ where: { ...unsent, inbondNumber: row.inbond_number }, select: { id: true } })).map((r) => r.id);
  }
  return [];
}

/** Every assigned number counts, also one the backup knows: going up twice does no harm. */
async function moveBlocks(all: Assigned[], news: Assigned[], say: (line: string) => void): Promise<void> {
  for (const { orgId, blockId, entryNumber } of all) {
    const [filerCode, sequence] = entryNumber.split('-');
    const next = Number(sequence) + 1;
    const moved = await prisma.$executeRaw`
      UPDATE entry_number_blocks SET next_sequence = GREATEST(next_sequence, ${next}), updated_at = now()
      WHERE id = ${blockId}::uuid OR (org_id = ${orgId}::uuid AND filer_code = ${filerCode} AND ${next - 1} BETWEEN range_start AND range_end)`;
    if (moved === 0 && news.some((c) => c.entryNumber === entryNumber)) say(`NO BLOCK for entry number ${entryNumber} (organization ${orgId}). When its block is added again, it must start after this number.`);
  }
}

async function leftToDo({ sentSince: sent, assigned }: Awaited<ReturnType<typeof unknownOf>>, since: Date): Promise<string[]> {
  const unsettled = await prisma.cbpTransmission.findMany({ where: { status: 'UNKNOWN' }, orderBy: { createdAt: 'asc' } });
  const unmatched = await prisma.cbpInboundMessage.count({ where: { OR: [{ dispatchedAt: null }, { matchedEntityType: null, reviewedAt: null }] } });
  const held = await prisma.shipmentCharge.findMany({ where: { lastError: HELD_AFTER_RESTORE, updatedAt: { gte: since } }, select: { orgId: true, filingId: true, abiDocumentId: true, amountCents: true } });
  const records = new Map(sent.map((c) => [c.id, c.record]));
  const lines = unsettled.map((t) => `CHECK IN ACE: ${describe({ ...(t as Transmission), record: records.get(t.id) })}, sent ${t.createdAt.toISOString()}. CBP may or may not have it. Settle it on the CBP traffic page.`);
  const said = new Set<string>();
  for (const copy of sent) {
    if (copy.record.length > 0 && !(await isBack(copy, sent))) lines.push(`NOT PUT BACK: ${describe(copy)}, sent ${copy.savedAt}. Enter it by hand from copy ${copy.number}, and do not send it again before checking ACE.`);
    for (const id of await sameShipment(copy)) if (!said.has(`${mainId(copy)} ${id}`) && said.add(`${mainId(copy)} ${id}`)) lines.push(`SAME SHIPMENT: draft ${id} is for the shipment of ${describe(copy)}, which was sent. Delete the draft unless it is needed too.`);
  }
  for (const copy of sent) {
    if (!copy.file) continue;
    const now = await prisma.cbpTransmission.findUnique({ where: { id: copy.id }, select: { status: true } });
    if (now && ['FAILED', 'NOT_RECEIVED'].includes(now.status)) continue; // CBP did not get it
    const document = (await prisma.disSubmission.findUnique({ where: { id: copy.entityId }, select: { document: { select: { storagePath: true } } } }))?.document;
    if (!document || !fs.existsSync(path.join(uploadsDir(), document.storagePath))) lines.push(`FILE NOT HERE: ${copy.file.name}, a document of entry ${copy.entryNumber}, sent to CBP or about to be ${copy.savedAt}. Take it from copy ${copy.number}, where it is in base64, and add it to that entry again.`);
  }
  for (const { entryNumber } of assigned) {
    const flat = entryNumber.replace(/-/g, '');
    const used = await prisma.cbpTransmission.count({ where: { entryNumber: flat } });
    if (used === 0) lines.push(`CHECK IN ACE: entry number ${entryNumber} was assigned, but we have no send for it. It may have been filed through CustomsCity.`);
  }
  if (unmatched > 0) lines.push(`READ: ${unmatched} messages from CBP that match no filing, or could not be handled.`);
  lines.push(...held.map((c) => `CHECK IN STRIPE: ${c.filingId ? `ISF ${c.filingId}` : `entry ${c.abiDocumentId}`}, $${(c.amountCents / 100).toFixed(2)}, may have been paid already. We do not charge it.`));
  const blocked = await prisma.subscription.findMany({ where: { status: 'delinquent', orgId: { in: held.map((c) => c.orgId) } }, select: { orgId: true } });
  lines.push(...blocked.map(({ orgId }) => `BLOCKED: organization ${orgId} cannot file because of an unpaid charge. Unblock it when Stripe shows it was paid.`));
  return lines;
}
