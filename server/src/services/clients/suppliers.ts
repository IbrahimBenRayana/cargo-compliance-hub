/**
 * Who makes a client's goods. The manufacturer ID (MID) is the one the broker
 * typed; beside it stands the one the name and address give by CBP's rule
 * (abi-engine/payload/mid.ts). CBP's own list decides which is right.
 */
import type { ClientSupplier } from '@prisma/client';
import { z } from 'zod';
import { CANADIAN_PROVINCE_MID_CODES, deriveMid } from '../../abi-engine/payload/mid.js';
import { wireText } from '../../abi-engine/payload/wireText.js';
import { canonicalImporterNumber } from '../../abi-engine/records/importerNumber.js';
import { notEnglish } from '../../abi-engine/records/codec.js';
import { prisma } from '../../config/database.js';
import { ISO_COUNTRY_CODES } from '../docExtraction/isoCountries.js';
import { clientRecords, text, type Owner, type RecordFile } from './clientRecords.js';
import type { Actor, Answer } from './clients.js';
import { plain, readings } from './fromFilings.js';

const PROVINCES = new Set(Object.values(CANADIAN_PROVINCE_MID_CODES));
const NO_COUNTRY = 'Choose the country.';

const midSchema = z.string().regex(/^[A-Z]{2}[A-Z0-9]{1,13}$/, 'A manufacturer ID is up to 15 letters and digits, starting with the country.')
  .refine((v) => !v.startsWith('CA'), "For Canada it starts with the province's code, such as XO for Ontario.")
  .refine((v) => v.startsWith('CA') || PROVINCES.has(v.slice(0, 2)) || ISO_COUNTRY_CODES.includes(v.slice(0, 2)), 'The first two letters are not a country code.');

export const supplierSchema = z.object({
  name: z.string({ required_error: "Enter the supplier's name.", invalid_type_error: "Enter the supplier's name." }).trim().min(1, "Enter the supplier's name.").max(255, 'Use 255 characters or fewer.'),
  address: text(255),
  city: text(100),
  state: text(50),
  postalCode: text(20),
  country: z.string({ required_error: NO_COUNTRY, invalid_type_error: NO_COUNTRY }).trim().toUpperCase().refine((v) => ISO_COUNTRY_CODES.includes(v), NO_COUNTRY),
  mid: z.preprocess((v) => (typeof v === 'string' ? v.replace(/\s/g, '').toUpperCase() || null : v ?? null), midSchema.nullable()),
});
export type SupplierInput = z.output<typeof supplierSchema>;

const some = z.string().max(500).nullish();
export const suggestSchema = z.object({ name: some, address: some, city: some, state: some, country: some });

/** Null until the name, street, city and country are there. `other` is another way CBP may have it: see `byRegulation` in mid.ts. */
export function suggestMid(party: z.output<typeof suggestSchema>): { mid: string; other: string | null } | null {
  const [name, address, city] = [party.name, party.address, party.city].map((v) => wireText(v).trim());
  const countryCode = party.country?.trim().toUpperCase() ?? '';
  if (!name || !address || !city || !ISO_COUNTRY_CODES.includes(countryCode) || [name, address, city].some((v) => notEnglish(v))) return null;
  const from = { name, address, city, countryCode, stateOrProvince: party.state ?? undefined };
  try {
    const [mid, other] = [deriveMid(from, { byRegulation: true }), deriveMid(from)];
    return { mid, other: other === mid ? null : other };
  } catch {
    return null; // A Canadian firm without its province, or a name with no letters.
  }
}

function view(s: ClientSupplier, _client: Owner, files: RecordFile[]) {
  const { id, version, name, address, city, state, postalCode, country, mid } = s;
  return { id, version, name, address, city, state, postalCode, country, mid, suggested: suggestMid(s), files: files.map((f) => ({ id: f.id, fileName: f.fileName, size: f.fileSizeBytes })) };
}

export const suppliers = clientRecords<ClientSupplier, SupplierInput, ReturnType<typeof view>>({
  entity: 'supplier', table: 'client_suppliers', one: 'supplier', many: 'suppliers', what: 'Supplier',
  rows: (db) => db.clientSupplier as never,
  newestFirst: [{ name: 'asc' }, { createdAt: 'asc' }],
  view,
  facts: (s) => ({ name: s.name, country: s.country, mid: s.mid }),
});

type Party = Record<string, unknown> | string | null;
interface Row { kind: 'isf' | 'entry'; number: string; party: Party; ids: string[]; last: Date }

