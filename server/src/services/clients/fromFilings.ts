/**
 * Clients out of past filings. Only what CBP accepted counts: its importer
 * number is a real one. Filings are joined on that number and never on a name;
 * whatever is not plain is listed for a person to decide. Nothing remembers
 * that it ran: a number that has a client is simply not offered again.
 */
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { canonicalImporterNumber } from '../../abi-engine/records/importerNumber.js';
import { prisma } from '../../config/database.js';
import { clientSchema, insertClient, lockNumbers, maskNumber, PATIENT, type Actor, type Answer } from './clients.js';

type Reason = 'NAMES' | 'NO_NAME' | 'RELATED' | 'UNPROVEN' | 'NO_DASHES' | 'NOT_A_NUMBER';
const REASONS = ['NAMES', 'NO_NAME', 'RELATED', 'UNPROVEN'] as const satisfies readonly Reason[];

/** Filings with the same number and name, as the database groups them. */
interface Row { kind: 'isf' | 'entry'; name: string; number: string; byBroker: boolean; proven: boolean; count: number; last: Date; since: Date; first: string }
interface Found { refs: string[]; since: Date; number: string | null; type: string | null; reason: Reason | null; proven: boolean; names: string[]; isfs: number; entries: number; last: Date; related?: { id?: string; name: string; number: string } }

/** Shown and added in one go; the next ones show after that. */
const AT_ONCE = 500;

export const plain = (name: string) => name.toUpperCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** 12-3456789AB is a part of 12-3456789. */
export const company = (number: string) => (/^\d{2}-/.test(number) ? number.slice(0, 10) : number);

/** Nine digits without dashes are an EIN or a Social Security number. Both ways to read them; none for anything else. */
function readings(raw: string) {
  const d = raw.replace(/\s/g, '');
  return /^\d{9}$/.test(d) ? [`${d.slice(0, 2)}-${d.slice(2)}`, `${d.slice(0, 3)}-${d.slice(3, 5)}-${d.slice(5)}`].map((n) => canonicalImporterNumber(n)!) : [];
}

/** Every filing CBP accepted, with its importer as it was filed and the manufacturers it names. */
export const acceptedFilings = (orgId: string) => Prisma.sql`
  -- Not proven: it may have been changed after CBP accepted it, and CBP's answer to that is not known.
  -- On an ISF-5 the importer is the carrier or forwarder.
  SELECT 'isf' AS kind, id, created_at, btrim(coalesce(importer_name, '')) AS name, upper(btrim(coalesce(importer_number, ''))) AS number, false AS by_broker, cbp_state <> 'NOT_ON_FILE' OR status = 'accepted' AS proven,
    jsonb_path_query_array(manufacturer, 'lax $[*]') AS makers
  FROM filings WHERE org_id = ${orgId}::uuid AND filing_type <> 'ISF-5' AND (cbp_state <> 'NOT_ON_FILE' OR status IN ('accepted', 'amended'))
  UNION ALL
  -- What CBP accepted, not what was changed since.
  SELECT 'entry', id, created_at, btrim(coalesce(body->'ior'->>'name', '')), upper(btrim(coalesce(body->'ior'->>'number', ''))), coalesce(body->'ior'->>'brokerActingAsIor', '') = 'true', cbp_state = 'NOT_ON_FILE' OR accepted_version IS NOT NULL,
    jsonb_path_query_array(body, 'lax $.manifest[*].invoices[*].items[*].parties[*] ? (@.type == "manufacturer")')
  FROM (SELECT *, coalesce(accepted_version->'payload', payload) AS body FROM abi_documents
        WHERE org_id = ${orgId}::uuid AND (cbp_state <> 'NOT_ON_FILE' OR status = 'ACCEPTED')) AS e`;

export async function past(db: Prisma.TransactionClient, orgId: string) {
  const rows = await db.$queryRaw<Row[]>`
    SELECT kind, name, number, by_broker AS "byBroker", proven, count(*)::int AS count, max(created_at) AS last, min(created_at) AS since, (array_agg(id ORDER BY created_at, id))[1]::text AS first
    FROM (${acceptedFilings(orgId)}) AS all_filings
    GROUP BY kind, name, number, by_broker, proven
    ORDER BY last DESC, first`;
  const [org, taken] = [
    await db.organization.findUniqueOrThrow({ where: { id: orgId }, select: { iorNumber: true, einNumber: true } }),
    await db.clientImporterNumber.findMany({ where: { orgId }, select: { number: true, nameOnFile: true, client: { select: { id: true, name: true } } } }),
  ];
  const own = new Set([org.iorNumber, org.einNumber, ...rows.filter((r) => r.byBroker && r.proven).map((r) => r.number)].flatMap((raw) => {
    const known = raw && canonicalImporterNumber(raw);
    return known ? [company(known.number)] : [];
  }));
  return { rows, own, taken };
}

/** Which importer number a filing is under. */
export function reader({ rows, taken }: Pick<Awaited<ReturnType<typeof past>>, 'rows' | 'taken'>) {
  /** The names each number goes by here. */
  const names = new Map<string, Set<string>>();
  const goesBy = (number: string, name: string | null) => { if (name) names.set(number, (names.get(number) ?? new Set()).add(plain(name))); };
  for (const t of taken) { goesBy(t.number, t.client.name); goesBy(t.number, t.nameOnFile); }
  for (const r of rows) if (readings(r.number).length === 0) { const n = canonicalImporterNumber(r.number); if (n) goesBy(n.number, r.name); }
  /** Nine digits alone count for the one number that they fit under the same name. */
  return (r: Pick<Row, 'name' | 'number'>) => {
    const either = readings(r.number);
    if (either.length === 0) return canonicalImporterNumber(r.number);
    const fits = either.filter((n) => names.get(n.number)?.has(plain(r.name)));
    return fits.length === 1 ? fits[0] : null;
  };
}

