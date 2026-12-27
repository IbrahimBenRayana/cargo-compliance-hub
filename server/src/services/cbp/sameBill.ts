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

export interface Bill { issuer?: string; number: string }
export interface SameBill { id: string; status: string; createdAt: Date; entryNumber?: string | null; bill: string }

const flat = (v: unknown) => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/** A house bill counts under its own number; a master is shared by many houses. */
export function isfBills(f: Pick<Filing, 'masterBol' | 'houseBol' | 'scacCode' | 'houseBillScac'>): Bill[] {
  const [master, house] = [flat(f.masterBol), flat(f.houseBol)];
  const number = house || master;
  if (!number) return [];
  // Whose bill it is, as the message to CBP says it (abi-engine/isf/fromFiling.ts).
  const prefix = number.length > 4 ? /^[A-Z]{4}/.exec(number)?.[0] : undefined;
  const issuer = (house && (flat(f.houseBillScac) || prefix)) || flat(f.scacCode);
  return [{ number, ...(issuer && { issuer }) }];
}

export function entryBills(payload: unknown): Bill[] {
  const body = payload as { manifest?: AbiManifest[]; modeOfTransport?: string } | null;
  return (Array.isArray(body?.manifest) ? body.manifest : []).flatMap((m) => {
    if (!m?.bill?.mBOL && !m?.bill?.hBOL) return [];
    const last = wireBills(m, body!.modeOfTransport).bills.at(-1)!;
    const number = flat(last.identifier);
    return number ? [{ number, ...(last.issuerCode && { issuer: flat(last.issuerCode) }) }] : [];
  });
}

const full = ({ issuer, number }: Bill) => (issuer && !number.startsWith(issuer) ? issuer + number : number);

/** The same bill, however it was typed: with the issuer's code in front, beside it, or left out. In doubt it is the same, and a person decides. */
export function isSameBill(a: Bill, b: Bill): boolean {
  if (full(a) === full(b)) return true;
  if (a.issuer && b.issuer) return false;
  const bare = ({ issuer, number }: Bill) => (issuer && number.startsWith(issuer) && number.length > 4 ? number.slice(4) : number);
  const coded = (long: string, short: string) => /^[A-Z]{4}/.test(long) && long.slice(4) === short;
  return bare(a) === bare(b) || coded(full(a), bare(b)) || coded(full(b), bare(a));
}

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

async function liveIsfs(tx: Prisma.TransactionClient, self: { id: string; orgId: string }) {
  const rows = await tx.filing.findMany({
    where: {
      orgId: self.orgId, id: { not: self.id }, status: { not: 'cancelled' }, cbpState: { not: 'DELETED' },
      OR: [{ pendingAction: { not: null } }, { cbpState: 'ON_FILE' }, { status: { in: ['submitted', 'pending_cbp', 'accepted', 'on_hold', 'amended'] } }],
    },
    orderBy: { createdAt: 'desc' },
    select: { id: true, status: true, createdAt: true, masterBol: true, houseBol: true, scacCode: true, houseBillScac: true, estimatedDeparture: true, estimatedLading: true, pendingChanges: true },
  });
  return rows.map((r) => ({
    id: r.id, status: r.status, createdAt: r.createdAt,
    // A change that is on its way may move it to another bill.
    bills: [...isfBills(r), ...(r.pendingChanges ? isfBills({ ...r, ...isfEditsToRow(r.pendingChanges as never, r as never) } as never) : [])],
  }));
}

async function liveEntries(tx: Prisma.TransactionClient, self: { id: string; orgId: string }) {
  // Only what names a bill leaves the database: an entry can have hundreds of lines.
  const slim = (column: string) => `jsonb_build_object('modeOfTransport', ${column}->'modeOfTransport', 'manifest', (
    SELECT jsonb_agg(jsonb_build_object('bill', m->'bill', 'carrier', m->'carrier')) FROM jsonb_path_query(${column}, '$.manifest[*]') AS m))`;
  const rows = await tx.$queryRawUnsafe<Array<{ id: string; status: string; createdAt: Date; entryNumber: string | null; now: unknown; accepted: unknown }>>(`
    SELECT id, status, created_at AS "createdAt", entry_number AS "entryNumber", ${slim('payload')} AS now, ${slim(`(accepted_version->'payload')`)} AS accepted
    FROM abi_documents
    WHERE org_id = $1::uuid AND id <> $2::uuid AND status <> 'CANCELLED'
      AND (pending_action IS NOT NULL OR cbp_state = 'ON_FILE' OR on_file_uncertain OR status IN ('SENDING', 'SENT', 'ACCEPTED'))
    ORDER BY created_at DESC`, self.orgId, self.id);
  // What CBP holds counts as well as what is being changed.
  return rows.map(({ now, accepted, ...r }) => ({ ...r, bills: [...entryBills(now), ...entryBills(accepted)] }));
}

/** A change is asked only about a bill the record was not already on. */
export const newBills = (now: Bill[], before: Bill[]): Bill[] => now.filter((b) => !before.some((old) => isSameBill(b, old)));

/** What a person typed: a few words, not an empty box or a tick. */
export function typedReason(value: unknown): string | undefined {
  const reason = typeof value === 'string' ? value.trim() : '';
  return reason.length >= 5 ? reason.slice(0, 500) : undefined;
}

export function sameBillRefusal(what: 'ISF' | 'entry', others: SameBill[]) {
  const which = others.length === 1 ? `Another ${what} for bill ${others[0].bill} is` : `${others.length} other ${what === 'ISF' ? 'ISFs' : 'entries'} for bill ${others[0].bill} are`;
  return {
    httpStatus: 409,
    body: {
      error: `Not sent. ${which} already with CBP. To send this one as well, give a reason.`,
      code: 'SAME_BILL_LIVE', matches: others.slice(0, 5), total: others.length,
    },
  };
}
