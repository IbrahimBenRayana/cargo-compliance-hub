/**
 * The audit pack: all we hold about a filing in one file that opens without
 * us (docs/specs/audit-pack.md). It is made while it is downloaded; nothing of
 * it stays on the server.
 */
import type { Writable } from 'node:stream';
import { Prisma } from '@prisma/client';
import { prisma } from '../../config/database.js';
import { filingsOf, recordsOf } from '../clients/history.js';
import { addClient } from './client.js';
import { formatDay } from '../history/words/parts.js';
import { heldFiling, SUBMISSIONS, type FilingKind } from '../deleteDraft.js';
import { record, type Person } from '../history/record.js';
import { addFiling, isfOf, KIND_WORDS, safe, type PackedFiling } from './filing.js';
import { clock, html, link, page, problems, table } from './pages.js';
import { ZipOut } from './zip.js';

export interface PackPlan { title: string; fileName: string; entityType: string; entityId: string; filings: Array<{ kind: FilingKind; id: string }>; clientId?: string }

/** Null when the company has no such filing. */
export async function planFiling(orgId: string, kind: FilingKind, id: string): Promise<PackPlan | null> {
  if (!await heldFiling(prisma, kind, id, orgId, false)) return null;
  const isf = await isfOf(orgId, kind, id);
  return { title: `${KIND_WORDS[kind]}${isf ? ' and its ISF' : ''}`, fileName: `audit-pack-${safe(KIND_WORDS[kind]).toLowerCase()}-${id.slice(0, 8)}.zip`, entityType: kind, entityId: id, filings: [{ kind, id }, ...(isf ? [{ kind: 'filing' as const, id: isf }] : [])] };
}

/** Days as they are in Washington, both included. */
export interface Wanted { client?: string; first?: string; last?: string }
export const MOST_FILINGS = 500;
const MOST_BYTES = 1024 ** 3;

/** Of what was sent, or was tried to be: when that was first. */
const firstSent = (orgId: string) => Prisma.sql`
  SELECT kind, id, min(at) AS at FROM (
    SELECT CASE t.entity_type WHEN 'cargo_release' THEN 'abi_document' WHEN 'dis_submission' THEN 'abi_document' WHEN 'inbond_event' THEN 'inbond_filing' ELSE t.entity_type END AS kind, coalesce(r.abi_document_id, d.abi_document_id, e.filing_id, t.entity_id) AS id, coalesce(t.send_started_at, t.sent_at, t.created_at) AS at
    FROM cbp_transmissions AS t LEFT JOIN cargo_releases AS r ON t.entity_type = 'cargo_release' AND r.id = t.entity_id LEFT JOIN inbond_events AS e ON t.entity_type = 'inbond_event' AND e.id = t.entity_id LEFT JOIN dis_submissions AS d ON t.entity_type = 'dis_submission' AND d.id = t.entity_id
    WHERE t.org_id = ${orgId}::uuid
    UNION ALL SELECT 'filing', id, submitted_at FROM filings WHERE org_id = ${orgId}::uuid AND submitted_at IS NOT NULL
    UNION ALL SELECT 'abi_document', id, sent_at FROM abi_documents WHERE org_id = ${orgId}::uuid AND sent_at IS NOT NULL
    UNION ALL SELECT 'inbond_filing', id, submitted_at FROM inbond_filings WHERE org_id = ${orgId}::uuid AND submitted_at IS NOT NULL
    UNION ALL SELECT k.kind, k.id, l.created_at FROM submission_logs AS l
      JOIN (SELECT 'filing' AS kind, id FROM filings WHERE org_id = ${orgId}::uuid UNION ALL SELECT 'abi_document', id FROM abi_documents WHERE org_id = ${orgId}::uuid) AS k ON k.id::text IN (l.filing_id::text, l.correlation_id)
      WHERE l.org_id = ${orgId}::uuid AND l.method = 'POST' AND l.url LIKE ANY(${SUBMISSIONS.map((url) => `${url}%`)})
    UNION ALL SELECT 'air_house_waybill', id, sent_at FROM air_house_waybills WHERE org_id = ${orgId}::uuid AND sent_at IS NOT NULL
  ) AS s GROUP BY kind, id`;
/** What is there: a message can be about something that is no filing, or is gone. */
const there = (orgId: string) => Prisma.sql`
  SELECT 'filing' AS kind, id FROM filings WHERE org_id = ${orgId}::uuid UNION ALL SELECT 'abi_document', id FROM abi_documents WHERE org_id = ${orgId}::uuid
  UNION ALL SELECT 'inbond_filing', id FROM inbond_filings WHERE org_id = ${orgId}::uuid UNION ALL SELECT 'air_house_waybill', id FROM air_house_waybills WHERE org_id = ${orgId}::uuid`;

