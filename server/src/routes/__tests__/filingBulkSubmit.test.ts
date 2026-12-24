/** A batch says what each ISF that did not go is missing, not only that it failed. */
import { it, expect, vi } from 'vitest';

const { prisma, submit } = vi.hoisted(() => ({ prisma: { filing: { findMany: vi.fn() } }, submit: vi.fn() }));
vi.mock('../../config/database.js', () => ({ prisma }));
vi.mock('../../config/logger.js', () => ({ default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock('../../services/filingWrite.js', async (original) => ({ ...(await original<object>()), submitFilingToCBP: submit }));

import router from '../filings.js';

interface Layer { route?: { path: string; stack: { handle: (...a: unknown[]) => unknown }[] } }
const handler = (router as unknown as { stack: Layer[] }).stack.find((l) => l.route?.path === '/bulk-submit')!.route!.stack.at(-1)!.handle;

it('returns the missing fields of each ISF that was not sent', async () => {
  prisma.filing.findMany.mockResolvedValue([{ id: 'a', houseBol: 'HB1' }, { id: 'b', houseBol: 'HB2' }]);
  submit.mockResolvedValueOnce({ httpStatus: 422, body: { error: 'This ISF is missing required information.', code: 'ISF_DATA_INCOMPLETE', issues: [{ record: 'x', field: 'seller.city', message: 'city is required' }] } })
    .mockResolvedValueOnce({ httpStatus: 400, body: { error: 'Filing has validation errors', validationErrors: [
      { field: 'masterBol', code: 'MISSING_FIELD', message: 'Master bill is required', severity: 'critical' },
      { field: 'vesselName', code: 'MISSING_FIELD', message: 'Vessel is missing', severity: 'warning' },
    ] } });
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
  await handler({ body: { filingIds: ['a', 'b'] }, user: { id: 'u1', orgId: 'o1' }, headers: {} }, res, vi.fn());
  const { results } = res.json.mock.calls[0][0];
  expect(results[0].issues).toEqual([{ field: 'seller.city', message: 'city is required' }]);
  expect(results[1].issues).toEqual([{ field: 'masterBol', message: 'Master bill is required' }]);
});
