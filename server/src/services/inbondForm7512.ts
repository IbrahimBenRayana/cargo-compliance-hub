/** Form 7512 of a stored in-bond (docs/specs/native-inbond.md, P2-2). */
import type { Prisma } from '@prisma/client';
import { prisma } from '../config/database.js';
import { authorizationOf, type Form7512Args } from './form7512.js';

export const WITH_FORM_NAMES = {
  organization: { select: { name: true } },
  // Type 34 is a Social Security number: never on paper.
  client: { select: { name: true, numbers: { where: { isMain: true, numberType: { not: '34' } }, take: 1, select: { number: true } } } },
} satisfies Prisma.InbondFilingInclude;

export async function form7512Args(filing: Prisma.InbondFilingGetPayload<{ include: typeof WITH_FORM_NAMES }>, role: string): Promise<Form7512Args> {
  const add = await prisma.cbpTransmission.findFirst({
    where: { orgId: filing.orgId, entityType: 'inbond_filing', entityId: filing.id, application: 'QP', action: 'A', status: 'ACCEPTED' },
    orderBy: { createdAt: 'desc' }, select: { environment: true },
  });
  // A viewer sees no importer number in full (clients.ts), so theirs is left blank.
  const irsNumber = role === 'viewer' ? null : filing.client?.numbers[0]?.number ?? null;
  return {
    payload: filing.payload as unknown as Form7512Args['payload'],
    authorization: authorizationOf({ ...filing, environment: add?.environment ?? null }),
    authorizedAt: filing.acceptedAt,
    filer: filing.organization.name,
    client: filing.client && { name: filing.client.name, irsNumber },
  };
}
