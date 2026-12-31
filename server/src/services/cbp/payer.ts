/**
 * The payer unit number (PUN): CBP's number for a payer's ACH set-up at
 * Pay.gov (docs/specs/cbp-ach.md). Not a bank account number, but it lets CBP
 * debit one, so it is sealed at rest with AES-256-GCM under a key derived
 * from MFA_ENC_KEY (outside the database), bound to the row it belongs to,
 * and shown as ••••12 everywhere. Only this file opens it, for the
 * authorization record that CBP needs it in (task 6). Never log, export,
 * webhook or hand it to the assistant.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { prisma } from '../../config/database.js';
import { changesBetween } from '../history/changes.js';
import { record, type HistoryActor } from '../history/record.js';
import logger from '../../config/logger.js';
import { getKey } from '../mfaCrypto.js';

const VERSION = 'p1';
let key: Buffer | null = null;
const punKey = () => (key ??= Buffer.from(hkdfSync('sha256', getKey(), Buffer.alloc(0), 'mycargolens:payer-unit-number:v1', 32)));

/** Whose it is: a sealed number moved to another row does not open. */
export const clientOwner = (clientId: string) => `client:${clientId}`;
export const orgOwner = (orgId: string) => `org:${orgId}`;

export const PUN_PATTERN = /^\d{6}$/;

export function sealPun(owner: string, pun: string) {
  if (!PUN_PATTERN.test(pun)) throw new Error('A payer unit number has 6 digits');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', punKey(), iv);
  cipher.setAAD(Buffer.from(owner));
  const sealed = Buffer.concat([cipher.update(pun, 'utf8'), cipher.final()]);
  return {
    payerUnitNumberEnc: [VERSION, iv.toString('base64'), sealed.toString('base64'), cipher.getAuthTag().toString('base64')].join(':'),
    payerUnitNumberLast2: pun.slice(-2),
  };
}

export const NO_PUN = { payerUnitNumberEnc: null, payerUnitNumberLast2: null };

/** Throws when the blob was changed, moved to another row, or sealed under another key. */
export function openPun(owner: string, stored: string): string {
  const [version, iv, sealed, tag] = stored.split(':');
  if (version !== VERSION || !iv || !sealed || !tag) throw new Error('Not a sealed payer unit number');
  const decipher = createDecipheriv('aes-256-gcm', punKey(), Buffer.from(iv, 'base64'));
  decipher.setAAD(Buffer.from(owner));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(sealed, 'base64')), decipher.final()]).toString('utf8');
}

/**
 * The number now on file, to tell whether a save changes it. One that no
 * longer opens (MFA_ENC_KEY was replaced) counts as different, so a new
 * number typed in replaces it instead of failing the save.
 */
export function currentPun(owner: string, stored: string | null | undefined): string | null | typeof UNREADABLE {
  if (!stored) return null;
  try { return openPun(owner, stored); } catch { return UNREADABLE; }
}
const UNREADABLE = Symbol('unreadable');

/** What people see: ••••12, or nothing. */
export const maskedPun = (last2: string | null | undefined) => (last2 ? `••••${last2}` : null);
/** What a screen sends back when it showed the number and nobody changed it. */
export const isMasked = (v: unknown) => typeof v === 'string' && /^•+\d{2}$/.test(v);

export async function clientPayerUnitNumber(orgId: string, clientId: string): Promise<string | null> {
  const row = await prisma.client.findFirst({ where: { id: clientId, orgId }, select: { payerUnitNumberEnc: true } });
  return row?.payerUnitNumberEnc ? openPun(clientOwner(clientId), row.payerUnitNumberEnc) : null;
}

export async function orgPayerUnitNumber(orgId: string): Promise<string | null> {
  const row = await prisma.orgCbpConfig.findUnique({ where: { orgId }, select: { payerUnitNumberEnc: true } });
  return row?.payerUnitNumberEnc ? openPun(orgOwner(orgId), row.payerUnitNumberEnc) : null;
}

/**
 * Numbers saved in the clear before task 5: sealed and emptied, once, on
 * start. Returns how many. A sealed one already there is kept.
 */
