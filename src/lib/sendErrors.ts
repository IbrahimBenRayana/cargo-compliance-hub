export interface MissingField { field: string; message: string }

/** What a refused send says is missing or wrong, from either check the server runs. Null when it gives no fields. */
export function missingFields(body: any): MissingField[] | null {
  if (Array.isArray(body?.issues) && body.issues.length > 0) return body.issues;
  const found = body?.validationErrors;
  if (!Array.isArray(found) || found.length === 0) return null;
  // Warnings do not stop a send, so they are not the reason it was refused.
  const critical = found.filter((e: { severity?: string }) => e.severity === 'critical');
  return critical.length > 0 ? critical : found;
}

export const fieldLines = (fields: MissingField[]): string => fields.map((f) => `${f.field}: ${f.message}`).join('\n');

/** The ISFs of a batch that did not go, each with why. Long lists end with how many more there are. */
export function unsentLines(results: { bol: string; success: boolean; asked?: boolean; error?: string; issues?: MissingField[] }[]): string {
  const unsent = results.filter((r) => !r.success && !r.asked);
  const lines = unsent.slice(0, 5).map((r) =>
    `${r.bol}: ${r.issues?.length ? r.issues.slice(0, 3).map((i) => `${i.field}: ${i.message}`).join('; ') + (r.issues.length > 3 ? `; and ${r.issues.length - 3} more` : '') : r.error || 'Not sent'}`);
  if (unsent.length > 5) lines.push(`And ${unsent.length - 5} more.`);
  return lines.join('\n');
}
