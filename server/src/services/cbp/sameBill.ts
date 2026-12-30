/**
 * One bill, one live ISF and one live entry. A second one can be right (a
 * split shipment), so it is not forbidden, but somebody has to say why.
 *
 * Asked inside the claim, after a lock on the organization: of two sends at
 * the same moment the second waits, and then sees the first.
 */
import type { AbiDocument, Filing, Prisma } from '@prisma/client';
import type { AbiManifest } from '../abi/types.js';
import { wireBills } from '../../abi-engine/payload/bills.js';
import { isfEditsToRow } from './isfLifecycle.js';

/** `under`: the master of an air house bill. Those have no issuer code, and two forwarders can use the same number. */
export interface Bill { issuer?: string; number: string; under?: string }
export interface SameBill { id: string; status: string; createdAt: Date; entryNumber?: string | null; bill: string }

const flat = (v: unknown) => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/** A house bill counts under its own number; a master is shared by many houses. */
export function isfBills(f: Pick<Filing, 'masterBol' | 'houseBol' | 'scacCode' | 'houseBillScac'>): Bill[] {
  const [master, house] = [flat(f.masterBol), flat(f.houseBol)];
  const number = house || master;
  if (!number) return [];
  // Only what was typed: the carrier is a guess for a house bill, and a guess must not make it another bill.
  const issuer = flat(house ? f.houseBillScac : f.scacCode);
  return [{ number, ...(issuer && { issuer }) }];
}

const AIR = new Set(['40', '41']);

export function entryBills(payload: unknown): Bill[] {
  const body = payload as { manifest?: AbiManifest[]; modeOfTransport?: string } | null;
  return (Array.isArray(body?.manifest) ? body.manifest : []).flatMap((m) => {
    if (!m?.bill?.mBOL && !m?.bill?.hBOL) return [];
    const last = wireBills(m, body!.modeOfTransport).bills.at(-1)!;
    const number = flat(last.identifier);
    const under = last.type === 'H' && AIR.has(body!.modeOfTransport ?? '') ? flat(m.bill.mBOL) : '';
    return number ? [{ number, ...(last.issuerCode && { issuer: flat(last.issuerCode) }), ...(under && { under }) }] : [];
  });
}

const full = ({ issuer, number }: Bill) => (issuer && !number.startsWith(issuer) ? issuer + number : number);

/** The same bill, however it was typed: with the issuer's code in front, beside it, or left out. In doubt it is the same, and a person decides. */
export function isSameBill(a: Bill, b: Bill): boolean {
  if (a.under && b.under && a.under !== b.under) return false;
  // Every way to read it as a number with its issuer in front.
  const whole = ({ issuer, number }: Bill) => [...(CODED.test(number) ? [number] : []), ...(issuer ? [full({ issuer, number })] : [])];
  const [x, y] = [whole(a), whole(b)];
  if (x.length > 0 && y.length > 0) {
    // Four letters in front can also be the start of the number itself, its issuer left out.
    const bareOf = (whole: string[], other: Bill) => !other.issuer && whole.some((v) => v.slice(4) === other.number);
    return x.some((v) => y.includes(v)) || bareOf(x, b) || bareOf(y, a);
  }
  if (x.length === 0 && y.length === 0) return a.number === b.number;
  const [coded, bare] = x.length > 0 ? [a, b] : [b, a];
  return coded.number === bare.number || [...x, ...y].some((v) => v.slice(4) === bare.number);
}
const CODED = /^[A-Z]{4}./;

type Kind = 'filing' | 'abi_document';

