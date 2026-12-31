/**
 * The audit pack: all we hold about a filing in one file that opens without
 * us (docs/specs/audit-pack.md). It is made while it is downloaded; nothing of
 * it stays on the server.
 */
import type { Writable } from 'node:stream';
import { prisma } from '../../config/database.js';
import { heldFiling, type FilingKind } from '../deleteDraft.js';
import { record, type Person } from '../history/record.js';
import { addFiling, isfOf, KIND_WORDS, safe, type PackedFiling } from './filing.js';
import { html, link, page, problems, table, time } from './pages.js';
import { ZipOut } from './zip.js';

export interface PackPlan { title: string; fileName: string; entityType: string; entityId: string; filings: Array<{ kind: FilingKind; id: string }> }

/** Null when the company has no such filing. */
export async function planFiling(orgId: string, kind: FilingKind, id: string): Promise<PackPlan | null> {
  if (!await heldFiling(prisma, kind, id, orgId, false)) return null;
  const isf = await isfOf(orgId, kind, id);
  return { title: `${KIND_WORDS[kind]}${isf ? ' and its ISF' : ''}`, fileName: `audit-pack-${safe(KIND_WORDS[kind]).toLowerCase()}-${id.slice(0, 8)}.zip`, entityType: kind, entityId: id, filings: [{ kind, id }, ...(isf ? [{ kind: 'filing' as const, id: isf }] : [])] };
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
  const wrong = packed.flatMap((p) => p.problems.map((x) => `${KIND_WORDS[p.kind]} ${p.number}: ${x}`));
  if (packed.length < plan.filings.length) wrong.push(`${plan.filings.length - packed.length} of the filings were deleted while this was made.`);
  await zip.add('index.html', page(`Audit pack: ${org.name}`, html`
<h1>${org.name}</h1>
<p>Audit pack: ${plan.title}. Made ${time(now)} by ${[person.firstName, person.lastName].filter(Boolean).join(' ') || person.email} with MyCargoLens.</p>
<p class="note">Holds importer numbers in full. Keep it as safe as the records themselves. Every file in it is listed in ${link('checksums.txt', 'checksums.txt')} with its SHA-256 checksum.</p>
${wrong.length > 0 && html`<h2>What is missing or not as it should be</h2>`}${problems(wrong)}
<h2>${packed.length} ${packed.length === 1 ? 'filing' : 'filings'}</h2>
${table(['Filing', 'Client', 'Status', 'Messages', 'Documents', 'Keep until at least'], packed.map((p) => [
    link(`${p.folder}/index.html`, `${KIND_WORDS[p.kind]} ${p.number}`), p.client, p.status.toLowerCase().replace(/_/g, ' '), p.messages, p.documents, p.keepUntil,
  ]))}`));
  await zip.add('checksums.txt', `${zip.sums.join('\n')}\n`);
  await zip.end();
}
