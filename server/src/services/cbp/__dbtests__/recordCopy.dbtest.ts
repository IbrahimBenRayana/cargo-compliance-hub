/** A record goes into a copy, and comes back into a database that is older. */
import { randomUUID } from 'node:crypto';
import { afterAll, expect, it } from 'vitest';
import { prisma } from '../../../config/database.js';
import { makeEntry, makeInbond, makeIsf, makeOrg } from '../../../__dbtests__/fixtures.js';
import { readRecord, writeRecord } from '../recordCopy.js';

afterAll(() => prisma.$disconnect());
const throughJson = <T>(value: T): T => JSON.parse(JSON.stringify(value));

it('brings an entry back without the link to an ISF that is lost, and keeps a link that is not', async () => {
  const { org, user, filerCode } = await makeOrg();
  const [lost, kept] = [await makeIsf(org.id, user.id), await makeIsf(org.id, user.id)];
  for (const [isf, link] of [[lost, null], [kept, kept.id]] as const) {
    const { id } = await makeEntry(org.id, user.id, filerCode, { filingId: isf.id });
    const before = await prisma.abiDocument.findUniqueOrThrow({ where: { id } });
    const copy = throughJson(await readRecord('abi_document', id));
    await prisma.abiDocument.delete({ where: { id } });
    if (isf === lost) await prisma.filing.delete({ where: { id: isf.id } });
    await writeRecord(prisma, copy);
    expect(await prisma.abiDocument.findUniqueOrThrow({ where: { id } })).toEqual({ ...before, filingId: link });
  }
});

it('keeps which stored answer set the release: the copy names one by an id this database does not have', async () => {
  const { org, user, filerCode } = await makeOrg();
  const [here, elsewhere] = [randomUUID(), randomUUID()];
  const { id } = await makeEntry(org.id, user.id, filerCode, { releaseAnswerId: elsewhere });
  const copy = throughJson(await readRecord('abi_document', id));
  await prisma.abiDocument.update({ where: { id }, data: { releaseAnswerId: here, mbolNumber: 'OLDER' } });
  await writeRecord(prisma, copy);
  expect(await prisma.abiDocument.findUniqueOrThrow({ where: { id } })).toMatchObject({ releaseAnswerId: here, mbolNumber: null });
});

it('brings an in-bond event back together with its in-bond', async () => {
  const { org, user } = await makeOrg();
  const inbond = await makeInbond(org.id, user.id);
  const event = await prisma.inbondEvent.create({ data: { filingId: inbond.id, action: '1', status: 'SENT', payload: {}, occurredAt: new Date() } as never });
  const copy = throughJson(await readRecord('inbond_event', event.id));
  await prisma.inbondFiling.delete({ where: { id: inbond.id } });
  await writeRecord(prisma, copy);
  expect(await prisma.inbondEvent.findUniqueOrThrow({ where: { id: event.id } })).toEqual(event);
  expect(await prisma.inbondFiling.count({ where: { id: inbond.id } })).toBe(1);
});

it('writes to no other table', async () => {
  await expect(writeRecord(prisma, [{ table: 'users', row: { id: randomUUID() } }])).rejects.toThrow('Not a table of records');
});
