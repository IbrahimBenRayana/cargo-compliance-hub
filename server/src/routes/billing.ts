import { Router, Response, raw } from 'express';
import { z } from 'zod';
import type { Request } from 'express';
import Stripe from 'stripe';
import { Prisma } from '@prisma/client';
import { prisma } from '../config/database.js';
import { authMiddleware, AuthRequest, requireRole } from '../middleware/auth.js';
import { requireVerifiedEmail } from '../middleware/requireVerifiedEmail.js';
import { requireMfaEnrolled } from '../middleware/requireMfaEnrolled.js';
import {
  getStripe,
  stripeConfigured,
  createStripeCustomer,
  createSetupIntent,
  setDefaultPaymentMethod,
  type SavedPaymentMethod,
} from '../services/stripe.js';
import { syncInvoiceStatus, previewMonth } from '../services/invoicing.js';
import { getOrgEntitlements } from '../services/entitlements.js';
import type { OrgPricing } from '../services/pricing.js';
import { retryOrgCharges } from '../services/shipmentBilling.js';
import { notify } from '../services/notifications.js';
import { changesBetween } from '../services/history/changes.js';
import { actorOf, record, systemActor, type HistoryActor } from '../services/history/record.js';
import { env } from '../config/env.js';
import logger from '../config/logger.js';

const router = Router();

// ════════════════════════════════════════════════════════════════════════
// Billing model: card-on-file + immediate per-shipment charge.
// The org keeps a Stripe Customer with a default payment method (saved via a
// SetupIntent — no charge). Each shipment CBP ACCEPTS is charged immediately
// (services/shipmentBilling.ts), priced by what was filed from the org's own
// prices (services/pricing.ts). There are NO Stripe subscriptions.
// ════════════════════════════════════════════════════════════════════════

// ─── Webhook (MUST be before authMiddleware and before any body-parsing) ───
// index.ts mounts express.raw() at this path before express.json(), and we also
// apply raw() here, so the body is a Buffer for Stripe signature verification.
router.post(
  '/webhook',
  raw({ type: 'application/json' }),
  async (req: Request, res: Response): Promise<void> => {
    if (!stripeConfigured() || !env.STRIPE_WEBHOOK_SECRET) {
      res.status(503).json({ error: 'Billing not configured' });
      return;
    }
    const signature = req.headers['stripe-signature'];
    if (!signature || Array.isArray(signature)) {
      res.status(400).json({ error: 'Missing stripe-signature' });
      return;
    }
    let event: Stripe.Event;
    try {
      event = getStripe().webhooks.constructEvent(req.body as Buffer, signature, env.STRIPE_WEBHOOK_SECRET);
    } catch (err) {
      logger.warn({ err }, 'Stripe webhook signature verification failed');
      res.status(400).json({ error: 'Invalid signature' });
      return;
    }

    try {
      await handleStripeEvent(event);
      res.json({ received: true });
    } catch (err) {
      logger.error({ err, eventType: event.type }, 'Stripe webhook handler error');
      res.status(500).json({ error: 'Internal error' }); // 500 → Stripe retries
    }
  },
);

// ─── Event dispatch with an idempotency ledger ─────────────────────────────
// Stripe delivers at-least-once. We INSERT event.id; an empty result means we
// already processed it. processedAt is set only after the handler finishes (and
// nulled on failure), so Stripe's retry of a failed event re-claims the row
// instead of being skipped as a duplicate. The 2-minute gap keeps a retry from
// re-claiming an event whose first delivery is still being handled.
export async function handleStripeEvent(event: Stripe.Event): Promise<void> {
  const inserted = await prisma.$queryRaw<Array<{ event_id: string }>>`
    INSERT INTO "stripe_webhook_events" ("event_id", "type", "received_at")
    VALUES (${event.id}, ${event.type}, NOW())
    ON CONFLICT ("event_id") DO UPDATE SET "received_at" = NOW()
      WHERE "stripe_webhook_events"."processed_at" IS NULL
        AND "stripe_webhook_events"."received_at" < NOW() - INTERVAL '2 minutes'
    RETURNING "event_id"
  `;
  if (inserted.length === 0) {
    logger.info({ eventId: event.id, type: event.type }, 'Stripe webhook: duplicate event, ignoring');
    return;
  }

  try {
    switch (event.type) {
      case 'setup_intent.succeeded':
        await onSetupIntentSucceeded(event.data.object as Stripe.SetupIntent);
        break;
      case 'payment_intent.succeeded':
        await onPaymentIntentSucceeded(event.data.object as Stripe.PaymentIntent);
        break;
      case 'payment_intent.payment_failed':
        await onPaymentIntentFailed(event.data.object as Stripe.PaymentIntent);
        break;
      case 'charge.refunded':
        await onChargeRefunded(event.data.object as Stripe.Charge);
        break;
      // Monthly invoices for invoiced accounts: mirror their status.
      case 'invoice.finalized':
      case 'invoice.paid':
      case 'invoice.voided':
      case 'invoice.marked_uncollectible':
        await syncInvoiceStatus((event.data.object as Stripe.Invoice).id!, (event.data.object as Stripe.Invoice).status);
        break;
      // A draft deleted in the dashboard: free the month so it can be redone.
      case 'invoice.deleted':
        await syncInvoiceStatus((event.data.object as Stripe.Invoice).id!, 'deleted');
        break;
      case 'invoice.payment_failed':
        await onInvoicePaymentFailed(event.data.object as Stripe.Invoice);
        break;
      default:
        logger.debug({ type: event.type }, 'Unhandled Stripe event');
    }
  } catch (err) {
    await prisma.stripeWebhookEvent
      .update({ where: { eventId: event.id }, data: { processedAt: null } })
      .catch(() => { /* primary error matters more */ });
    throw err;
  }

  await prisma.stripeWebhookEvent.update({
    where: { eventId: event.id },
    data: { processedAt: new Date() },
  });
}

