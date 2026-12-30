/** What our stored sends and CBP's messages say about each entry number a record went out under. */
import type { Prisma } from '@prisma/client';

type Db = Prisma.TransactionClient;
type Of = { entityType: 'cargo_release' | 'abi_document'; entityId: string };

/** The numbers CBP cancelled (SO 23). It names a number, not a send: every send under it is over. */
export async function endedNumbers(db: Db, of: Of): Promise<Set<string>> {
  const rows = await db.cbpTransmission.findMany({
    where: { ...of, inbound: { some: { application: 'SO', parsed: { path: ['notices'], array_contains: [{ code: '23' }] } } } },
    select: { entryNumber: true },
  });
  return new Set(rows.flatMap((r) => r.entryNumber ?? []));
}

const says = (verdict: string): Prisma.CbpInboundMessageWhereInput => ({ application: 'SX', parsed: { path: ['verdict'], equals: verdict } });
/** Sends of a release that CBP may have: they left, and it did not plainly reject them. */
export const mayHave: Prisma.CbpTransmissionWhereInput = {
  status: { notIn: ['QUEUED', 'FAILED', 'REJECTED'] },
  OR: [{ inbound: { none: says('REJECTED') } }, { inbound: { some: says('ACCEPTED') } }],
};
/** Sends of a release that CBP showed it has. */
export const hasIt: Prisma.CbpTransmissionWhereInput = {
  OR: [{ status: 'ACCEPTED' }, { inbound: { some: says('ACCEPTED') } }, { status: { not: 'REJECTED' }, inbound: { some: { application: 'SO' } } }],
};
