/** The server refused a send for want of an approval that still counts. Nothing was sent. */
const MISSING = ['APPROVAL_NEEDED', 'APPROVAL_OUTDATED', 'APPROVAL_NEW_WARNING', 'APPROVAL_VOID'];
export const needsApproval = (code?: string): boolean => !!code && MISSING.includes(code);
