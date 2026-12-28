/**
 * The made-up part of a practice restore (deploy/scripts/practice-restore.sh). Runs in containers
 * without internet, against a restored copy: production has nothing "sent since the backup" to catch up with.
 *
 *   prepare  on the restored database: adds a practice organization, as if it was in the backup
 *   work     on a second copy, the "lost server": files and assigns numbers, and writes copies.jsonl
 *   check    on the restored database, after the catch-up: everything is back, and nothing goes twice
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { startFakeStorage } from './fakeStorage.js';

const DIR = '/practice';
const step = process.argv[2];
const storage = step === 'work' ? await startFakeStorage() : null;
if (storage) {
  Object.assign(process.env, {
    OFFSITE_COPY: 'on', OFFSITE_COPY_URL: storage.config.url, OFFSITE_COPY_TOKEN: storage.config.token,
    OFFSITE_COPY_PREFIX: 'test', OFFSITE_COPY_PUBLIC_KEY: storage.config.publicKey,
  });
}

const { prisma } = await import('../config/database.js');
const { env } = await import('../config/env.js');
const { makeEntry, makeIsf, makeOrg } = await import('./fixtures.js');
const { MockTransport } = await import('../abi-engine/transport/mockTransport.js');
const { SN_ACCEPTED } = await import('../services/cbp/__dbtests__/lateAnswers.js');
const { pullInbound } = await import('../services/cbp/inbound.js');
const { dispatchStored } = await import('../services/cbp/inboundJob.js');
const { transmitEntryNative } = await import('../services/cbp/nativeEntry.js');
const { transmitIsfNative } = await import('../services/cbp/nativeIsf.js');
const { drawEntryNumber } = await import('../services/entryNumberBlocks.js');

if (env.ABI_TRANSPORT !== 'mock' || !/^mcl-practice-\d+-db$/.test(new URL(env.DATABASE_URL).hostname)) throw new Error('This only runs in a practice restore');

type Practice = { orgId: string; userId: string; filerCode: string; draftA: string; draftB: string; newC?: string; entryD?: string; lastNumber?: string };
const read = (): Practice => JSON.parse(readFileSync(`${DIR}/practice.json`, 'utf8'));
const write = (p: Practice) => writeFileSync(`${DIR}/practice.json`, JSON.stringify(p));
const send = (p: Practice, filingId: string) => transmitIsfNative({ filingId, orgId: p.orgId, userId: p.userId, action: 'ADD' } as never);
const sent = (r: { httpStatus: number }) => { if (r.httpStatus !== 202) throw new Error(`A practice filing was not sent: ${JSON.stringify(r)}`); };

async function prepare() {
  const { org, user, filerCode } = await makeOrg();
  await prisma.entryNumberBlock.create({ data: { orgId: org.id, filerCode, rangeStart: 100, rangeEnd: 199, nextSequence: 100 } });
  const [a, b] = [await makeIsf(org.id, user.id, { houseBol: 'PRACTICEA' }), await makeIsf(org.id, user.id, { houseBol: 'PRACTICEB' })];
  await prisma.offsiteCopyState.update({ where: { id: 1 }, data: { nextNumber: 1, maybeStored: false, skippedOne: false, restoredAt: null } });
  write({ orgId: org.id, userId: user.id, filerCode, draftA: a.id, draftB: b.id });
}

async function work() {
  const p = read();
  const accept = async (filingId: string) => {
    const { userDataTag } = await prisma.cbpTransmission.findFirstOrThrow({ where: { entityId: filingId } });
    const transport = new MockTransport();
    transport.prime(SN_ACCEPTED(userDataTag).split('\n'));
    await pullInbound({ transport, environment: 'MOCK' });
    await dispatchStored('MOCK');
  };
  sent(await send(p, p.draftA));
  await accept(p.draftA);
  sent(await send(p, p.draftB));
  p.newC = (await makeIsf(p.orgId, p.userId, { houseBol: 'PRACTICEC' })).id;
  sent(await send(p, p.newC));
  await accept(p.newC);
  const entry = await makeEntry(p.orgId, p.userId, p.filerCode);
  p.entryD = entry.id;
  // The real tariff table asks for the kilograms of these goods too.
  const payload = entry.payload as any;
  payload.manifest[0].invoices[0].items[0].quantity2 = '1200 KG';
  await prisma.abiDocument.update({ where: { id: entry.id }, data: { payload } });
  sent(await transmitEntryNative({ docId: p.entryD, orgId: p.orgId, userId: p.userId, action: 'ADD', acknowledgeWarnings: true }));
  await drawEntryNumber(p.orgId);
  p.lastNumber = (await drawEntryNumber(p.orgId)).sequence;
  write(p);
  const copies = await storage!.copies();
  writeFileSync(`${DIR}/copies.jsonl`, copies.map((c) => JSON.stringify(c)).join('\n') + '\n');
  await storage!.stop();
}

async function check() {
  const p = read();
  const isf = (id: string) => prisma.filing.findUnique({ where: { id }, select: { status: true, pendingAction: true } });
  const [a, b, c] = [await isf(p.draftA), await isf(p.draftB), await isf(p.newC!)];
  const d = await prisma.abiDocument.findUnique({ where: { id: p.entryD! }, select: { pendingAction: true } });
  const again = [await send(p, p.draftB), await transmitEntryNative({ docId: p.entryD!, orgId: p.orgId, userId: p.userId, action: 'ADD', acknowledgeWarnings: true })];
  const next = await drawEntryNumber(p.orgId);
  const state = await prisma.offsiteCopyState.findUniqueOrThrow({ where: { id: 1 } });
  const results: Array<[string, boolean]> = [
    ['a draft that was sent and accepted after the backup is accepted', a?.status === 'accepted'],
    ['a draft that was sent, without an answer, is waiting for one', b?.pendingAction === 'ADD'],
    ['a filing made after the backup is back, and accepted', c?.status === 'accepted'],
    ['an entry made after the backup is back, and waiting', d?.pendingAction === 'ADD'],
    ['neither of those waiting can be sent a second time', again.every((r) => r.httpStatus === 409)],
    ['the next entry number is one nobody had', Number(next.sequence) === Number(p.lastNumber) + 1],
    ['sending is unlocked', state.restoredAt === null],
  ];
  for (const [what, ok] of results) console.log(`${ok ? 'OK    ' : 'FAILED'} ${what}`);
  if (results.some(([, ok]) => !ok)) process.exitCode = 1;
}

await { prepare, work, check }[step as 'prepare' | 'work' | 'check']();
await prisma.$disconnect();
process.exit();
