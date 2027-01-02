/** The client's own file in its pack: what is recorded about it, with the papers and who changed what. */
import { Prisma } from '@prisma/client';
import { prisma } from '../../config/database.js';
import { maskedPun } from '../cbp/payer.js';
import { withoutSsn } from '../clients/clientRecords.js';
import { recordsOf } from '../clients/history.js';
import { readLines, STAFF } from '../history/read.js';
import { fieldWords } from '../history/words/historyWords.js';
import { addDocumentsOf, documentTable, filledIn, historyTable } from './filing.js';
import { clock, html, link, page, problems, table, type Piece } from './pages.js';
import type { ZipOut } from './zip.js';

/** What the app keeps for itself. */
const OWN = new Set(['id', 'orgId', 'clientId', 'numberId', 'version', 'lastEditor', 'createdById', 'updatedAt', 'remindedFor', 'remindedDays', 'position']);
const shown = (row: object) => Object.fromEntries(Object.entries(row).filter(([k]) => !OWN.has(k)).map(([k, v]) => [k === 'deletedAt' ? 'removed' : k === 'createdAt' ? 'added' : k, v]));
/** One line for each, with a column for whatever any of them has. */
function records(rows: object[]): Piece {
  if (rows.length === 0) return html`<p>None.</p>`;
  const cells = rows.map((r) => Object.fromEntries(Object.entries(shown(r)).map(([k, v]) => [k, Array.isArray(v) ? v.join(', ') : [...filledIn(v, k)].map(([, x]) => x).join(', ')])));
  const columns = [...new Set(cells.flatMap((c) => Object.keys(c).filter((k) => c[k])))];
  return table(columns.map(fieldWords), cells.map((c) => columns.map((k) => c[k])));
}

export async function addClient(zip: ZipOut, orgId: string, id: string): Promise<{ problems: string[] } | null> {
  const oldest = { orderBy: { createdAt: 'asc' } } as const;
  const client = await prisma.client.findFirst({
    where: { id, orgId },
    include: { numbers: oldest, contacts: { orderBy: { position: 'asc' } }, powers: oldest, bonds: { ...oldest, include: { number: { select: { number: true } } } }, suppliers: oldest, checks: oldest },
  });
  if (!client) return null;
  // The payer unit number as everyone sees it: ••••12 (services/cbp/payer.ts).
  const { numbers, contacts, powers, bonds, suppliers, checks, legacyPayerUnitNumber: _clear, payerUnitNumberEnc: _sealed, payerUnitNumberLast2, ...rest } = client;
  const details = { ...rest, payerUnitNumber: maskedPun(payerUnitNumberLast2) };
  const wrong: string[] = [];
  const papers = async (entity: string, rows: Array<{ id: string }>) => {
    const documents = await addDocumentsOf(zip, orgId, entity, rows.map((r) => r.id), 'client', wrong, entity.replace(/_/g, '-'));
    const removed = await prisma.document.findMany({ where: { orgId, deletedAt: { not: null }, links: { some: { entityType: entity, entityId: { in: rows.map((r) => r.id) } } } }, select: { fileName: true, deletedAt: true }, orderBy: { deletedAt: 'asc' } });
    for (const d of removed) wrong.push(`The file "${withoutSsn(d.fileName)}" was removed on ${clock(d.deletedAt!)}, so it is not here.`);
    return documents.length > 0 && html`<h3>Files</h3>${documentTable(documents)}`;
  };
  const found = await prisma.$queryRaw<Array<{ id: string; staff: boolean }>>`
    SELECT a.id, ${STAFF} AS staff FROM (${recordsOf(orgId, id)} UNION ALL SELECT 'client', ${id}::uuid) AS r
    JOIN audit_logs AS a ON a.entity_type = r.entity AND a.entity_id = r.id AND a.org_id = ${orgId}::uuid ORDER BY a.seq DESC`;
  const sections = html`<h2>Powers of attorney</h2>${records(powers)}${await papers('power_of_attorney', powers)}
<h2>Bonds</h2>${records(bonds.map(({ number, ...b }) => ({ importerNumber: number?.number, ...b })))}${await papers('bond', bonds)}
<h2>Suppliers and manufacturers</h2>${records(suppliers)}${await papers('supplier', suppliers)}
<h2>Importer checks</h2>${records(checks)}${await papers('importer_check', checks)}`;
  await zip.add('client/index.html', page(`Client: ${client.name}`, html`
<p>${link('../index.html', 'All filings')}</p>
<h1>${client.name}</h1>
${problems(wrong)}
<h2>Details</h2>${table(['Field', 'Value'], [...filledIn(shown(details))].map(([f, v]) => [fieldWords(f), v]))}
<h2>Importer numbers</h2>${records(numbers)}
<h2>Contacts</h2>${records(contacts)}
${sections}
<h2>Who did what</h2>${historyTable(await readLines(orgId, found))}`));
  return { problems: wrong };
}
