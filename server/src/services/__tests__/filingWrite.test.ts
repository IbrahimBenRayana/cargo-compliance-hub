/**
 * Locks the branch behavior of submitFilingToCBP — the production-critical
 * filing path that was extracted from routes/filings.ts. The CBP gateway and
 * all side-effect deps are mocked; we assert the (httpStatus, body) outcome and
 * that billing only fires on a successful submit.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

// ── Mock every dependency of the service ──────────────────
// Shared mock objects go through vi.hoisted so they exist when the hoisted
// vi.mock factories run (vi.mock is lifted above normal const declarations).
const { prisma, abiGateway, validation, billing, entitlements } = vi.hoisted(() => ({
  prisma: {
    filing: { findFirst: vi.fn(), update: vi.fn(), updateMany: vi.fn(), findUnique: vi.fn() },
    submissionLog: { create: vi.fn(), update: vi.fn() },
    filingStatusHistory: { create: vi.fn() },
    $transaction: vi.fn(), $queryRaw: async () => [{ scope: 'OFF', emergencySend: false }],
  },
  abiGateway: { createDocument: vi.fn(), sendDocument: vi.fn() },
  validation: { validateFiling: vi.fn(), isValidTransition: vi.fn(), getAllowedTransitions: vi.fn(() => []) },
  billing: { billShipmentForFiling: vi.fn() },
  entitlements: { getOrgEntitlements: vi.fn() },
}));
vi.mock('../../config/database.js', () => ({ prisma }));
vi.mock('../cbp/sameBill.js', async (orig) => ({ ...(await orig<object>()), othersOnBill: vi.fn(async () => []), earlierSendUnknown: vi.fn(async () => false) }));
vi.mock('../abi/gateway.js', () => ({ abiGateway }));
vi.mock('../validation.js', () => validation);
vi.mock('../shipmentBilling.js', () => billing);
vi.mock('../entitlements.js', () => entitlements);
vi.mock('../customscity.js', () => ({ mapFilingToCCPayload: vi.fn(() => ({})) }));
vi.mock('../compliance/scoreSnapshot.js', () => ({ recordScoreSnapshot: vi.fn(), triggerForStatus: vi.fn(() => 'accepted') }));
vi.mock('../errorTranslator.js', () => ({ translateValidationErrors: vi.fn(() => []) }));
vi.mock('../auditLog.js', () => ({ writeAuditLog: vi.fn() }));
vi.mock('../cbp/failingMessages.js', () => ({ tellStaff: vi.fn(async () => true) }));
const { notify } = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock('../notifications.js', () => ({ notify, notifyFilingSubmitted: vi.fn(), notifyFilingRejected: vi.fn(), notifyApiError: vi.fn() }));
// Gateway selection: these tests cover the CustomsCity fallback unless a test says otherwise.
const { cbpCfg, nativeIsf } = vi.hoisted(() => ({ cbpCfg: { loadOrgCbpConfig: vi.fn() }, nativeIsf: { transmitIsfNative: vi.fn() } }));
vi.mock('../cbp/filerIdentity.js', () => cbpCfg);
vi.mock('../cbp/nativeIsf.js', () => nativeIsf);

import { submitFilingToCBP } from '../filingWrite.js';

const ARGS = { filingId: 'f1', orgId: 'o1', userId: 'u1' };
const DRAFT = { id: 'f1', orgId: 'o1', status: 'draft', filingType: 'ISF-10', masterBol: 'MBOL1', houseBol: 'HBOL1' };

beforeEach(() => {
  cbpCfg.loadOrgCbpConfig.mockResolvedValue({ gateway: 'CC', filerCode: null, isfFilerModeDefault: 'SIGMA', serviceCenterApprovedAt: null });
  vi.clearAllMocks();
  notify.mockResolvedValue(undefined);
  // Happy defaults — individual tests override.
  prisma.filing.findFirst.mockResolvedValue(DRAFT);
  prisma.$transaction.mockImplementation((work: (tx: unknown) => unknown) => work(prisma));
  prisma.filing.updateMany.mockResolvedValue({ count: 1 });
  prisma.filing.update.mockResolvedValue({ ...DRAFT, status: 'submitted' });
  prisma.filing.findUnique.mockResolvedValue({ ...DRAFT, status: 'rejected' });
  prisma.submissionLog.create.mockResolvedValue({ id: 'log1' });
  prisma.filingStatusHistory.create.mockResolvedValue({});
  validation.isValidTransition.mockReturnValue(true);
  validation.validateFiling.mockReturnValue({ valid: true, errors: [], score: 100 });
  entitlements.getOrgEntitlements.mockResolvedValue({ hasActiveTier: true, canFile: true, capabilities: ['ISF_FILING'], planId: 'isf' });
  // No `send: 'add'` → ISF-10 takes the separate-send path by default.
  abiGateway.createDocument.mockResolvedValue({ persisted: true, status: 201, data: { _id: 'cc1' }, latencyMs: 1 });
  abiGateway.sendDocument.mockResolvedValue({ data: {}, status: 200, latencyMs: 1 });
});

describe('submitFilingToCBP', () => {
  it('404 when the filing is not found', async () => {
    prisma.filing.findFirst.mockResolvedValue(null);
    const out = await submitFilingToCBP(ARGS);
    expect(out.httpStatus).toBe(404);
    expect(billing.billShipmentForFiling).not.toHaveBeenCalled();
  });

  it('400 when the status transition is invalid', async () => {
    validation.isValidTransition.mockReturnValue(false);
    const out = await submitFilingToCBP(ARGS);
    expect(out.httpStatus).toBe(400);
  });

  it('400 when local validation fails', async () => {
    validation.validateFiling.mockReturnValue({ valid: false, errors: ['bad'], score: 10 });
    const out = await submitFilingToCBP(ARGS);
    expect(out.httpStatus).toBe(400);
  });

  it('402 when the org cannot file (no tier / no card on file)', async () => {
    entitlements.getOrgEntitlements.mockResolvedValue({ hasActiveTier: false, canFile: false, capabilities: [], planId: null });
    const out = await submitFilingToCBP(ARGS);
    expect(out.httpStatus).toBe(402);
    expect(billing.billShipmentForFiling).not.toHaveBeenCalled();
  });

  it('422 when CC returns validation errors (not persisted) — not billed', async () => {
    abiGateway.createDocument.mockResolvedValue({ persisted: false, status: 201, validationErrors: [{ field: 'x', message: 'y' }], data: {}, latencyMs: 1 });
    const out = await submitFilingToCBP(ARGS);
    expect(out.httpStatus).toBe(422);
    expect(billing.billShipmentForFiling).not.toHaveBeenCalled();
  });

  it.each([[403, 400], [500, 502]])('CC answers %i: %i, not billed', async (status, httpStatus) => {
    abiGateway.createDocument.mockResolvedValue({ persisted: true, status, data: { err: 1 }, latencyMs: 1 });
    const out = await submitFilingToCBP(ARGS);
    expect(out.httpStatus).toBe(httpStatus);
    expect(billing.billShipmentForFiling).not.toHaveBeenCalled();
  });

  it('200 on a successful ISF-5 submit (sent during create) — NOT billed on submit', async () => {
    prisma.filing.findFirst.mockResolvedValue({ ...DRAFT, filingType: 'ISF-5' });
    abiGateway.createDocument.mockResolvedValue({ persisted: true, status: 201, data: {}, latencyMs: 1 });
    const out = await submitFilingToCBP(ARGS);
    expect(out.httpStatus).toBe(200);
    expect(abiGateway.sendDocument).not.toHaveBeenCalled(); // ISF-5 = one-step
    // Billing now fires on CBP acceptance (the poller), not on submit.
    expect(billing.billShipmentForFiling).not.toHaveBeenCalled();
  });

  it('200 on a successful ISF-10 submit (separate send) — NOT billed on submit', async () => {
    const out = await submitFilingToCBP(ARGS);
    expect(out.httpStatus).toBe(200);
    expect(abiGateway.sendDocument).toHaveBeenCalled();
    expect(billing.billShipmentForFiling).not.toHaveBeenCalled();
  });

  it('502 when the gateway throws — logs and does not bill', async () => {
    abiGateway.createDocument.mockRejectedValue(new Error('network down'));
    notify.mockRejectedValue(new Error('database down')); // must not take the server down with it
    const out = await submitFilingToCBP(ARGS);
    expect(out.httpStatus).toBe(502);
    expect(billing.billShipmentForFiling).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(notify).toHaveBeenCalled());
  });

  it('native gateway: transmits through our engine instead of CustomsCity', async () => {
    cbpCfg.loadOrgCbpConfig.mockResolvedValue({ gateway: 'NATIVE', filerCode: null, isfFilerModeDefault: 'SIGMA', serviceCenterApprovedAt: null });
    nativeIsf.transmitIsfNative.mockResolvedValue({ httpStatus: 202, body: { transmissionId: 't1', outcome: 'SENT' } });
    const out = await submitFilingToCBP(ARGS);
    expect(nativeIsf.transmitIsfNative).toHaveBeenCalledWith(expect.objectContaining({ action: 'ADD' }));
    expect(abiGateway.createDocument).not.toHaveBeenCalled();
    expect(out.httpStatus).toBe(200);
  });

  describe('a late ISF', () => {
    const LATE = { field: 'filingDeadline', code: 'DEADLINE_PASSED', message: 'This ISF is late.', severity: 'warning' };
    beforeEach(() => validation.validateFiling.mockReturnValue({ valid: true, errors: [LATE, { field: 'x', code: 'OTHER', message: 'm', severity: 'info' }], score: 95 }));

    it.each(['NATIVE', 'CC'])('is sent, with the lateness as a warning beside the usual answer (%s)', async (gateway) => {
      cbpCfg.loadOrgCbpConfig.mockResolvedValue({ gateway, filerCode: null, isfFilerModeDefault: 'SIGMA', serviceCenterApprovedAt: null });
      nativeIsf.transmitIsfNative.mockResolvedValue({ httpStatus: 202, body: { transmissionId: 't1', outcome: 'SENT' } });
      const out = await submitFilingToCBP(ARGS);
      expect(out.httpStatus).toBe(200);
      expect(out.body).toMatchObject({ filing: expect.anything(), warnings: [LATE] });
    });

    it('covers a rejected ISF fixed after its cutoff', async () => {
      prisma.filing.findFirst.mockResolvedValue({ ...DRAFT, status: 'rejected' });
      expect((await submitFilingToCBP(ARGS)).httpStatus).toBe(200);
    });
  });

  it('adds nothing to the answer for an ISF that is on time', async () => {
    expect((await submitFilingToCBP(ARGS)).body).not.toHaveProperty('warnings');
  });
});
