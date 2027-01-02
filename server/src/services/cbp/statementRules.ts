/**
 * Which statement payment an entry may ask for (docs/specs/cbp-ach.md, "Per
 * entry: the wizard"). Checked at review (preflight) and again at send, in
 * buildNativeEntry. Refuses only on what is known: a client with nothing on
 * file is not refused for it.
 *
 * - Never under our own filer code in production: Sigma would be the
 *   statement filer and the payer (D7). CBP's test system is the exception.
 * - ACH Debit needs the payer unit number.
 * - Types 6-8 need the payer set up for periodic monthly statements.
 * - ACH Credit cannot pay a daily statement that owes money.
 */
import { prisma } from '../../config/database.js';
import { env } from '../../config/env.js';
import { seesRollout } from '../rollout.js';
import { importerNumberOf } from '../clients/clients.js';
import { SIGMA_FILER_CODE } from './filerIdentity.js';
import type { CbpEnvironment } from './environment.js';

const OUR_FILER_CODES = new Set([SIGMA_FILER_CODE]);
const DAILY = new Set([2, 3, 5]);
const MONTHLY = new Set([6, 7, 8]);
/** Types 2 and 6 are by filer: the broker pays them itself. */
const BY_FILER = new Set([2, 6]);

export interface StatementPayer {
  /** Where the details are kept, for the message. */
  kept: 'client' | 'org';
  name: string;
  achMethod: string | null;
  pmsEnrolled: boolean | null;
  hasPun: boolean;
}

export interface StatementIssue { field: 'payment.typeCode'; message: string }

const where = (p: StatementPayer) => (p.kept === 'client' ? "the client's file" : 'Settings, CBP identity');

export function statementRefusals(a: { typeCode: number | undefined; filerCode: string; environment: CbpEnvironment; payer: StatementPayer | null; dueCents: number }): StatementIssue[] {
  const type = a.typeCode ?? 1;
  if (type === 1) return [];
  const issue = (message: string): StatementIssue => ({ field: 'payment.typeCode', message });
  if (OUR_FILER_CODES.has(a.filerCode) && a.environment === 'PROD') {
    return [issue(`An entry under the MyCargoLens filer code ${a.filerCode} is paid on its own (type 1). Statements need your own filer code.`)];
  }
  const p = a.payer;
  if (!p) return [];
  const found: StatementIssue[] = [];
  if (p.achMethod === 'DEBIT' && !p.hasPun) found.push(issue(`${p.name} pays by ACH Debit and has no payer unit number on file. Add it in ${where(p)}, or pay this entry on its own (type 1).`));
  if (MONTHLY.has(type) && p.pmsEnrolled !== true) found.push(issue(`${p.name} is not marked as set up for periodic monthly statements. Mark it in ${where(p)} once CBP has set it up, or choose a daily statement (2, 3 or 5).`));
  if (p.achMethod === 'CREDIT' && DAILY.has(type) && a.dueCents > 0) found.push(issue(`${p.name} pays by ACH Credit, which cannot pay a daily statement that owes money. Choose a periodic monthly statement (6, 7 or 8) or type 1.`));
  return found;
}

const details = { achMethod: true, pmsEnrolled: true, payerUnitNumberLast2: true } as const;
const payerOf = (kept: StatementPayer['kept'], name: string, d: { achMethod: string | null; pmsEnrolled: boolean | null; payerUnitNumberLast2: string | null } | null): StatementPayer =>
  ({ kept, name, achMethod: d?.achMethod ?? null, pmsEnrolled: d?.pmsEnrolled ?? null, hasPun: !!d?.payerUnitNumberLast2 });

/**
 * Who pays this entry's statement, as the app knows it: the org for types 2
 * and 6, when the broker is the importer, or when it pays for the client;
 * otherwise the client chosen, or the one with the importer number. Null when
 * the switch is off for this user or no client is found.
 */
export async function statementPayer(a: { orgId: string; userId: string; clientId: string | null; typeCode: number | undefined; importerNumber?: string; brokerActingAsIor?: boolean }): Promise<StatementPayer | null> {
  const type = a.typeCode ?? 1;
  if (type === 1) return null;
  const user = await prisma.user.findUnique({ where: { id: a.userId }, select: { isPlatformAdmin: true } });
  if (!seesRollout(env.CBP_STATEMENTS, !!user?.isPlatformAdmin)) return null;
  const org = async () => payerOf('org', 'Your company', await prisma.orgCbpConfig.findUnique({ where: { orgId: a.orgId }, select: details }));
  if (BY_FILER.has(type) || a.brokerActingAsIor) return org();
  const number = a.importerNumber ? importerNumberOf(a.importerNumber)?.number : undefined;
  const select = { name: true, brokerPaysStatements: true, ...details } as const;
  const client = (a.clientId ? await prisma.client.findFirst({ where: { id: a.clientId, orgId: a.orgId }, select }) : null)
    ?? (number ? (await prisma.clientImporterNumber.findUnique({ where: { orgId_number: { orgId: a.orgId, number } }, select: { client: { select } } }))?.client : null);
  if (!client) return null;
  return client.brokerPaysStatements ? org() : payerOf('client', client.name, client);
}
