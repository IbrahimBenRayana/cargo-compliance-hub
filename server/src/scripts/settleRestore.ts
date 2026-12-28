/**
 * After a restore, with the app stopped (docs/ops/OFFSITE_BACKUP.md):
 *
 *   node dist/scripts/settleRestore.js < copies.jsonl            what is missing here; changes nothing
 *   node dist/scripts/settleRestore.js --apply < copies.jsonl    puts it back and lets sending start again
 *
 * When nobody restored anything (the app can stay on; it refuses if something is missing after all):
 *
 *   node dist/scripts/settleRestore.js --false-alarm < copies.jsonl
 *
 * copies.jsonl comes from deploy/scripts/read-offsite-copies.sh.
 */
process.env.PRISMA_LOG = 'off'; // before the database is loaded
const { prisma } = await import('../config/database.js');
const { liftFalseAlarm, linesOf, readCopies, reportRestore, SettleError, settleRestore } = await import('../services/settleRestore.js');

// What it prints is a list for a person to go through.
const { default: logger } = await import('../config/logger.js');
logger.level = 'error';

const say = (line: string) => console.log(line);

async function main() {
  const copies = await readCopies(linesOf(process.stdin.setEncoding('utf8')));
  (await reportRestore(copies)).forEach(say);
  if (process.argv.includes('--false-alarm')) {
    await liftFalseAlarm(copies);
    return say('\nNothing is missing. It was a false alarm, and sending can go on.');
  }
  if (!process.argv.includes('--apply')) return say('\nNothing was changed. Read this, then run it again with --apply.');
  say('');
  await settleRestore(copies, say);
  say('\nDone. Sending can start again once the app runs. Keep this list, and do what it says.');
}

/** Where it happened, without what it says. */
const stackOf = (err: unknown) => String((err as Error).stack).split('\n').filter((l) => /^\s+at /.test(l)).join('\n');

main()
  .catch((err) => {
    // Another error's message can hold what a customer filed.
    console.error(err instanceof SettleError ? `STOPPED: ${err.message}` : `BROKE OFF: ${(err as Error).name} ${(err as { code?: string }).code ?? ''}\n${stackOf(err)}`);
    console.error('Sending stays locked if it was. This can be run again.');
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());

export {}; // a module, so that it can await at the top
