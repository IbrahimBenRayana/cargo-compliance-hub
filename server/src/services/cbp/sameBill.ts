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
const BROKE_OFF = { method: 'POST', url: { startsWith: '/api/documents' }, OR: [{ errorMessage: { not: null } }, { responseStatus: null }] } satisfies Prisma.SubmissionLogWhereInput;
/** The bills it went out with; the record can have been changed since (customsCityClaim.ts, onItsWay). */
const sentBills = (requestPayload: unknown) => (requestPayload as { bills?: Bill[] } | null)?.bills;

async function liveIsfs(tx: Prisma.TransactionClient, self: { id: string; orgId: string }) {
  const rows = await tx.filing.findMany({
    where: {
      orgId: self.orgId, id: { not: self.id }, cbpState: { not: 'DELETED' },
      OR: [
        { status: { not: 'cancelled' }, OR: [{ pendingAction: { not: null } }, { cbpState: 'ON_FILE' }, { status: { in: LIVE_ISF } }] },
        // Whatever became of the ISF here, unless CustomsCity took its cancellation.
        { submissionLogs: { some: BROKE_OFF }, NOT: { status: 'cancelled', submissionLogs: { some: { url: '/api/send (cancellation)', responseStatus: { lt: 400 } } } } },
      ],
    },
    orderBy: { createdAt: 'desc' },
    select: { id: true, status: true, createdAt: true, masterBol: true, houseBol: true, scacCode: true, houseBillScac: true, estimatedDeparture: true, estimatedLading: true, pendingChanges: true, cbpState: true, pendingAction: true,
      submissionLogs: { where: BROKE_OFF, select: { requestPayload: true } } },
  });
  return rows.map((r) => ({
    id: r.id, status: r.status, createdAt: r.createdAt,
    // A change that is on its way may move it to another bill.
    bills: [...(isLive(r) ? isfBills(r) : []), ...r.submissionLogs.flatMap((l) => sentBills(l.requestPayload) ?? isfBills(r)), ...(r.pendingChanges ? isfBills({ ...r, ...isfEditsToRow(r.pendingChanges as never, r as never) } as never) : [])],
  }));
}

async function liveEntries(tx: Prisma.TransactionClient, self: { id: string; orgId: string }) {
  // Only what names a bill leaves the database: an entry can have hundreds of lines.
  const slim = (column: string) => `jsonb_build_object('modeOfTransport', ${column}->'modeOfTransport', 'manifest', (
    SELECT jsonb_agg(jsonb_build_object('bill', m->'bill', 'carrier', m->'carrier')) FROM jsonb_path_query(${column}, '$.manifest[*]') AS m))`;
  const rows = await tx.$queryRawUnsafe<Array<{ id: string; status: string; createdAt: Date; entryNumber: string | null; now: unknown; accepted: unknown; sent: Array<Bill[] | null> | null }>>(`
    SELECT id, status, created_at AS "createdAt", entry_number AS "entryNumber", ${slim('payload')} AS now, ${slim(`(accepted_version->'payload')`)} AS accepted,
      CASE WHEN status = 'DRAFT' AND last_transmission_id IS NULL AND sent_at IS NOT NULL THEN (
        SELECT jsonb_agg(l.request_payload->'bills') FROM submission_logs l
        WHERE l.org_id = abi_documents.org_id AND l.correlation_id = abi_documents.id::text AND (l.error_message IS NOT NULL OR l.response_status IS NULL)) END AS sent
    FROM abi_documents
    WHERE org_id = $1::uuid AND id <> $2::uuid AND status <> 'CANCELLED'
      AND (pending_action IS NOT NULL OR cbp_state = 'ON_FILE' OR on_file_uncertain OR status IN ('SENDING', 'SENT', 'ACCEPTED')
        OR (status = 'DRAFT' AND last_transmission_id IS NULL AND (cc_document_id IS NOT NULL OR sent_at IS NOT NULL)))
    ORDER BY created_at DESC`, self.orgId, self.id);
  // What CBP holds counts as well as what is being changed.
  return rows.map(({ now, accepted, sent, ...r }) => ({ ...r, bills: [...entryBills(now), ...entryBills(accepted), ...(sent ?? []).flatMap((bills) => bills ?? [])] }));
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