/**
 * Record a newly saved payment method on the org. A card becomes the card we
 * charge per shipment (and unsettled charges are retried on it); a US bank
 * account becomes the ACH account monthly invoices debit.
 */
async function recordPaymentMethod(by: HistoryActor, pm: SavedPaymentMethod): Promise<void> {
  const { orgId } = by;
  const card = pm.type !== 'us_bank_account';
  await prisma.$transaction(async (tx) => {
    const [before] = await tx.$queryRaw<Array<{ saved: string | null }>>`SELECT ${Prisma.raw(card ? 'default_payment_method_id' : 'ach_payment_method_id')} AS saved FROM subscriptions WHERE org_id = ${orgId}::uuid FOR UPDATE`;
    const { id } = await tx.subscription.update({
      where: { orgId },
      data: pm.type === 'us_bank_account'
        ? { achPaymentMethodId: pm.paymentMethodId, achBankName: pm.bankName, achLast4: pm.last4 }
        : { defaultPaymentMethodId: pm.paymentMethodId, cardBrand: pm.brand, cardLast4: pm.last4, cardExpMonth: pm.expMonth, cardExpYear: pm.expYear, status: 'card_on_file' },
    });
    // Stripe tells us of the same one that the page told us of.
    if (before?.saved === pm.paymentMethodId) return;
    await record(tx, by, {
      action: card ? 'billing.card_saved' : 'billing.bank_account_saved', entityType: 'subscription', entityId: id,
      details: pm.type === 'us_bank_account' ? { bankName: pm.bankName, last4: pm.last4 } : { brand: pm.brand, last4: pm.last4 },
    });
  });
  if (!card) return;
  // Now that a card is on file, settle anything that previously failed.
  await retryOrgCharges(orgId, { cardChanged: true });
}

/** Backup for POST /billing/card — a confirmed SetupIntent saved a card or a
 *  bank account (micro-deposit verification completes here, days later). */
async function onSetupIntentSucceeded(si: Stripe.SetupIntent): Promise<void> {
  const customerId = typeof si.customer === 'string' ? si.customer : si.customer?.id;
  const pmId = typeof si.payment_method === 'string' ? si.payment_method : si.payment_method?.id;
  if (!customerId || !pmId) return;
  const sub = await prisma.subscription.findFirst({ where: { stripeCustomerId: customerId } });
  if (!sub) return;
  // Already recorded by the direct endpoint.
  if (sub.defaultPaymentMethodId === pmId || sub.achPaymentMethodId === pmId) return;
  const pm = await setDefaultPaymentMethod(customerId, pmId);
  await recordPaymentMethod(systemActor(sub.orgId), pm);
  logger.info({ orgId: sub.orgId, type: pm.type }, '✓ Payment method saved (via setup_intent webhook)');
}

/** A monthly invoice's ACH debit failed: mirror it and tell owners/admins. */
async function onInvoicePaymentFailed(inv: Stripe.Invoice): Promise<void> {
  if (!inv.id) return;
  await syncInvoiceStatus(inv.id, inv.status);
  const orgId = inv.metadata?.orgId;
  if (!orgId) return;
  await notify({
    kind: 'billing_payment_failed',
    audience: { orgId, roles: ['ADMIN', 'OWNER'] },
    title: 'Invoice payment failed',
    message: 'The bank debit for your monthly MyCargoLens invoice did not go through. Check your bank account in Settings → Billing.',
    linkUrl: '/settings?tab=billing',
    metadata: { invoiceId: inv.id },
    dedupeKey: `invoice_failed_${inv.id}`,
  }).catch(() => {});
}

