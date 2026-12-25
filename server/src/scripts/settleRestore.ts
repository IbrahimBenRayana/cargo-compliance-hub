/**
 * After a restore, with the app stopped (docs/ops/OFFSITE_BACKUP.md):
 *
 *   node dist/scripts/settleRestore.js < copies.jsonl            what is missing here; changes nothing
 *   node dist/scripts/settleRestore.js --apply < copies.jsonl    puts it back and lets sending start again
 *
 * copies.jsonl comes from deploy/scripts/read-offsite-copies.sh.
 */
import { createInterface } from 'node:readline';

process.env.PRISMA_LOG = 'off'; // before the database is loaded
const { prisma } = await import('../config/database.js');
const { readCopies, reportRestore, SettleError, settleRestore } = await import('../services/settleRestore.js');

const say = (line: string) => console.log(line);

async function main() {
  const copies = await readCopies(createInterface({ input: process.stdin, crlfDelay: Infinity }));
  (await reportRestore(copies)).forEach(say);
  if (!process.argv.includes('--apply')) return say('\nNothing was changed. Read this, then run it again with --apply.');
  say('');
  await settleRestore(copies, say);
  say('\nDone. Sending can start again once the app runs. Keep this list, and do what it says.');
}

main()
  .catch((err) => {
    console.error(err instanceof SettleError ? `STOPPED: ${err.message}` : err);
    console.error('Sending stays locked if it was. This can be run again.');
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
