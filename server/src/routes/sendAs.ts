/** How a request wants a filing sent, or only put up for approval (docs/specs/filing-approval.md). */
import type { Request } from 'express';
import type { SendAs } from '../services/approvals/gate.js';

/** `askApproval` in any form but false asks: a mistake must not send. */
export function sendAsOf(req: Request, by: SendAs['by'] = 'APP'): SendAs {
  const { askApproval, emergencyReason } = (req.body ?? {}) as { askApproval?: unknown; emergencyReason?: unknown };
  return {
    by,
    ...(askApproval !== undefined && askApproval !== false && { ask: true }),
    ...(typeof emergencyReason === 'string' && { emergencyReason: emergencyReason.slice(0, 500) }),
  };
}