async function find(db: Prisma.TransactionClient, orgId: string) {
  const { rows, own, taken } = await past(db, orgId);
  const clients = new Map(taken.map((t) => [t.number, t.client]));
  const read = reader({ rows, taken });

  const found = new Map<string, Found>();
  let leftOut = 0;
  for (const r of rows) {
    const number = read(r);
    if (r.byBroker || (number && own.has(company(number.number))) || (!number && readings(r.number).some((n) => own.has(company(n.number))))) { leftOut += r.count; continue; }
    if (number && clients.has(number.number)) continue;
    const key = number?.number ?? `? ${r.number}`;
    const f = found.get(key) ?? { refs: [], since: r.since, number: number?.number ?? null, type: number?.type ?? null, proven: false, reason: number ? null : readings(r.number).length > 0 ? 'NO_DASHES' : 'NOT_A_NUMBER', names: [], isfs: 0, entries: 0, last: r.last };
    // Its oldest filing first: that one names it, however many come after.
    if (r.since < f.since) { f.refs.unshift(r.first); f.since = r.since; } else f.refs.push(r.first);
    // Newest first, each once however it is written.
    if (r.name && !f.names.some((n) => plain(n) === plain(r.name))) f.names.push(r.name.slice(0, 255));
    f.proven ||= r.proven;
    f[r.kind === 'isf' ? 'isfs' : 'entries'] += r.count;
    found.set(key, f);
  }

  const list = [...found.values()];
  // The same company number, or the same name: perhaps one client with two numbers.
  const others = [...taken.map((t) => ({ number: t.number, names: [t.client.name], id: t.client.id as string | undefined, of: null as Found | null })),
    ...list.flatMap((f) => (f.number ? [{ number: f.number, names: f.names, id: undefined, of: f }] : []))];
  const byKey = new Map<string, typeof others>();
  for (const o of others) for (const key of new Set([`# ${company(o.number)}`, ...o.names.map((n) => `n ${plain(n)}`)])) byKey.set(key, [...(byKey.get(key) ?? []), o]);
  for (const f of list) {
    if (!f.number) continue;
    const other = [`# ${company(f.number)}`, ...f.names.map((n) => `n ${plain(n)}`)].flatMap((key) => byKey.get(key) ?? []).find((o) => o.of !== f);
    if (other) f.related = { ...(other.id && { id: other.id }), name: other.names[0] ?? 'the importer', number: maskNumber(other.number) };
    f.reason = f.names.length === 0 ? 'NO_NAME' : f.names.length > 1 ? 'NAMES' : other ? 'RELATED' : f.proven ? null : 'UNPROVEN';
  }
  return { list, leftOut };
}

/** The number as the list shows it. */
const shownNumber = (f: Found) => f.number && (f.type === '34' ? maskNumber(f.number) : f.number);

/** What can be added, and what a person has to look at first. */
export async function pastImporters(actor: Actor): Promise<Answer> {
  const { list, leftOut } = await find(prisma, actor.orgId);
  const shown = (f: Found) => ({
    // Named by a filing: a Social Security number is not shown in full, so it cannot name itself.
    ref: f.refs[0], number: shownNumber(f), names: f.names, isfs: f.isfs, entries: f.entries, lastUsed: f.last,
    ...(f.reason && { reason: f.reason }), ...(f.related && { related: f.related }),
  });
  // The ones that can be added come first: adding them makes room for the next.
  const unclear = [...list.filter((f) => f.reason && f.number), ...list.filter((f) => !f.number)];
  const ready = list.filter((f) => !f.reason);
  return {
    httpStatus: 200,
    body: { ready: ready.slice(0, AT_ONCE).map(shown), unclear: unclear.slice(0, AT_ONCE).map(shown), totals: { ready: ready.length, unclear: unclear.length }, leftOut },
  };
}

export const addSchema = z.object({
  picks: z.array(z.object({ ref: z.string().uuid(), number: z.string().max(20), name: z.string().trim().min(1, 'Enter the client\'s name.').max(255), reason: z.enum(REASONS).optional() })).min(1, 'Choose at least one importer.').max(AT_ONCE),
});

/** Adds the ones a person confirmed, all or none. One that got a client meanwhile, another number, or something to check that was not shown, is skipped. */
export async function addPastImporters(actor: Actor, { picks }: z.output<typeof addSchema>): Promise<Answer> {
  return prisma.$transaction(async (tx) => {
    // What it finds stays so until these are added.
    await lockNumbers(tx, actor.orgId);
    const { list } = await find(tx, actor.orgId);
    const byRef = new Map(list.flatMap((f) => (f.number ? f.refs.map((ref) => [ref, f] as const) : [])));
    let added = 0;
    for (const { ref, number, name, reason } of picks) {
      const f = byRef.get(ref);
      if (!f || shownNumber(f) !== number || f.reason !== (reason ?? null)) continue;
      f.refs.forEach((r) => byRef.delete(r));
      const { httpStatus } = await insertClient(tx, actor, clientSchema.parse({ name, numbers: [{ number: f.number, isMain: true }] }), {}, { from: 'past filings' });
      if (httpStatus === 201) added += 1;
    }
    return { httpStatus: 200, body: { added, skipped: picks.length - added } };
  }, PATIENT);
}
