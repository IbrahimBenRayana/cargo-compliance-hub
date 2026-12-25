/** CBP traffic is evidence: the database itself refuses to change or delete it. */
import { randomUUID } from 'node:crypto';
import { describe, it, expect, afterAll } from 'vitest';
import { prisma } from '../../../config/database.js';

afterAll(() => prisma.$disconnect());

const transmission = () => {
  const id = randomUUID();
  return prisma.cbpTransmission.create({
    data: { id, environment: 'CERT', application: 'SF', filerCode: 'S7P', userDataTag: `MCL${id.replace(/-/g, '').slice(0, 18)}`, wireText: 'AS SENT' },
  });
};

describe('cbp_transmissions', () => {
  it('refuses to change what was sent', async () => {
    const row = await transmission();
    await expect(prisma.cbpTransmission.update({ where: { id: row.id }, data: { wireText: 'EDITED' } })).rejects.toThrow(/write-once/);
  });

  it('refuses to delete a row', async () => {
    const row = await transmission();
    await expect(prisma.cbpTransmission.delete({ where: { id: row.id } })).rejects.toThrow(/cannot be deleted/);
  });

  it('still lets the status move', async () => {
    const row = await transmission();
    expect((await prisma.cbpTransmission.update({ where: { id: row.id }, data: { status: 'SENT' } })).status).toBe('SENT');
  });
});
