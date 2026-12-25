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
import { prisma } from '../config/database.js';
import { keepOriginals, type InboundEnvironment } from './cbp/inbound.js';
import { dispatchStored, inboundEnvironment } from './cbp/inboundJob.js';
import { readRecord, writeRecord, type RecordRow } from './cbp/recordCopy.js';
import { whatOf } from './cbp/unanswered.js';
import type { PriorState } from './cbp/unsentRollback.js';
import { HELD_AFTER_RESTORE } from './shipmentBilling.js';

interface Stamp { number: number; savedAt: string }
type Transmission = Pick<Prisma.CbpTransmissionUncheckedCreateInput,
  'orgId' | 'environment' | 'application' | 'action' | 'entryNumber' | 'isfTransactionNumber' | 'inbondNumber' | 'reference' | 'awbKey' | 'filerCode' | 'userDataTag' | 'wireText'>
  & { id: string; entityType: string; entityId: string };
type Sent = Stamp & { kind: 'sent'; priorState: PriorState | null; record: RecordRow[] } & Transmission;
type Received = Stamp & { kind: 'received'; environment: InboundEnvironment; mqMessageId: string; rawText: string; application?: string; userDataTag?: string; raw?: string };
type Assigned = Stamp & { kind: 'entry-number'; orgId: string; blockId: string; entryNumber: string };
export type Copy = Sent | Received | Assigned;

/** Said to the person running this; nothing more is done. */
export class SettleError extends Error {}

const one = { where: { id: 1 } };
const nameOf = (t: Partial<Transmission>) => t.entryNumber ?? t.isfTransactionNumber ?? t.inbondNumber ?? t.awbKey ?? t.reference ?? `record ${t.entityId}`;
/** An ISF has no number until CBP accepts it: its bill of lading then. */
const billOf = (record?: RecordRow[]) => record?.[0]?.row.house_bol ?? record?.[0]?.row.master_bol;
const describe = (t: Transmission & { record?: RecordRow[] }) => `${whatOf(t as never).what} ${billOf(t.record) ?? nameOf(t)}`;