/** Mark the matching ShipmentCharge paid (backup for the synchronous path). */
async function onPaymentIntentSucceeded(pi: Stripe.PaymentIntent): Promise<void> {
  const chargeId = pi.metadata?.chargeId;
  const charge = chargeId
    ? await prisma.shipmentCharge.findUnique({ where: { id: chargeId } })
    : await prisma.shipmentCharge.findFirst({ where: { stripePaymentIntentId: pi.id } });
  // Only an unsettled row moves to paid (a replayed event must not undo a refund).
  if (!charge || !UNSETTLED.includes(charge.status)) return;
  await prisma.shipmentCharge.update({
    where: { id: charge.id },
    data: { status: 'paid', stripePaymentIntentId: pi.id, lastError: null },
  });
}

const UNSETTLED = ['processing', 'pending', 'failed', 'requires_action'];

/** A charge failed — mark it, flag the org delinquent, and alert owners/admins.
 *  Only for an unsettled charge whose CURRENT attempt this is: a late failure
 *  of an older attempt must not undo a later success (or leave the org
 *  delinquent with nothing left to retry). */
async function onPaymentIntentFailed(pi: Stripe.PaymentIntent): Promise<void> {
  const chargeId = pi.metadata?.chargeId;
  const charge = chargeId
    ? await prisma.shipmentCharge.findUnique({ where: { id: chargeId } })
    : await prisma.shipmentCharge.findFirst({ where: { stripePaymentIntentId: pi.id } });
  if (!charge || !UNSETTLED.includes(charge.status)) return;
  if (charge.stripePaymentIntentId && charge.stripePaymentIntentId !== pi.id) return;
  await prisma.shipmentCharge.update({
    where: { id: charge.id },
    data: { status: 'failed', stripePaymentIntentId: pi.id, lastError: pi.last_payment_error?.message?.slice(0, 500) ?? 'Payment failed' },
  });
  const targetOrg = charge.orgId;
  await prisma.subscription
    .updateMany({ where: { orgId: targetOrg }, data: { status: 'delinquent' } })
    .catch(() => {});
  await notify({
    kind: 'billing_payment_failed',
    audience: { orgId: targetOrg, roles: ['ADMIN', 'OWNER'] },
    title: 'Payment Failed',
    message: 'A per-shipment charge could not be completed. Update your card to keep filing.',
    linkUrl: '/settings?tab=billing',
    metadata: { paymentIntentId: pi.id },
    dedupeKey: `billing_failed_${pi.id}`,
  }).catch(() => {});
}

/** A charge was refunded in Stripe — reflect it on the ShipmentCharge. */
async function onChargeRefunded(charge: Stripe.Charge): Promise<void> {
  const piId = typeof charge.payment_intent === 'string' ? charge.payment_intent : charge.payment_intent?.id;
  if (!piId) return;
  await prisma.shipmentCharge.updateMany({
    where: { stripePaymentIntentId: piId },
    data: { status: 'refunded' },
  });
}

// ─── Authenticated endpoints ───────────────────────────────────────────────
router.use(authMiddleware);

// GET /api/v1/billing/config → publishable key for Stripe Elements.
router.get('/config', (_req: AuthRequest, res: Response): void => {
  res.json({ publishableKey: env.STRIPE_PUBLISHABLE_KEY, configured: stripeConfigured() });
});

