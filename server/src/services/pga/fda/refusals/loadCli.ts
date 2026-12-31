/**
 * CLI: load FDA's import refusals of the last three years now, instead of
 * waiting for Sunday's job (docs/specs/fda-pga.md, "Past refusals of a firm").
 *
 *   npm run fda:load-refusals                                    (development)
 *   node dist/services/pga/fda/refusals/loadCli.js               (in the server container)
 *
 * Reads FDA_DASHBOARD_USER and FDA_DASHBOARD_KEY. Takes about ten minutes.
 */
import { prisma } from '../../../../config/database.js';
import { loadRefusals } from './load.js';

loadRefusals()
  .then((r) => console.log(`${r.rows} refusals from ${r.from} to ${r.to}, ${r.unusable} left out as unusable; ${r.before} before.`))
  .catch((err) => { console.error(err instanceof Error ? err.message : err); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