/** What an ISF or an entry says of a manufacturer, whichever way it is written. */
function details(party: Party) {
  const of = (...values: unknown[]) => values.map((v) => (typeof v === 'string' ? v.trim() : '')).find(Boolean) || null;
  if (typeof party === 'string') return { name: of(party), address: null, city: null, state: null, postalCode: null, country: null };
  const p = party && typeof party === 'object' ? party : {};
  const a = (p.address && typeof p.address === 'object' ? p.address : {}) as Record<string, unknown>;
  return {
    name: of(p.name), address: of(p.address1, p.address, a.street, a.address1), city: of(p.city, a.city), state: of(p.state, a.state),
    postalCode: of(p.postalCode, p.zip, a.zip), country: of(p.country, a.country)?.toUpperCase() ?? null,
  };
}

const SHOWN = 200;

/**
 * The manufacturers on this client's filings that CBP has, by name. A filing
 * is the client's when it has one of its importer numbers. Read each time:
 * nothing is kept that could be out of date.
 */
export async function seenOnFilings(actor: Actor, clientId: string): Promise<Answer> {
  const { orgId } = actor;
  const client = await prisma.client.findFirst({ where: { id: clientId, orgId }, select: { numbers: { select: { number: true } }, suppliers: { where: { deletedAt: null }, select: { id: true, name: true } } } });
  if (!client) return { httpStatus: 404, body: { error: 'Client not found' } };
  const own = new Set(client.numbers.map((n) => n.number));
  if (own.size === 0) return { httpStatus: 200, body: { seen: [] } };
  const bare = (n: string) => n.replace(/[^A-Z0-9]/g, '');
  const digits = [...own].map(bare);
  const [rows, others] = await Promise.all([
    prisma.$queryRaw<Row[]>`
      SELECT kind, number, party, array_agg(DISTINCT id::text) AS ids, max(created_at) AS last
      FROM (
        SELECT 'isf' AS kind, id, created_at, upper(btrim(importer_number)) AS number, jsonb_path_query(manufacturer, 'lax $[*]') AS party
        FROM filings WHERE org_id = ${orgId}::uuid AND (cbp_state <> 'NOT_ON_FILE' OR status IN ('accepted', 'amended'))
          AND regexp_replace(upper(importer_number), '[^A-Z0-9]', '', 'g') = ANY(${digits})
        UNION ALL
        -- What CBP accepted, not what was changed since.
        SELECT 'entry', id, created_at, upper(btrim(body->'ior'->>'number')), jsonb_path_query(body, 'lax $.manifest[*].invoices[*].items[*].parties[*] ? (@.type == "manufacturer")')
        FROM (SELECT id, created_at, coalesce(accepted_version->'payload', payload) AS body FROM abi_documents
              WHERE org_id = ${orgId}::uuid AND (cbp_state <> 'NOT_ON_FILE' OR status = 'ACCEPTED')) AS e
        WHERE regexp_replace(upper(body->'ior'->>'number'), '[^A-Z0-9]', '', 'g') = ANY(${digits})
      ) AS parties
      GROUP BY kind, number, party
      ORDER BY last DESC`,
    prisma.clientImporterNumber.findMany({ where: { orgId, clientId: { not: clientId } }, select: { number: true } }),
  ]);
  const elsewhere = new Set(others.map((n) => n.number));
  /** Nine digits without dashes can be two numbers: they count when only this client has either. */
  const ours = (raw: string) => {
    const either = readings(raw).map((n) => n.number);
    if (either.length > 0) return either.some((n) => own.has(n)) && !either.some((n) => elsewhere.has(n));
    const number = canonicalImporterNumber(raw)?.number;
    return !!number && own.has(number);
  };

  const byName = new Map<string, ReturnType<typeof details> & { last: Date; isf: Set<string>; entry: Set<string> }>();
  for (const { kind, number, party, ids, last } of rows) {
    const d = details(party);
    const key = d.name && plain(d.name);
    if (!key || !ours(number)) continue;
    // Newest first: that one's details are shown.
    const s = byName.get(key) ?? { ...d, last, isf: new Set<string>(), entry: new Set<string>() };
    ids.forEach((id) => s[kind].add(id));
    byName.set(key, s);
  }
  const saved = client.suppliers.map((s) => ({ id: s.id, key: plain(s.name) }));
  const seen = [...byName].map(([key, { isf, entry, last, ...d }]) => ({ ...d, supplierIds: saved.filter((s) => s.key === key).map((s) => s.id), isfs: isf.size, entries: entry.size, lastSeen: last }));
  // The saved ones are never cut off.
  const unsaved = seen.filter((s) => s.supplierIds.length === 0);
  return { httpStatus: 200, body: { seen: [...seen.filter((s) => s.supplierIds.length > 0), ...unsaved.slice(0, SHOWN)] } };
}
