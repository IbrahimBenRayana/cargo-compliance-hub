/** What the printed 7512 takes from the database (docs/specs/native-inbond.md, P2-2). */
import { randomUUID } from 'node:crypto';
import { afterAll, expect, it } from 'vitest';
import { prisma } from '../../config/database.js';
import { makeInbond, makeOrg } from '../../__dbtests__/fixtures.js';
import router from '../../routes/inbond.js';
import { form7512Args, WITH_FORM_NAMES } from '../inbondForm7512.js';

afterAll(() => prisma.$disconnect());

const ACCEPTED = { status: 'AUTHORIZED', cbpState: 'ON_FILE', filerCode: 'ZZZ', acceptedAt: new Date('2027-01-05T15:00:00Z') };
const args = async (id: string, role = 'operator') => form7512Args(await prisma.inbondFiling.findUniqueOrThrow({ where: { id }, include: WITH_FORM_NAMES }), role);
const sent = (orgId: string, entityId: string, environment: string, over: object = {}) => prisma.cbpTransmission.create({
  data: { orgId, entityId, entityType: 'inbond_filing', environment, application: 'QP', action: 'A', filerCode: 'ZZZ', userDataTag: randomUUID().slice(0, 21), wireText: 'x', status: 'ACCEPTED', ...over },
});

it('says authorized only when the last accepted add went to production', async () => {
  const { org, user } = await makeOrg();
  const { id } = await makeInbond(org.id, user.id, ACCEPTED);
  expect((await args(id)).authorization).toBe('TEST');
  await sent(org.id, id, 'CERT');
  await sent(org.id, id, 'PROD', { status: 'REJECTED' });
  await sent(org.id, id, 'PROD', { application: 'WP', action: '1' });
  expect((await args(id)).authorization).toBe('TEST');
  await sent(org.id, id, 'PROD', { createdAt: new Date(Date.now() + 1000) });
  expect((await args(id)).authorization).toBe('AUTHORIZED');
  await sent(org.id, id, 'CERT', { createdAt: new Date(Date.now() + 2000) });
  expect((await args(id)).authorization).toBe('TEST');
});

it('names the chosen client, and never its Social Security number', async () => {
  const { org, user } = await makeOrg();
  const client = (name: string, number: string, numberType: string) => prisma.client.create({
    data: { orgId: org.id, name, numbers: { create: { organization: { connect: { id: org.id } }, number, numberType, isMain: true } } } as never,
  });
  const company = await client('SAMPLE IMPORTER INC', '98-7654321', 'EI');
  const person = await client('SAM PERSON', '078-05-1120', '34');
  const of = async (clientId: string | null) => args((await makeInbond(org.id, user.id, { clientId })).id);
  expect(await of(company.id)).toMatchObject({ client: { name: 'SAMPLE IMPORTER INC', irsNumber: '98-7654321' }, filer: org.name, authorization: 'NONE', authorizedAt: null });
  const seen = await args((await makeInbond(org.id, user.id, { clientId: company.id })).id, 'viewer');
  expect(seen.client).toEqual({ name: 'SAMPLE IMPORTER INC', irsNumber: null });
  expect((await of(person.id)).client).toEqual({ name: 'SAM PERSON', irsNumber: null });
  expect((await of(null)).client).toBeNull();
});

it('is sent as a file to its own company only, and not once cancelled', async () => {
  interface Layer { route?: { path: string; stack: { handle: (...a: unknown[]) => unknown }[] } }
  const { handle } = (router as unknown as { stack: Layer[] }).stack.find((l) => l.route?.path === '/:id/pdf')!.route!.stack.at(-1)!;
  const get = async (orgId: string, id: string) => {
    const res = { code: 200, headers: {} as Record<string, string>, sent: undefined as any, status(c: number) { this.code = c; return this; }, json(b: unknown) { this.sent = b; }, send(b: unknown) { this.sent = b; }, setHeader(k: string, v: string) { this.headers[k] = v; } };
    await handle({ params: { id }, user: { orgId, role: 'operator' } }, res);
    return res;
  };
  const [ours, theirs] = [await makeOrg(), await makeOrg()];
  const { id } = await makeInbond(ours.org.id, ours.user.id);
  const res = await get(ours.org.id, id);
  expect(res.code).toBe(200);
  expect(res.sent.subarray(0, 5).toString()).toBe('%PDF-');
  expect(res.headers['Content-Disposition']).toContain('7512-123456782.pdf');
  expect((await get(theirs.org.id, id)).code).toBe(404);
  await prisma.inbondFiling.update({ where: { id }, data: { status: 'CANCELLED' } });
  expect((await get(ours.org.id, id)).code).toBe(409);
});