export async function sealPayerUnitNumbers(): Promise<number> {
  const rows = await prisma.client.findMany({ where: { legacyPayerUnitNumber: { not: null } }, select: { id: true, legacyPayerUnitNumber: true, payerUnitNumberEnc: true } });
  let sealed = 0;
  for (const r of rows) {
    const pun = r.legacyPayerUnitNumber!.trim();
    const data = !r.payerUnitNumberEnc && PUN_PATTERN.test(pun) ? sealPun(clientOwner(r.id), pun) : {};
    await prisma.client.update({ where: { id: r.id }, data: { ...data, legacyPayerUnitNumber: null } });
    if ('payerUnitNumberEnc' in data) sealed += 1;
  }
  if (rows.length > 0) logger.info({ rows: rows.length, sealed }, '[CBP] Payer unit numbers sealed');
  return rows.length;
}

// ── The org paying its own statements (types 2 and 6): Settings, CBP ──

const DETAILS = { achMethod: true, pmsEnrolled: true, statementBranch: true, achRefundSetUp: true, payerUnitNumberEnc: true, payerUnitNumberLast2: true } as const;

/** As people see them: the PUN as ••••12. */
export async function orgStatementDetails(orgId: string) {
  const row = await prisma.orgCbpConfig.findUnique({ where: { orgId }, select: DETAILS });
  return {
    achMethod: row?.achMethod ?? null,
    pmsEnrolled: row?.pmsEnrolled ?? null,
    statementBranch: row?.statementBranch ?? null,
    achRefundSetUp: row?.achRefundSetUp ?? null,
    payerUnitNumber: maskedPun(row?.payerUnitNumberLast2),
  };
}

/** A field left out stays as it is; empty clears it. Errors name fields, never values. */
export const orgDetailsSchema = z.object({
  achMethod: z.enum(['DEBIT', 'CREDIT', 'NONE']).nullable().optional(),
  pmsEnrolled: z.boolean().nullable().optional(),
  statementBranch: z.string().trim().toUpperCase().regex(/^([A-Z0-9]{2})?$/, 'A statement branch has 2 letters or digits.').nullable().optional()
    .transform((v) => (v === undefined ? undefined : v || null)),
  achRefundSetUp: z.boolean().nullable().optional(),
  payerUnitNumber: z.string().trim().nullable().optional()
    .refine((v) => !v || isMasked(v) || PUN_PATTERN.test(v), 'A payer unit number has 6 digits.')
    .transform((v) => (v === undefined || isMasked(v) ? undefined : v || null)),
}).strict();

/** Owners and admins only (the route says so). The change goes in the history, the PUN as ••••12. */
export async function setOrgStatementDetails(by: HistoryActor, orgId: string, userId: string, input: z.output<typeof orgDetailsSchema>) {
  const { payerUnitNumber, ...fields } = input;
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM organizations WHERE id = ${orgId}::uuid FOR UPDATE`;
    const before = await tx.orgCbpConfig.findUnique({ where: { orgId }, select: DETAILS });
    const current = currentPun(orgOwner(orgId), before?.payerUnitNumberEnc);
    const punChanged = payerUnitNumber !== undefined && payerUnitNumber !== current;
    const pun = punChanged ? (payerUnitNumber ? sealPun(orgOwner(orgId), payerUnitNumber) : NO_PUN) : {};
    const data = { ...fields, ...pun, updatedById: userId };
    await tx.orgCbpConfig.upsert({ where: { orgId }, create: { orgId, ...data }, update: data });
    const was = { achMethod: before?.achMethod ?? null, pmsEnrolled: before?.pmsEnrolled ?? null, statementBranch: before?.statementBranch ?? null, achRefundSetUp: before?.achRefundSetUp ?? null };
    const changes = changesBetween(was, { ...was, ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) });
    // Listed by hand: two numbers that end alike would read as no change.
    if (punChanged) changes.list.push({ field: 'payerUnitNumber', ...(before?.payerUnitNumberLast2 && { from: maskedPun(before.payerUnitNumberLast2) }), ...(payerUnitNumber && { to: maskedPun(payerUnitNumber.slice(-2)) }) });
    if (changes.list.length > 0) await record(tx, by, { action: 'org.statement_payer_set', entityType: 'organization', entityId: orgId, changes });
  });
  return orgStatementDetails(orgId);
}
