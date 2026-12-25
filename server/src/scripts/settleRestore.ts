/**
 * After a restore, with the app stopped (docs/ops/OFFSITE_BACKUP.md):
 *
 *   node dist/scripts/settleRestore.js < copies.jsonl            what is missing here; changes nothing
 *   node dist/scripts/settleRestore.js --apply < copies.jsonl    puts it back and lets sending start again
 *
 * copies.jsonl comes from deploy/scripts/read-offsite-copies.sh.
 */
import { text } from 'node:stream/consumers';
import { prisma } from '../config/database.js';
import { readCopies, reportRestore, SettleError, settleRestore } from '../services/settleRestore.js';

const say = (line: string) => console.log(line);

async function main() {
  const copies = await readCopies(await text(process.stdin));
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
