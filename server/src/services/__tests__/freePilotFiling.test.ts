/**
 * A free pilot: Enterprise, card mode, all three prices $0. It files ISFs and
 * entries with no card on file, and nothing reaches Stripe when CBP accepts.
 * Real entitlements, pricing and billing code; only the edges are mocked.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { prisma, stripe, native } = vi.hoisted(() => ({
  prisma: {
    subscription: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    orgCbpConfig: { findUnique: vi.fn() },
    filing: { findFirst: vi.fn(), findUnique: vi.fn() },
    abiDocument: { findFirst: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() },
    shipmentCharge: { update: vi.fn(), findUnique: vi.fn(), count: vi.fn() },
    $queryRaw: vi.fn(),
  },
  stripe: { chargeSavedCard: vi.fn(), stripeConfigured: vi.fn(() => true), getStripe: vi.fn(), createStripeCustomer: vi.fn() },
  native: { transmitIsfNative: vi.fn(), transmitEntryNative: vi.fn() },
}));
vi.mock('../../config/database.js', () => ({ prisma }));
vi.mock('../../config/logger.js', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('../stripe.js', () => stripe);
vi.mock('../auditLog.js', () => ({ writeAuditLog: vi.fn(), getRequestMeta: () => ({}) }));
vi.mock('../webhooks.js', () => ({ emitWebhook: vi.fn() }));
vi.mock('../validation.js', () => ({ validateFiling: () => ({ valid: true, errors: [], score: 100 }), isValidTransition: () => true, getAllowedTransitions: () => [] }));
vi.mock('../cbp/nativeIsf.js', () => ({ transmitIsfNative: native.transmitIsfNative }));
vi.mock('../cbp/nativeEntry.js', async (original) => ({ ...(await original<object>()), transmitEntryNative: native.transmitEntryNative }));
vi.mock('../../schemas/abiDocument.js', async (original) => ({ ...(await original<object>()), abiDocumentBodySchema: { safeParse: (d: unknown) => ({ success: true, data: d }) } }));

import { submitFilingToCBP } from '../filingWrite.js';
import { sendAbiDocumentToCBP } from '../abiWrite.js';
import { billShipment } from '../shipmentBilling.js';
import { computeEntryCheckDigit } from '../../abi-engine/ae/checkDigit.js';

const FREE = {
  status: 'active', plan: { id: 'enterprise', perFilingCents: 0, capabilities: ['ISF_FILING', 'ABI_ENTRY'] },
  billingMode: 'card', billingHold: false, defaultPaymentMethodId: null, stripeCustomerId: null,
  isfCents: 0, entryLinkedCents: 0, entryOnlyCents: 0,
};
const ARGS = { orgId: 'o1', userId: 'u1' };

beforeEach(() => {
  vi.clearAllMocks();
  prisma.subscription.findUnique.mockResolvedValue(FREE);
  prisma.orgCbpConfig.findUnique.mockResolvedValue({ filerCode: 'ABC', gateway: 'NATIVE', isfFilerModeDefault: 'CLIENT', serviceCenterApprovedAt: new Date() });
  prisma.$queryRaw.mockResolvedValue([{ id: 'c1' }]);
  prisma.abiDocument.updateMany.mockResolvedValue({ count: 1 });
  native.transmitIsfNative.mockResolvedValue({ httpStatus: 202, body: {} });
  native.transmitEntryNative.mockResolvedValue({ httpStatus: 202, body: {} });
  prisma.filing.findFirst.mockResolvedValue({ id: 'f1', orgId: 'o1', status: 'draft', filingType: 'ISF-10' });
  prisma.abiDocument.findFirst.mockResolvedValue({
    id: 'd1', orgId: 'o1', status: 'DRAFT', entryType: '01', entryNumber: null,
    payload: { entryNumber: `ABC-1234567-${computeEntryCheckDigit('ABC', '1234567')}`, manifest: [{ bill: { mBOL: 'MAEU123456789' } }] },
  });
  prisma.filing.findUnique.mockResolvedValue({ id: 'f1' });
  prisma.abiDocument.findUnique.mockResolvedValue({ id: 'd1', filingId: null });
});

const noStripe = () => Object.entries(stripe).forEach(([name, fn]) => { if (name !== 'stripeConfigured') expect(fn).not.toHaveBeenCalled(); });

describe('an org whose prices are all $0', () => {
  it('sends an ISF with no card on file', async () => {
    expect((await submitFilingToCBP({ filingId: 'f1', ...ARGS })).httpStatus).toBe(200);
    expect(native.transmitIsfNative).toHaveBeenCalled();
    noStripe();
  });

  it('sends an entry with no card on file', async () => {
    const out = await sendAbiDocumentToCBP({ docId: 'd1', ...ARGS });
    expect(out).toMatchObject({ httpStatus: 200 });
    expect(native.transmitEntryNative).toHaveBeenCalled();
    noStripe();
  });

  it.each([{ filingId: 'f1' }, { abiDocumentId: 'd1' }])('records the accepted shipment %o without charging or going overdue', async (anchor) => {
    await billShipment(anchor, 'o1');
    const inserted = JSON.stringify(prisma.$queryRaw.mock.calls);
    expect(inserted).toContain('skipped');
    expect(prisma.subscription.update).not.toHaveBeenCalled();
    noStripe();
  });

  it('is asked for a card again as soon as one price is above $0', async () => {
    prisma.subscription.findUnique.mockResolvedValue({ ...FREE, isfCents: 100 });
    expect((await submitFilingToCBP({ filingId: 'f1', ...ARGS })).body).toMatchObject({ code: 'card_required' });
    expect(native.transmitIsfNative).not.toHaveBeenCalled();
  });
});
