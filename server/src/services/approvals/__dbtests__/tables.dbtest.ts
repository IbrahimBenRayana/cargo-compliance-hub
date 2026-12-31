/** What the approval tables refuse by themselves, whatever the code does. */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { prisma } from '../../../config/database.js';
import { makeOrg } from '../../../__dbtests__/fixtures.js';

const row = (orgId: string, over: Record<string, unknown> = {}) => prisma.filingApproval.create({
  data: { orgId, entityType: 'abi_document', entityId: randomUUID(), action: 'SEND', kind: 'REQUESTED', status: 'REQUESTED', contentHash: 'a'.repeat(64), content: {}, requestedByName: 'Test', ...over } as never,
});

describe('approval tables', () => {
  it('are off for a new organization', async () => {
    const { org } = await makeOrg();
    expect(org).toMatchObject({ approvalScope: 'OFF', emergencySend: false });
    await expect(prisma.organization.update({ where: { id: org.id }, data: { approvalScope: 'MOST' } })).rejects.toThrow();
  });

  it('allow one live approval per record and action; used and returned ones do not count', async () => {
    const { org } = await makeOrg();
    const entityId = randomUUID();
    const decided = { status: 'APPROVED', approverId: randomUUID(), decidedAt: new Date() };
    const first = await row(org.id, { entityId, ...decided });
    await expect(row(org.id, { entityId })).rejects.toThrow();
    await row(org.id, { entityId, action: 'RELEASE' });
    await prisma.filingApproval.update({ where: { id: first.id }, data: { status: 'USED' } });
    const second = await row(org.id, { entityId });
    await prisma.filingApproval.update({ where: { id: second.id }, data: { status: 'RETURNED' } });
    await row(org.id, { entityId });
  });

  it('refuse an approval without a right, and an emergency without a reason or that could be used later', async () => {
    const { org } = await makeOrg();
    await expect(row(org.id, { status: 'APPROVED', decidedAt: new Date() })).rejects.toThrow();
    await expect(row(org.id, { kind: 'EMERGENCY', status: 'USED' })).rejects.toThrow();
    await expect(row(org.id, { kind: 'EMERGENCY', status: 'USED', note: '  ' })).rejects.toThrow();
    await expect(row(org.id, { kind: 'EMERGENCY', status: 'APPROVED', approverId: randomUUID(), decidedAt: new Date(), note: 'Vessel loads tonight' })).rejects.toThrow();
    await row(org.id, { kind: 'EMERGENCY', status: 'USED', note: 'Vessel loads tonight' });
  });

  it('give a person one live right; naming them again is a new one', async () => {
    const { org, user } = await makeOrg();
    const name = () => prisma.filingApprover.create({ data: { orgId: org.id, userId: user.id } });
    const first = await name();
    await expect(name()).rejects.toThrow();
    await prisma.filingApprover.update({ where: { id: first.id }, data: { endedAt: new Date() } });
    expect((await name()).id).not.toBe(first.id);
  });
});
