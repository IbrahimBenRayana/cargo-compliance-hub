/** The one answer for an entry that is not ready: preflight, send, replace and delete all give it. */
import type { CodecIssue } from '../../abi-engine/records/codec.js';
import type { entryDataIssues } from '../../schemas/abiDocument.js';

/** One reason is said outright; several are listed under a heading. */
export function entryIncomplete(issues: CodecIssue[]) {
  const error = issues.length === 1 ? issues[0].message : 'This entry is missing required information.';
  return { httpStatus: 422, body: { error, code: 'ENTRY_DATA_INCOMPLETE', issues } };
}

export const dataIncomplete = (issues: ReturnType<typeof entryDataIssues>) =>
  entryIncomplete(issues.map((i) => ({ record: 'Entry', field: i.path.join('.'), message: i.message })));