/** The other ISFs or entries of this organization that CBP has, or may have, for one of these bills. Holds the lock until the transaction ends. */
export async function othersOnBill(tx: Prisma.TransactionClient, kind: Kind, self: { id: string; orgId: string }, bills: Bill[]): Promise<SameBill[]> {
  if (bills.length === 0) return [];
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`same-bill:${kind}:${self.orgId}`}, 0))`;
  const live = kind === 'filing' ? await liveIsfs(tx, self) : await liveEntries(tx, self);
  return live.flatMap(({ bills: theirs, ...other }) => {
    const hit = theirs.find((t) => bills.some((b) => isSameBill(b, t)));
    return hit ? [{ ...other, bill: full(hit) }] : [];
  });
}

const LIVE_ISF = ['submitted', 'pending_cbp', 'accepted', 'on_hold', 'amended'];
const isLive = (f: Pick<Filing, 'status' | 'cbpState' | 'pendingAction'>) => f.status !== 'cancelled' && (!!f.pendingAction || f.cbpState === 'ON_FILE' || LIVE_ISF.includes(f.status));
/** A CustomsCity send without a certain answer: it may have arrived. */
const BROKE_OFF = { method: 'POST', url: { in: ['/api/documents', '/api/documents (amendment)', '/api/send', '/api/send (amendment)'] }, OR: [{ errorMessage: { not: null } }, { responseStatus: null }] } satisfies Prisma.SubmissionLogWhereInput;
/** The bills it went out with; the record can have been changed since (customsCityClaim.ts, onItsWay). */
const sentBills = (requestPayload: unknown) => (requestPayload as { bills?: Bill[] } | null)?.bills;

const CANCELLATION_TAKEN = { url: '/api/send (cancellation)', responseStatus: { lt: 400 } } satisfies Prisma.SubmissionLogWhereInput;

/** A cancellation that CustomsCity took clears the bill it was for, the one the cancelled ISF has. An earlier one stays. */
function mayHaveArrived(r: Parameters<typeof isfBills>[0] & { status: string; submissionLogs: Array<{ url: string; requestPayload: unknown }> }): Bill[] {
  const cancelled = r.status === 'cancelled' && r.submissionLogs.some((l) => l.url === CANCELLATION_TAKEN.url) ? isfBills(r) : [];
  return r.submissionLogs.filter((l) => l.url !== CANCELLATION_TAKEN.url).flatMap((l) => sentBills(l.requestPayload) ?? isfBills(r))
    .filter((b) => !cancelled.some((c) => c.number === b.number && c.issuer === b.issuer));
}

async function liveIsfs(tx: Prisma.TransactionClient, self: { id: string; orgId: string }) {
  const rows = await tx.filing.findMany({
    where: {
      orgId: self.orgId, id: { not: self.id }, cbpState: { not: 'DELETED' },
      OR: [
        { status: { not: 'cancelled' }, OR: [{ pendingAction: { not: null } }, { cbpState: 'ON_FILE' }, { status: { in: LIVE_ISF } }] },
        // Whatever became of the ISF here.
        { submissionLogs: { some: BROKE_OFF } },
      ],
    },
    orderBy: { createdAt: 'desc' },
    select: { id: true, status: true, createdAt: true, masterBol: true, houseBol: true, scacCode: true, houseBillScac: true, estimatedDeparture: true, estimatedLading: true, pendingChanges: true, cbpState: true, pendingAction: true,
      submissionLogs: { where: { OR: [BROKE_OFF, CANCELLATION_TAKEN] }, select: { url: true, requestPayload: true } } },
  });
  return rows.map((r) => ({
    id: r.id, status: r.status, createdAt: r.createdAt,
    // A change that is on its way may move it to another bill.
    bills: [...(isLive(r) ? isfBills(r) : []), ...mayHaveArrived(r), ...(r.pendingChanges ? isfBills({ ...r, ...isfEditsToRow(r.pendingChanges as never, r as never) } as never) : [])],
  }));
}

async function liveEntries(tx: Prisma.TransactionClient, self: { id: string; orgId: string }) {
  // Only what names a bill leaves the database: an entry can have hundreds of lines.
  const slim = (column: string) => `jsonb_build_object('modeOfTransport', ${column}->'modeOfTransport', 'manifest', (
    SELECT jsonb_agg(jsonb_build_object('bill', m->'bill', 'carrier', m->'carrier')) FROM jsonb_path_query(${column}, '$.manifest[*]') AS m))`;
  const rows = await tx.$queryRawUnsafe<Array<{ id: string; status: string; createdAt: Date; entryNumber: string | null; live: boolean; now: unknown; accepted: unknown; released: unknown; sent: Bill[][] | null }>>(`
    WITH broke_off AS (
      SELECT correlation_id AS id, jsonb_agg(request_payload->'bills') AS bills FROM submission_logs
      WHERE org_id = $1::uuid AND method = 'POST' AND url IN ('/api/abi/documents', '/api/abi/send') AND (error_message IS NOT NULL OR response_status IS NULL)
        AND jsonb_typeof(request_payload->'bills') = 'array'
      GROUP BY correlation_id
    ), entries AS (
      SELECT *, status <> 'CANCELLED' AND (pending_action IS NOT NULL OR cbp_state = 'ON_FILE' OR on_file_uncertain OR status IN ('SENDING', 'SENT', 'ACCEPTED')
        OR (status = 'DRAFT' AND last_transmission_id IS NULL AND (cc_document_id IS NOT NULL OR sent_at IS NOT NULL))) AS live
      FROM abi_documents WHERE org_id = $1::uuid AND id <> $2::uuid
    )
    SELECT e.id, e.status, e.created_at AS "createdAt", e.entry_number AS "entryNumber", live, ${slim('e.payload')} AS now, ${slim(`(e.accepted_version->'payload')`)} AS accepted, b.bills AS sent,
      CASE WHEN r.id IS NOT NULL THEN ${slim("(t.payload_snapshot->'payload')")} END AS released
    FROM entries e LEFT JOIN broke_off b ON b.id = e.id::text
    -- A release sent before the summary, as CBP got it: the entry can have been changed since.
    LEFT JOIN cargo_releases r ON r.abi_document_id = e.id AND e.status <> 'CANCELLED' AND (r.pending_action IS NOT NULL OR r.cbp_state = 'ON_FILE')
    LEFT JOIN cbp_transmissions t ON t.id = r.last_transmission_id
    WHERE live OR b.id IS NOT NULL OR r.id IS NOT NULL
    ORDER BY e.created_at DESC`, self.orgId, self.id);
  // What CBP holds counts as well as what is being changed.
  // What may have arrived counts whatever became of the entry here.
  return rows.map(({ now, accepted, released, sent, live, ...r }) => ({ ...r, bills: [...(live ? [...entryBills(now), ...entryBills(accepted)] : []), ...entryBills(released), ...(sent ?? []).flat()] }));
}

/** Where CustomsCity passes a record on to CBP. It keeps an entry until it is told to send it; an ISF-5 leaves at once. */
const PASSED_ON = { filing: ['/api/documents', '/api/send', '/api/send (amendment)'], abi_document: ['/api/abi/send'] };

/** Whether an earlier CustomsCity send of this same record may have reached CBP, and nothing certain was heard since. */
export async function earlierSendUnknown(tx: Prisma.TransactionClient, kind: Kind, id: string): Promise<boolean> {
  const about = { method: 'POST', ...(kind === 'filing' ? { filingId: id } : { correlationId: id }) };
  const broke = await tx.submissionLog.findFirst({ where: { ...about, url: { in: PASSED_ON[kind] }, OR: BROKE_OFF.OR }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } });
  if (!broke) return false;
  // A later one that went out settles it: that was somebody's decision. A later refusal does not.
  if (await tx.cbpTransmission.count({ where: { entityType: kind, entityId: id, action: 'A', status: 'SENT', createdAt: { gt: broke.createdAt } } })) return false;
  const release = kind === 'abi_document' && await tx.cargoRelease.findUnique({ where: { abiDocumentId: id }, select: { id: true } });
  if (release && await tx.cbpTransmission.count({ where: { entityType: 'cargo_release', entityId: release.id, status: { in: ['SENT', 'ACCEPTED'] }, createdAt: { gt: broke.createdAt } } })) return false;
  return !(await tx.submissionLog.findFirst({
    where: { ...about, url: { in: ['/api/send', '/api/send (amendment)', CANCELLATION_TAKEN.url, '/api/abi/send'] }, responseStatus: { lt: 400 }, errorMessage: null, createdAt: { gt: broke.createdAt } }, select: { id: true },
  }));
}

export function earlierSendRefusal(what: 'ISF' | 'entry', others: SameBill[] = []) {
  return {
    httpStatus: 409,
    body: {
      error: `Not sent. We got no clear answer to an earlier send of this ${what}, so CBP may have it already. Find out first. To send it anyway, say what you found.`,
      code: 'EARLIER_SEND_UNKNOWN', matches: others.slice(0, 5), total: others.length,
    },
  };
}

/** A change is asked only about a bill the record was not already on. */
export const newBills = (now: Bill[], before: Bill[]): Bill[] => now.filter((b) => !before.some((old) => isSameBill(b, old)));

/** What a person typed: a few words, not an empty box or a tick. */
export function typedReason(value: unknown): string | undefined {
  const reason = typeof value === 'string' ? value.trim() : '';
  return reason.length >= 5 ? reason.slice(0, 500) : undefined;
}

export function sameBillRefusal(what: 'ISF' | 'entry', others: SameBill[]) {
  const which = others.length === 1 ? `Another ${what} for bill ${others[0].bill} was` : `${others.length} other ${what === 'ISF' ? 'ISFs' : 'entries'} for bill ${others[0].bill} were`;
  return {
    httpStatus: 409,
    body: {
      error: `Not sent. ${which} already sent to CBP. To send this one as well, give a reason.`,
      code: 'SAME_BILL_LIVE', matches: others.slice(0, 5), total: others.length,
    },
  };
}