/** The copies, in order. Refuses a set with a hole in it: what is missing could be a filing. */
export async function readCopies(text: string): Promise<Copy[]> {
  const byNumber = new Map<number, Copy>();
  for (const [i, line] of text.split('\n').entries()) {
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

async function unknownOf(copies: Copy[]): Promise<{ sent: Sent[]; received: Received[]; assigned: Assigned[] }> {
  const { nextNumber } = await prisma.offsiteCopyState.findUniqueOrThrow(one);
  const sent = copies.filter((c) => c.kind === 'sent');
  const received = copies.filter((c) => c.kind === 'received');
  const sentIds = new Set((await prisma.cbpTransmission.findMany({ select: { id: true } })).map((t) => t.id));
  const messages = new Set((await prisma.cbpInboundMessage.findMany({ where: { part: 0 }, select: { environment: true, mqMessageId: true } })).map((m) => `${m.environment} ${m.mqMessageId}`));
  return {
    sent: sent.filter((c) => !sentIds.has(c.id)),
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
  await prisma.offsiteCopyState.update({ ...one, data: { restoredAt: now, billByHandBefore: now } });
  // Attempts since the backup are forgotten here, so another one could charge the card again.
  await prisma.shipmentCharge.updateMany({ where: { status: { in: ['processing', 'failed', 'requires_action'] } }, data: { status: 'skipped', lastError: HELD_AFTER_RESTORE } });
  // The sweeper would take these for never sent, and they may have left right after the backup.
  await prisma.$executeRaw`UPDATE cbp_transmissions SET status = 'UNKNOWN', send_started_at = COALESCE(send_started_at, created_at), last_error = ${MAYBE_SENT}, updated_at = now() WHERE status = 'QUEUED'`;

  await dispatchStored(inboundEnvironment());
  for (const copy of [...news.sent, ...news.received].sort((a, b) => a.number - b.number)) {
    if (copy.kind === 'sent') await putBackSend(copy, say);
    else await putBackMessage(copy);
  }
  await moveBlocks(copies.filter((c) => c.kind === 'entry-number'), news.assigned, say);
  for (const line of await leftToDo(news)) say(line);

  const last = copies.at(-1)?.number ?? 0;
  await prisma.$transaction([
    prisma.auditLog.create({ data: { action: 'offsite.restore_settled', newValue: { lastCopy: last, sends: news.sent.map((c) => c.id), messages: news.received.length, entryNumbers: news.assigned.map((c) => c.entryNumber) } } }),
    prisma.offsiteCopyState.update({ ...one, data: { nextNumber: last + 1, maybeStored: false, skippedOne: false, restoredAt: null } }),
  ]);
}

const MAYBE_SENT = 'Sent, or about to be, when the server was lost. CBP may have it.';

async function putBackSend(copy: Sent, say: (line: string) => void): Promise<void> {
  const { number: _number, savedAt, kind: _kind, priorState, record, ...transmission } = copy;
  const at = new Date(savedAt);
  const store = async (db: Prisma.TransactionClient, orgId = transmission.orgId) => {
    const prior = priorState?.kind === 'abi_document'
      ? { ...priorState, releaseAnswerId: (await db.abiDocument.findUnique({ where: { id: copy.entityId }, select: { releaseAnswerId: true } }))?.releaseAnswerId ?? null }
      : priorState;
    await db.cbpTransmission.create({
      data: {
        ...transmission, orgId, status: 'UNKNOWN', lastError: MAYBE_SENT, createdAt: at, sendStartedAt: at, sendProtocol: 2,
        ...(prior && { priorState: prior as unknown as Prisma.InputJsonValue }),
      },
    });
    if (priorState) await closeUndone(db, copy, priorState.lastTransmissionId);
  };
  try {
    await prisma.$transaction(async (db) => {
      // An entry gets this only once the send is over; billing goes by it.
      await writeRecord(db, record.map((r) => (r.table === 'abi_documents' ? { ...r, row: { ...r.row, sent_at: savedAt } } : r)));
      await store(db);
    });
  } catch (err) {
    // Not its message: that can hold the whole record.
    const reason = /Code: `(\w+)`/.exec(String(err))?.[1] ?? (err as { code?: string }).code ?? (err as Error).name;
    say(`COULD NOT PUT BACK: ${describe(copy)}, sent ${savedAt}. Enter it by hand from copy ${copy.number} and do not send it again before checking ACE. (Error ${reason})`);
    const org = copy.orgId && (await prisma.organization.findUnique({ where: { id: copy.orgId }, select: { id: true } }));
    await prisma.$transaction((db) => store(db, org ? copy.orgId : null));
  }
}

/**
 * This send found its record as it was after `previous`. So those in between
 * were undone, by the app or our staff: CBP did not get them.
 */
async function closeUndone(db: Prisma.TransactionClient, copy: Sent, previous: string | null): Promise<void> {
  const since = previous ? (await db.cbpTransmission.findUnique({ where: { id: previous }, select: { createdAt: true } }))?.createdAt : new Date(0);
  if (!since) return;
  await db.cbpTransmission.updateMany({
    where: { entityType: copy.entityType, entityId: copy.entityId, status: 'UNKNOWN', priorState: { not: Prisma.AnyNull }, createdAt: { gt: since, lt: new Date(copy.savedAt) } },
    // Settled long ago: nobody has to be told now.
    data: { status: 'NOT_RECEIVED', lastError: 'CBP did not receive this, as was found before the restore.', alertedFor: 'NOT_RECEIVED', staffAlertedFor: 'NOT_RECEIVED' },
  });
}

async function putBackMessage({ environment, mqMessageId, rawText, application, userDataTag, raw, savedAt }: Received): Promise<void> {
  if (raw !== undefined) await keepOriginals(environment, [{ msgId: mqMessageId, raw }]);
  await prisma.cbpInboundMessage.create({ data: { environment, mqMessageId, rawText, application, userDataTag, receivedAt: new Date(savedAt) } });
  await dispatchStored(environment);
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

async function leftToDo({ sent, assigned }: Awaited<ReturnType<typeof unknownOf>>): Promise<string[]> {
  const unsettled = await prisma.cbpTransmission.findMany({ where: { status: 'UNKNOWN' }, orderBy: { createdAt: 'asc' } });
  const unmatched = await prisma.cbpInboundMessage.count({ where: { OR: [{ dispatchedAt: null }, { matchedEntityType: null, reviewedAt: null }] } });
  const held = await prisma.shipmentCharge.findMany({ where: { lastError: HELD_AFTER_RESTORE }, select: { filingId: true, abiDocumentId: true, amountCents: true } });
  const records = new Map(sent.map((c) => [c.id, c.record]));
  const lines = unsettled.map((t) => `CHECK IN ACE: ${describe({ ...(t as Transmission), record: records.get(t.id) })}, sent ${t.createdAt.toISOString()}. CBP may or may not have it. Settle it on the CBP traffic page.`);
  for (const copy of sent) {
    if (copy.record.length > 0 && (await readRecord(copy.entityType, copy.entityId)).length === 0) lines.push(`NOT IN THE DATABASE: ${describe(copy)}, sent ${copy.savedAt}, copy ${copy.number}.`);
  }
  for (const { entryNumber } of assigned) {
    const flat = entryNumber.replace(/-/g, '');
    const used = await prisma.cbpTransmission.count({ where: { entryNumber: flat } });
    if (used === 0) lines.push(`CHECK IN ACE: entry number ${entryNumber} was assigned, but we have no send for it. It may have been filed through CustomsCity.`);
  }
  if (unmatched > 0) lines.push(`READ: ${unmatched} messages from CBP that match no filing, or could not be handled.`);
  lines.push(...held.map((c) => `CHECK IN STRIPE: ${c.filingId ? `ISF ${c.filingId}` : `entry ${c.abiDocumentId}`}, $${(c.amountCents / 100).toFixed(2)}, may have been paid already. We do not charge it.`));
  return lines;
}
