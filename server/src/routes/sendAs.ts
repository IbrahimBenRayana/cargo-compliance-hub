/** How a request wants a filing sent, or only put up for approval (docs/specs/filing-approval.md). */
import type { Request } from 'express';
import type { ApiRequest } from '../middleware/apiKeyAuth.js';
import type { SendAs } from '../services/approvals/gate.js';

/**
 * `askApproval` in any form but false asks: a mistake must not send. In XML,
 * which has only text, that is the word false. `several`: the app sends one of many that needed an answer first,
 * which never counts as an approver's own approval.
 */
export function sendAsOf(req: Request, by: SendAs['by'] = 'APP'): SendAs {
  const { askApproval, emergencyReason, several } = (req.body ?? {}) as { askApproval?: unknown; emergencyReason?: unknown; several?: unknown };
  const no = /xml/i.test(req.headers['content-type'] ?? '') ? 'false' : false;
  return {
    by: by === 'APP' && several === true ? 'BULK' : by,
    ...(by === 'API' && { apiKeyId: (req as ApiRequest).apiContext?.keyId }),
    ...(askApproval !== undefined && askApproval !== no && askApproval !== false && { ask: true }),
    ...(typeof emergencyReason === 'string' && { emergencyReason: emergencyReason.slice(0, 500) }),
  };
}
