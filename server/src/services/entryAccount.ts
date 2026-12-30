/** What in an organization's account keeps it from sending an entry, or the release before one. Null when nothing does. */
import { getOrgEntitlements } from './entitlements.js';

export async function entryAccountRefusal(orgId: string): Promise<{ httpStatus: number; body: Record<string, unknown> } | null> {
  const ent = await getOrgEntitlements(orgId);
  if (!ent.canFile) {
    return {
      httpStatus: 402,
      body: ent.billingHold
        ? { error: 'Your account is on hold for an overdue invoice. Contact us to keep filing.', code: 'billing_hold' }
        : ent.delinquent
        ? { error: 'A previous charge failed — update your card to keep filing.', code: 'payment_required', upgradeUrl: '/settings?tab=billing' }
        : { error: 'Add a payment method to submit entries.', code: 'card_required', upgradeUrl: '/settings?tab=billing' },
    };
  }
  // Entries have no public price (pricing v2): each org's entry prices are set
  // by MyCargoLens. Until they are, an accepted entry would go unbilled.
  if (!ent.entryPricingSet) {
    return {
      httpStatus: 402,
      body: { error: 'Entry pricing has not been set up for your account yet. Contact us to start filing entries.', code: 'entry_pricing_required' },
    };
  }
  return null;
}