/** What was sent for a client, or in a period, or both. Null when there is no such client. */
export async function planMany(orgId: string, { client: clientId, first, last }: Wanted): Promise<PackPlan | null> {
  const client = clientId ? await prisma.client.findFirst({ where: { id: clientId, orgId }, select: { name: true } }) : null;
  const theirs = clientId ? await filingsOf(orgId, clientId) : null;
  if (clientId && (!client || !theirs)) return null;
  const day = Prisma.sql`(s.at AT TIME ZONE 'America/New_York')::date`;
  const found = await prisma.$queryRaw<Array<{ kind: FilingKind; id: string }>>`
    SELECT s.kind, s.id::text FROM (${firstSent(orgId)}) AS s JOIN (${there(orgId)}) AS t ON t.kind = s.kind AND t.id = s.id
    WHERE true ${theirs ? Prisma.sql`AND s.id IN (SELECT id FROM ${theirs} AS c)` : Prisma.empty}
      ${first ? Prisma.sql`AND ${day} >= ${first}::date` : Prisma.empty} ${last ? Prisma.sql`AND ${day} <= ${last}::date` : Prisma.empty}
    ORDER BY s.at, s.id`;
  // An entry's ISF holds papers of the entry, so it comes along, sent then or not.
  const has = new Set(found.map((f) => f.id));
  const isfs = await prisma.abiDocument.findMany({ where: { orgId, id: { in: found.flatMap((f) => (f.kind === 'abi_document' ? [f.id] : [])) }, filingId: { not: null } }, select: { filingId: true } });
  const more = [...new Set(isfs.map((e) => e.filingId!))].filter((id) => !has.has(id));
  const period = first && last ? `sent ${formatDay(first)} to ${formatDay(last)}` : first ? `sent since ${formatDay(first)}` : last ? `sent until ${formatDay(last)}` : '';
  return {
    title: [client ? client.name : 'All filings', period].filter(Boolean).join(', '),
    fileName: ['audit-pack', client && safe(client.name).toLowerCase(), first && `from-${first}`, last && `to-${last}`].filter(Boolean).join('-') + '.zip',
    entityType: clientId ? 'client' : 'organization', entityId: clientId ?? orgId, clientId,
    filings: [...found, ...more.map((id) => ({ kind: 'filing' as const, id }))],
  };
}

export interface PackSize { filings: number; documents: number; bytes: number; problem: string | null }
export async function sizeOf(orgId: string, plan: PackPlan): Promise<PackSize> {
  const ids = plan.filings.map((f) => f.id);
  const [{ documents, bytes }] = await prisma.$queryRaw<[{ documents: number; bytes: number }]>`
    SELECT count(*)::int AS documents, coalesce(sum(d.file_size_bytes), 0)::float8 AS bytes FROM documents AS d JOIN document_links AS l ON l.document_id = d.id
    WHERE d.org_id = ${orgId}::uuid AND d.deleted_at IS NULL AND (l.entity_id = ANY(${ids}::uuid[])
      ${plan.clientId ? Prisma.sql`OR (l.entity_type, l.entity_id) IN (SELECT entity, id FROM (${recordsOf(orgId, plan.clientId)}) AS r)` : Prisma.empty})`;
  const problem = plan.filings.length === 0 && !plan.clientId ? 'Nothing was sent in this period.'
    : plan.filings.length > MOST_FILINGS ? `These are ${plan.filings.length.toLocaleString('en-US')} filings, and one pack holds up to ${MOST_FILINGS}. Choose a shorter period.`
      : bytes > MOST_BYTES ? 'The documents are more than 1 GB. Choose a shorter period.' : null;
  return { filings: plan.filings.length, documents, bytes, problem };
}

/** In the history before anything leaves. */
export const recordPack = (by: Person, plan: PackPlan) =>
  record(prisma, by, { action: 'audit_pack.downloaded', entityType: plan.entityType, entityId: plan.entityId, details: { note: plan.title, filings: plan.filings.length } });

export async function writePack(by: Person, plan: PackPlan, out: Writable, now = new Date()): Promise<void> {
  const zip = new ZipOut(out);
  const [org, person] = await Promise.all([
    prisma.organization.findUniqueOrThrow({ where: { id: by.orgId }, select: { name: true } }),
    prisma.user.findUniqueOrThrow({ where: { id: by.userId }, select: { firstName: true, lastName: true, email: true } }),
  ]);
  const taken = new Set<string>();
  const packed: PackedFiling[] = [];
  for (const f of plan.filings) {
    const one = await addFiling(zip, by.orgId, f.kind, f.id, taken);
    if (one) packed.push(one);
  }
  const client = plan.clientId ? await addClient(zip, by.orgId, plan.clientId) : null;
  const wrong = packed.flatMap((p) => p.problems.map((x) => `${KIND_WORDS[p.kind]} ${p.number}: ${x}`));
  if (client) wrong.unshift(...client.problems.map((x) => `Client file: ${x}`));
  if (plan.clientId && !client) wrong.push('The client was deleted while this was made.');
  if (packed.length < plan.filings.length) wrong.push(`${plan.filings.length - packed.length} of the filings were deleted while this was made.`);
  await zip.add('index.html', page(`Audit pack: ${org.name}`, html`
<h1>${org.name}</h1>
<p>Audit pack: ${plan.title}. Made ${clock(now)} by ${[person.firstName, person.lastName].filter(Boolean).join(' ') || person.email} with MyCargoLens.</p>
<p class="note">Holds importer numbers in full. Keep it as safe as the records themselves. Every file in it is listed in ${link('checksums.txt', 'checksums.txt')} with its SHA-256 checksum.</p>
${wrong.length > 0 && html`<h2>What is missing or not as it should be</h2>`}${problems(wrong)}
${client && html`<p>${link('client/index.html', 'The file of the client')}: details, powers of attorney, bonds, suppliers and importer checks.</p>`}
<h2>${packed.length} ${packed.length === 1 ? 'filing' : 'filings'}</h2>
${['client', 'organization'].includes(plan.entityType) && html`<p class="note">What was sent to CBP, by the day it was first sent. Filings that were never sent are not in it.</p>`}
${table(['Filing', 'Client', 'Status', 'Messages', 'Documents', 'Keep until at least'], packed.map((p) => [
    link(`${p.folder}/index.html`, `${KIND_WORDS[p.kind]} ${p.number}`), p.client, `${p.status.toLowerCase().replace(/_/g, ' ')}${p.test ? ' (CBP test system)' : ''}`, p.messages, p.documents, p.keepUntil,
  ]))}`));
  await zip.add('checksums.txt', `${zip.sums.join('\n')}\n`);
  await zip.end();
}
