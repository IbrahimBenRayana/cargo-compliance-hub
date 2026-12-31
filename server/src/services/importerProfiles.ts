/**
 * Saved importers (CBP foreign IOR rule, docs/specs/foreign-ior-rule.md §3).
 * When an entry's declaration is complete, the org's answer for that
 * importer of record is remembered, so the next entry for the same IOR
 * suggests it. A U.S. answer still needs a person's confirmation on each
 * entry, and the entry payload stays the legal declaration.
 */
import { prisma } from '../config/database.js';
import { maskNumber } from './clients/clients.js';
import { changesBetween } from './history/changes.js';
import { record, type Person } from './history/record.js';
import { canonicalImporterNumber } from '../abi-engine/records/importerNumber.js';

type IorSlice = {
  number?: unknown;
  name?: unknown;
  usImporterOfRecord?: unknown;
  ctpatStatus?: unknown;
  brokerActingAsIor?: unknown;
  usIorAttestedById?: unknown;
  usIorAttestedByEmail?: unknown;
  usIorAttestedAt?: unknown;
};

export interface ProfileUpsert {
  iorNumber: string;
  iorNumberType: string;
  name: string | null;
  usIorStatus: 'US' | 'FOREIGN';
  ctpatStatus: string | undefined;
  declaredById: string;
  declaredByEmail: string;
  declaredAt: Date;
}

/**
 * The profile an entry's `ior` slice declares, or null when it declares
 * nothing worth remembering: no valid number, no answer, a U.S. answer
 * nobody has attested yet, or a broker acting as IOR. In that last case the
 * answer describes the client, while the IOR number is the broker's own:
 * saved under it, one client's answer would be offered for the next.
 */
export function profileFromIor(
  ior: IorSlice | undefined,
  user: { id: string; email: string },
  now: Date = new Date()
): ProfileUpsert | null {
  if (!ior || typeof ior.number !== 'string' || typeof ior.usImporterOfRecord !== 'boolean') return null;
  if (ior.brokerActingAsIor === true) return null;
  const number = canonicalImporterNumber(ior.number);
  if (!number) return null;
  const ctpatStatus = typeof ior.ctpatStatus === 'string' ? ior.ctpatStatus : undefined;
  const name = typeof ior.name === 'string' && ior.name ? ior.name : null;
  if (ior.usImporterOfRecord) {
    if (typeof ior.usIorAttestedAt !== 'string' || typeof ior.usIorAttestedById !== 'string') return null;
    return {
      iorNumber: number.number,
      iorNumberType: number.type,
      name,
      usIorStatus: 'US',
      ctpatStatus,
      declaredById: ior.usIorAttestedById,
      declaredByEmail: String(ior.usIorAttestedByEmail ?? ''),
      declaredAt: new Date(ior.usIorAttestedAt),
    };
  }
  return {
    iorNumber: number.number,
    iorNumberType: number.type,
    name,
    usIorStatus: 'FOREIGN',
    ctpatStatus,
    declaredById: user.id,
    declaredByEmail: user.email,
    declaredAt: now,
  };
}

/** Remember the entry's declaration; writes only when the answer changed. */
export async function rememberImporter(by: Person, ior: IorSlice | undefined, email: string): Promise<void> {
  const { orgId } = by;
  const next = profileFromIor(ior, { id: by.userId, email });
  if (!next) return;
  const existing = await prisma.importerProfile.findUnique({
    where: { orgId_iorNumber: { orgId, iorNumber: next.iorNumber } },
  });
  // The declarer only changes with the answer (or a fresh U.S. attestation).
  const sameDeclaration =
    existing?.usIorStatus === next.usIorStatus &&
    (next.usIorStatus === 'FOREIGN' || existing.declaredAt?.getTime() === next.declaredAt.getTime());
  const ctpatStatus = next.ctpatStatus ?? existing?.ctpatStatus ?? 'UNKNOWN';
  const name = next.name ?? existing?.name ?? null;
  if (existing && sameDeclaration && existing.ctpatStatus === ctpatStatus && existing.name === name) return;

  const declared = sameDeclaration && existing
    ? { declaredById: existing.declaredById, declaredByEmail: existing.declaredByEmail, declaredAt: existing.declaredAt }
    : { declaredById: next.declaredById, declaredByEmail: next.declaredByEmail, declaredAt: next.declaredAt };
  const now = { name, usIorStatus: next.usIorStatus, ctpatStatus };
  await prisma.$transaction(async (tx) => {
    const saved = await tx.importerProfile.upsert({
      where: { orgId_iorNumber: { orgId, iorNumber: next.iorNumber } },
      create: { orgId, iorNumber: next.iorNumber, iorNumberType: next.iorNumberType, ...now, ...declared },
      update: { ...now, ...declared },
    });
    await record(tx, by, {
      action: 'importer_profile.saved', entityType: 'importer_profile', entityId: saved.id,
      // A fresh confirmation of the same answer has no changes, and still is one.
      details: { importerNumber: maskNumber(next.iorNumber), declaredByEmail: declared.declaredByEmail },
      changes: changesBetween(existing ? { name: existing.name, usIorStatus: existing.usIorStatus, ctpatStatus: existing.ctpatStatus } : {}, now),
    });
  });
}

/** The saved importer for a typed IOR number, if any. */
export async function findImporterProfile(orgId: string, rawNumber: string) {
  const number = canonicalImporterNumber(rawNumber);
  if (!number) return null;
  return prisma.importerProfile.findUnique({ where: { orgId_iorNumber: { orgId, iorNumber: number.number } } });
}