// POST /api/v1/billing/select-tier  { planId }
// Choose the self-serve plan. No charge, no card re-entry. Prices follow what
// is filed, not the plan, so switching can't change what a shipment costs.
// Self-serve plans only, and an org on a plan we assigned (ISF + Entry,
// Enterprise) can't switch itself off it: that would drop its entries.
router.post('/select-tier', requireRole('owner', 'admin'), async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = z.object({ planId: z.string().min(1) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  const plan = await prisma.plan.findUnique({ where: { id: parsed.data.planId } });
  if (!plan || !plan.isActive) {
    res.status(404).json({ error: 'Plan not found' });
    return;
  }
  if (!plan.isPublic) {
    res.status(400).json({ error: 'This plan is not self-serve. Contact sales.' });
    return;
  }
  const orgId = req.user!.orgId;
  const existing = await prisma.subscription.findUnique({ where: { orgId }, include: { plan: true } });
  if (existing?.plan && !existing.plan.isPublic && existing.status !== 'canceled' && existing.planId !== plan.id) {
    res.status(409).json({ error: 'Your plan is managed by MyCargoLens. Contact us to change it.', code: 'plan_managed' });
    return;
  }
  const hasCard = !!existing?.defaultPaymentMethodId;
  // Preserve a delinquency; otherwise card-on-file if a card exists, else incomplete.
  const status = existing?.status === 'delinquent' ? 'delinquent' : hasCard ? 'card_on_file' : 'incomplete';
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM organizations WHERE id = ${orgId}::uuid FOR UPDATE`;
    const before = await tx.subscription.findUnique({ where: { orgId }, select: { planId: true } });
    const saved = await tx.subscription.upsert({
      where: { orgId },
      update: { planId: plan.id, status },
      create: { orgId, planId: plan.id, status: 'incomplete' },
    });
    const changes = changesBetween({ planId: before?.planId }, { planId: plan.id });
    if (changes.list.length > 0) await record(tx, actorOf(req), { action: 'billing.tier_selected', entityType: 'subscription', entityId: saved.id, changes });
  });
  const ent = await getOrgEntitlements(orgId);
  res.json({ planId: plan.id, canFile: ent.canFile, cardOnFile: ent.cardOnFile });
});

// POST /api/v1/billing/setup-intent  { method?: 'card' | 'us_bank_account' } → { clientSecret }
// Starts saving a card, or (invoiced accounts only) a US bank account for ACH
// Direct Debit of the monthly invoice. Requires a plan (so we have a billing row).
router.post('/setup-intent', requireRole('owner', 'admin'), requireVerifiedEmail, requireMfaEnrolled, async (req: AuthRequest, res: Response): Promise<void> => {
  if (!stripeConfigured()) {
    res.status(503).json({ error: 'Billing not configured. Contact support.' });
    return;
  }
  const parsed = z.object({ method: z.enum(['card', 'us_bank_account']).default('card') }).safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  const orgId = req.user!.orgId;
  const sub = await prisma.subscription.findUnique({ where: { orgId } });
  if (!sub) {
    res.status(400).json({ error: 'Choose a plan before adding a card.', code: 'tier_required' });
    return;
  }
  if (parsed.data.method === 'us_bank_account' && sub.billingMode !== 'invoiced') {
    res.status(400).json({ error: 'Bank accounts are for invoiced accounts. Contact us to set one up.', code: 'not_invoiced' });
    return;
  }
  let customerId = sub.stripeCustomerId;
  if (!customerId) {
    customerId = await createStripeCustomer({ orgId, email: req.user!.email });
    await prisma.subscription.update({ where: { orgId }, data: { stripeCustomerId: customerId } });
  }
  const { clientSecret } = await createSetupIntent(customerId, parsed.data.method);
  res.json({ clientSecret });
});

// POST /api/v1/billing/card  { setupIntentId }
// Confirm a saved payment method. A card: set it as the default, store the
// display summary, and reattempt any unsettled charges (clearing delinquency on
// success). A bank account: store it as the ACH account for monthly invoices.
router.post('/card', requireRole('owner', 'admin'), requireVerifiedEmail, requireMfaEnrolled, async (req: AuthRequest, res: Response): Promise<void> => {
  if (!stripeConfigured()) {
    res.status(503).json({ error: 'Billing not configured' });
    return;
  }
  const parsed = z.object({ setupIntentId: z.string().min(1) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  const orgId = req.user!.orgId;
  const sub = await prisma.subscription.findUnique({ where: { orgId } });
  if (!sub?.stripeCustomerId) {
    res.status(400).json({ error: 'No billing account — choose a plan first.' });
    return;
  }
  const si = await getStripe().setupIntents.retrieve(parsed.data.setupIntentId);
  const pmId = typeof si.payment_method === 'string' ? si.payment_method : si.payment_method?.id;
  const siCustomer = typeof si.customer === 'string' ? si.customer : si.customer?.id;
  if (siCustomer !== sub.stripeCustomerId) {
    res.status(400).json({ error: 'Card was not confirmed. Please try again.' });
    return;
  }
  // A bank account verified by micro-deposits finishes days later; the
  // setup_intent.succeeded webhook records it then.
  if (si.status === 'requires_action' && si.next_action?.type === 'verify_with_microdeposits') {
    res.status(202).json({ pending: true, message: "Stripe is sending two small deposits to your account. Confirm them from Stripe's email and we'll save the account." });
    return;
  }
  if (si.status !== 'succeeded' || !pmId) {
    res.status(400).json({ error: 'Card was not confirmed. Please try again.' });
    return;
  }
  const pm = await setDefaultPaymentMethod(sub.stripeCustomerId, pmId);
  await recordPaymentMethod(actorOf(req), pm);
  const ent = await getOrgEntitlements(orgId);
  res.json({ card: pm.type === 'card' ? pm : null, bankAccount: pm.type === 'us_bank_account' ? pm : null, canFile: ent.canFile });
});

/**
 * A free account: charged per filing, with all three prices set to $0. Unset
 * entry prices don't count, because staff may still set one.
 */
const allPricesZero = (p: OrgPricing) => p.isfCents === 0 && p.entryLinkedCents === 0 && p.entryOnlyCents === 0;

// GET /api/v1/billing/subscription → { plan, capabilities, card, canFile, usage }
// Every role reads this: the capability gate depends on it. Card, price and
// invoice detail is for owners and admins; operators and viewers get what the
// gates need (plan, capabilities, whether a card is on file, filing holds).
router.get('/subscription', async (req: AuthRequest, res: Response): Promise<void> => {
  const orgId = req.user!.orgId;
  const seesDetail = req.user!.role === 'owner' || req.user!.role === 'admin';
  const sub = await prisma.subscription.findUnique({ where: { orgId }, include: { plan: true } });
  const ent = await getOrgEntitlements(orgId);
  const plan = ent.hasActiveTier ? sub?.plan ?? null : null;

  // Usage = shipments charged this calendar month (UTC) + the running total.
  const now = new Date();
  const periodStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const periodEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  const agg = await prisma.shipmentCharge.aggregate({
    where: { orgId, status: 'paid', billedAt: { gte: periodStart, lt: periodEnd } },
    _count: { _all: true },
    _sum: { amountCents: true },
  });
  // Invoiced accounts: this month so far, rated as the monthly invoice will be.
  const invoiced = seesDetail && ent.billingMode === 'invoiced' && sub ? await previewMonth(orgId, periodStart) : null;

  res.json({
    plan: plan
      ? {
          id: plan.id,
          name: plan.name,
          description: plan.description,
          perFilingCents: seesDetail ? ent.perFilingCents : null,
          isPublic: plan.isPublic,
          capabilities: plan.capabilities,
          features: plan.features,
        }
      : null,
    capabilities: ent.capabilities,
    // This org's prices by what was filed (cents; entry prices null = not offered).
    pricing: seesDetail && ent.hasActiveTier ? ent.pricing : null,
    // Every role gets this one: it says "free", never a price.
    noCharge: ent.hasActiveTier && ent.billingMode === 'card' && allPricesZero(ent.pricing),
    canFile: ent.canFile,
    status: ent.status,
    delinquent: ent.delinquent,
    cardOnFile: ent.cardOnFile,
    card: seesDetail && ent.cardOnFile
      ? { brand: sub?.cardBrand, last4: sub?.cardLast4, expMonth: sub?.cardExpMonth, expYear: sub?.cardExpYear }
      : null,
    billingMode: ent.billingMode,
    billingHold: ent.billingHold,
    // Invoiced accounts: the terms, the ACH account, and this month so far.
    invoicing: invoiced
      ? {
          monthlyMinimumCents: invoiced.terms.minimumCents,
          includedIsfs: invoiced.terms.includedIsfs,
          isfBands: invoiced.terms.isfBands,
          bankAccount: sub?.achLast4 ? { bankName: sub.achBankName, last4: sub.achLast4 } : null,
          monthToDate: { isfs: invoiced.isfCount, shipments: invoiced.rows.length, estimatedCents: invoiced.totalCents, lines: invoiced.lines },
        }
      : null,
    usage: {
      periodStart,
      periodEnd,
      filingsBilled: agg._count._all,
      amountCents: seesDetail ? agg._sum.amountCents ?? 0 : null,
    },
  });
});

// POST /api/v1/billing/portal-session → { url }  (manage card / receipts in Stripe)
router.post('/portal-session', requireRole('owner', 'admin'), async (req: AuthRequest, res: Response): Promise<void> => {
  if (!stripeConfigured()) {
    res.status(503).json({ error: 'Billing not configured' });
    return;
  }
  const orgId = req.user!.orgId;
  const sub = await prisma.subscription.findUnique({ where: { orgId } });
  if (!sub?.stripeCustomerId) {
    res.status(404).json({ error: 'No billing account found' });
    return;
  }
  const baseUrl = env.FRONTEND_URL || 'https://mycargolens.com';
  const session = await getStripe().billingPortal.sessions.create({
    customer: sub.stripeCustomerId,
    return_url: `${baseUrl}/settings?tab=billing`,
  });
  res.json({ url: session.url });
});

export default router;
