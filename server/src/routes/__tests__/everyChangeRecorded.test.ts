/** A route that changes something says so in the history (docs/specs/activity-history.md). A new one has to record, or be named here with the reason why not. */
import fs from 'node:fs';
import { expect, it } from 'vitest';

/** Not `z.record(`. */
const RECORDS = /(?<![.\w])(record|recordDone|recordPaymentMethod|replaceDocument|editRecord|deleteDraft|createFilingForOrg|createAbiDocumentForOrg|reopenRejectedReplace|createEntryBlockFor|nameHolderAsStaff)\(|\bauditLog\.create\(/;

const ELSEWHERE: Record<string, string[]> = {
  'the service it calls records in its own transaction': [
    'abiDocuments POST /:id/send', 'abiDocuments POST /:id/release', 'abiDocuments POST /:id/release/give-up', 'abiDocuments POST /:id/cbp-action',
    'airManifest POST /:id/send', 'filings POST /:id/submit', 'filings POST /bulk-submit', 'inbond POST /:id/transmit', 'inbond POST /:id/cancel', 'inbond POST /:id/events/:eventId/transmit',
    'inbond PUT /:id/permission', 'inbond DELETE /:id/permission/:permissionId', 'inbond POST /:id/permission/:permissionId/files', 'inbond DELETE /:id/permission/:permissionId/files/:fileId',
    'disEntry POST /:entryId/send', 'publicApi POST /shipments/:id/submit', 'publicApi POST /entries/:id/send',
    'organization PATCH /cbp/statements', 'approvals PATCH /settings', 'approvals POST /approvers', 'approvals DELETE /approvers/:id', 'approvals POST /requests/:id/approve',
    'approvals POST /requests/:id/send-back', 'approvals POST /requests/:id/withdraw', 'approvals POST /requests/:id/review',
    'cbpTraffic POST /inbound/:id/review', 'cbpTraffic POST /unreadable/:id/review', 'cbpTraffic POST /transmissions/:id/resolve',
    'clients POST /from-filings', 'clients PUT /send-rules', 'clients POST /', 'clients PUT /:id', 'clients POST /:id/archive', 'clients POST /:id/restore',
    'clients PUT ${all}/:${param}', 'clients DELETE ${all}/:${param}', 'clients POST ${all}/:${param}/files', 'clients DELETE ${all}/:${param}/files/:fileId', 'clients POST /:id/powers/:powerId/revoke',
    'pgaBook PUT ${path}/:${param}', 'pgaBook DELETE ${path}/:${param}', 'pgaBook POST /parties/:partyId/not-same', 'pgaBook DELETE /parties/:partyId/not-same',
  ],
  'recorded after the fact: signing in works also when the history does not': [
    'auth POST /login', 'auth POST /verify-email/confirm', 'auth POST /forgot-password', 'mfa POST /verify', 'mfa POST /enable', 'mfa POST /recovery-codes',
  ],
  'recorded after the fact: the old CustomsCity way, which stays as it is': ['filings POST /:id/amend', 'filings POST /:id/cancel', 'filings POST /:id/check-status', 'filings POST /check-all-statuses', 'abiDocuments POST /:id/poll', 'index POST /api/v1/jobs/trigger-status-poll'],
  'only sends reminders': ['index POST /api/v1/jobs/trigger-deadline-check'],
  'recorded after the fact: what a reader suggested; what goes into a filing is recorded with the filing': [
    'extractions POST /', 'extractions POST /:id/decisions', 'extractions DELETE /:id', 'fdaReference POST /product-code-suggestions', 'fdaReference POST /product-code-suggestions/choice',
  ],
  'our own test console, no customer data': [
    'airManifestCert POST /preview', 'airManifestCert POST /send', 'disCert POST /preview', 'disCert POST /send', 'certConsole PUT /params', 'certConsole POST /scenarios/:id/generate', 'certConsole PATCH /transmissions/:id', 'certConsole POST /transmissions/:id/transmit',
    'certConsole POST /transport/receive', 'certConsole POST /transport/attach-logged', 'certConsole POST /transport/amf', 'certConsole POST /transport/amf-bulk',
    'certConsole POST /transport/hts-query', 'certConsole POST /transport/adcvd-query', 'certConsole POST /transport/verify', 'integrations POST /test', 'integrations POST /test-email',
  ],
  'only looks, checks or calculates': [
    'abiDocuments POST /validate-entry-number', 'abiDocuments POST /:id/estimate-duty', 'abiDocuments POST /:id/preflight', 'abiDocuments POST /:id/release/preflight',
    'clients POST /search', 'clients POST /suggest-mid', 'compliance POST /rejection-coach', 'compliance POST /draft-review', 'compliance POST /classify-hts', 'disEntry POST /:entryId/preview', 'dutyCalculation POST /', 'dutyCalculation POST /ai',
    'filings POST /:id/validate', 'integrations POST /hts-classify', 'pgaBook POST ${path}/search', 'pgaBook POST /fda/hints', 'pgaBook POST /check', 'pgaBook POST /fda/refusals', 'tracking POST /:id/refresh',
  ],
  'a check that marks a draft as ready; the send is recorded': ['inbond POST /:id/build'],
  'a question to CBP, kept with who asked in its own table': ['manifestQuery POST /', 'manifestQuery POST /:id/poll'],
  'a session, a code or a payment page; what comes of it is recorded': [
    'auth POST /refresh', 'auth POST /logout', 'auth POST /verify-email/resend', 'mfa POST /email/send', 'mfa POST /setup', 'billing POST /setup-intent', 'billing POST /portal-session',
  ],
  'one person\'s own screen': ['notifications PATCH /:id/read', 'notifications POST /read-all', 'notifications PATCH /preferences', 'organization PATCH /onboarding'],
  'conversations and leads, kept in their own tables': [
    'admin POST /leads/:id/notify', 'contact POST /', 'contact PATCH /:id', 'chat POST /conversations', 'chat POST /conversations/:id/messages', 'chat POST /conversations/:id/escalate',
    'chatAdmin POST /conversations/:id/assign', 'chatAdmin POST /conversations/:id/messages', 'chatAdmin POST /conversations/:id/typing', 'chatAdmin POST /conversations/:id/resolve', 'chatAdmin POST /conversations/:id/handback',
  ],
};

it('every route that changes something records it, or is named with a reason', () => {
  const folder = new URL('..', import.meta.url);
  const silent: string[] = [];
  let seen = 0;
  for (const file of [...fs.readdirSync(folder).filter((f) => f.endsWith('.ts')), '../index.ts']) {
    const source = fs.readFileSync(new URL(file, folder), 'utf8');
    for (const block of source.split(/^\s*(?=(?:\w*[rR]outer|app)\.(?:get|post|put|patch|delete|use)\()/m).slice(1)) {
      const route = block.match(/^\w+\.(post|put|patch|delete)\(\s*(['"`])(.*?)\2/);
      if (!route) continue;
      seen += 1;
      if (!RECORDS.test(block)) silent.push(`${file.replace('.ts', '').replace('../', '')} ${route[1].toUpperCase()} ${route[3]}`);
    }
  }
  expect(seen).toBeGreaterThan(130);
  const named = Object.values(ELSEWHERE).flat();
  expect({ silent: silent.filter((r) => !named.includes(r)), gone: named.filter((r) => !silent.includes(r)) }).toEqual({ silent: [], gone: [] });
});
