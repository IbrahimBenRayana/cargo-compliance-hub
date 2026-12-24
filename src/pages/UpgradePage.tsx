import * as React from 'react';
import { Link, useSearchParams, useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { Check, Lock, ShieldCheck, Receipt, Loader2, ArrowRight, Star, CreditCard } from '@/components/icons';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { useSubscription, useSelectTier } from '@/hooks/useBilling';
import { useAuthStore } from '@/hooks/useAuth';
import { CardCapture } from '@/components/billing/CardCapture';
import { FREE_PLAN_TEXT } from '@/components/billing/noCharge';
import { PLAN_META, KNOWN_PLAN_IDS, PUBLIC_TIERS, TALK_TO_US_URL } from '@/lib/planMeta';
import { cn } from '@/lib/utils';

/**
 * Pick (or change) a plan tier, then add a card if one isn't already on file.
 * No subscription, no Checkout redirect: choosing a tier is instant, and an
 * existing customer upgrading NEVER re-enters their card — the saved card
 * carries over and the new per-shipment rate applies to the next shipment.
 */
export default function UpgradePage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const presetPlan = searchParams.get('plan') ?? '';

  const { data: billing, isLoading: subLoading } = useSubscription();
  const selectTier = useSelectTier();
  // Changing the plan is an owner/admin action (the server refuses others).
  const role = useAuthStore((s) => s.user?.role);
  const canManage = role === 'owner' || role === 'admin';

  const [step, setStep] = React.useState<'pick' | 'card' | 'done'>('pick');
  const [chosen, setChosen] = React.useState<string>(KNOWN_PLAN_IDS.includes(presetPlan) ? presetPlan : '');

  const hasCard = !!billing?.cardOnFile;
  const chosenMeta = chosen ? PLAN_META[chosen] : null;
  // An org on a plan we set up (ISF + Entry, Enterprise) can't switch itself.
  const managedPlan = !subLoading && !!billing?.plan && billing.plan.isPublic === false;

  async function choose(tierId: string) {
    try {
      const res = await selectTier.mutateAsync({ planId: tierId });
      setChosen(tierId);
      const name = PLAN_META[tierId]?.name ?? 'your plan';
      if (res.canFile) {
        // Card already on file (an upgrade) or a $0 tier — done, no re-entry.
        setStep('done');
        toast.success(`You're on ${name} — your saved card carries over.`);
        setTimeout(() => navigate('/'), 1600);
      } else {
        setStep('card'); // need a card before they can file
      }
    } catch (err) {
      toast.error((err as Error).message || 'Could not select that plan. Please try again.');
    }
  }

  // ── Loading, or a free account: no public prices ──────────────────────
  if (subLoading) {
    return (
      <Shell label="Your plan">
        <p role="status" className="flex items-center text-sm text-muted-foreground">
          <Loader2 className="mr-2 h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> Loading your plan…
        </p>
      </Shell>
    );
  }
  if (billing?.noCharge) {
    return (
      <Shell label="Your plan">
        <h1 className="mb-2 text-2xl font-bold text-foreground">{FREE_PLAN_TEXT.replace(/\.$/, '')}</h1>
        <p className="mb-6 text-sm text-muted-foreground">
          You're on {billing.plan?.name}, set up for your account by our team. There is nothing to choose here.
        </p>
        <Button asChild><Link to="/">Go to the dashboard</Link></Button>
      </Shell>
    );
  }

  // ── Card step ─────────────────────────────────────────────────────────
  if (step === 'card' && chosenMeta) {
    return (
      <Shell label="Add your card">
        <div className="mb-6">
          <h1 className="text-2xl font-bold text-foreground mb-1">Add a payment method</h1>
          <p className="text-sm text-muted-foreground">
            {chosenMeta.name} · {chosenMeta.priceLabel} {chosenMeta.priceFooter}. No charge now — you're billed per
            filing, only when CBP accepts it.
          </p>
        </div>
        <CardCapture
          submitLabel="Save card & start filing"
          onSaved={() => {
            setStep('done');
            toast.success('All set — you can file now.');
            setTimeout(() => navigate('/'), 1200);
          }}
        />
        <button
          type="button"
          onClick={() => setStep('pick')}
          className="mt-4 w-full text-center text-xs text-muted-foreground hover:text-foreground"
        >
          ← Choose a different plan
        </button>
      </Shell>
    );
  }

  // ── Done step ─────────────────────────────────────────────────────────
  if (step === 'done' && chosenMeta) {
    return (
      <Shell label="You're all set">
        <div className="text-center py-6">
          <div className="mx-auto mb-4 grid size-14 place-items-center rounded-full bg-gold/15">
            <Check className="h-7 w-7 text-gold" />
          </div>
          <h2 className="text-2xl font-semibold text-foreground mb-2">{chosenMeta.name} is active</h2>
          <p className="text-sm text-muted-foreground">Taking you to your dashboard…</p>
        </div>
      </Shell>
    );
  }

  // ── Tier picker ───────────────────────────────────────────────────────
  return (
    <Shell label="Choose your tier" wide>
      <h1 className="text-3xl md:text-4xl font-bold text-foreground mb-2">Pick a plan to start filing</h1>
      <p className="text-muted-foreground text-sm mb-8 max-w-xl">
        No subscription, no monthly fee. You're charged per filing, only when CBP accepts it
        {hasCard ? ' — your saved card carries over.' : '.'}
      </p>
      {managedPlan && (
        <p className="text-sm font-medium text-foreground mb-8 -mt-4">
          You're on {billing?.plan?.name}, set up for your account by our team. Talk to us to change it.
        </p>
      )}
      {!canManage && (
        <p className="text-sm font-medium text-foreground mb-8 -mt-4">
          Only owners and admins can change the plan. Ask one of them to switch.
        </p>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {PUBLIC_TIERS.map((tier) => {
          const isCurrent = !subLoading && billing?.plan?.id === tier.id;
          const busy = selectTier.isPending;
          return (
            <div
              key={tier.id}
              className={cn(
                'relative flex flex-col rounded-2xl border bg-muted/30 p-6',
                tier.featured ? 'border-gold/60 ring-1 ring-gold/30' : 'border-border/60',
              )}
            >
              {tier.featured && (
                <span className="absolute -top-3 left-1/2 -translate-x-1/2 inline-flex items-center gap-1 rounded-full bg-gold px-3 py-1 text-[11px] font-bold uppercase tracking-wide text-yellow-950">
                  <Star className="h-3 w-3" /> Most popular
                </span>
              )}
              <h2 className="text-lg font-semibold text-foreground">{tier.name}</h2>
              <p className="text-xs text-muted-foreground mb-4 min-h-[2rem]">{tier.blurb}</p>
              <div className="mb-4">
                <span className="text-4xl font-bold text-foreground">{tier.priceLabel}</span>
                <p className="text-xs text-muted-foreground mt-1">{tier.priceFooter}</p>
              </div>
              <ul className="space-y-2 mb-6 flex-1">
                {tier.features.map((feature) => (
                  <li key={feature} className="flex items-start gap-2">
                    <Check className="h-3.5 w-3.5 text-gold shrink-0 mt-0.5" weight="bold" />
                    <span className="text-xs text-foreground/85 leading-relaxed">{feature}</span>
                  </li>
                ))}
              </ul>
              <Button
                className={cn('w-full font-semibold', tier.featured ? 'bg-gold text-yellow-950 hover:bg-gold/90' : '')}
                variant={tier.featured ? 'default' : 'outline'}
                onClick={() => choose(tier.id)}
                disabled={busy || isCurrent || !canManage || managedPlan}
              >
                {busy ? (
                  <Loader2 className="h-4 w-4 animate-spin mr-2" />
                ) : isCurrent ? null : hasCard ? (
                  <ArrowRight className="h-4 w-4 mr-2" />
                ) : (
                  <CreditCard className="h-4 w-4 mr-2" />
                )}
                {isCurrent ? 'Current plan' : hasCard ? `Switch to ${tier.name}` : `Choose ${tier.name}`}
              </Button>
            </div>
          );
        })}
        <div className="relative flex flex-col rounded-2xl border border-border/60 bg-muted/30 p-6">
          <h2 className="text-lg font-semibold text-foreground">Entries &amp; volume</h2>
          <p className="text-xs text-muted-foreground mb-4 min-h-[2rem]">
            Customs entries, or filing ISFs for your customers.
          </p>
          <div className="mb-4">
            <span className="text-4xl font-bold text-foreground">Talk to us</span>
            <p className="text-xs text-muted-foreground mt-1">priced for your account</p>
          </div>
          <ul className="space-y-2 mb-6 flex-1">
            {['ABI Entry Summary (7501) & Cargo Release (3461)', 'Volume pricing for NVOCCs and forwarders', 'Monthly invoice by ACH'].map((feature) => (
              <li key={feature} className="flex items-start gap-2">
                <Check className="h-3.5 w-3.5 text-gold shrink-0 mt-0.5" weight="bold" />
                <span className="text-xs text-foreground/85 leading-relaxed">{feature}</span>
              </li>
            ))}
          </ul>
          <Button variant="outline" className="w-full font-semibold" asChild>
            <a href={TALK_TO_US_URL} target="_blank" rel="noreferrer">
              <ArrowRight className="h-4 w-4 mr-2" /> Talk to us
            </a>
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-4 mt-8 pt-6 border-t border-border/60">
        <Badge icon={Lock}>TLS encrypted</Badge>
        <Badge icon={ShieldCheck}>Powered by Stripe</Badge>
        <Badge icon={Receipt}>No subscription · billed per accepted filing</Badge>
      </div>
    </Shell>
  );
}

function Shell({ label, children, wide }: { label: string; children: React.ReactNode; wide?: boolean }) {
  return (
    <div className="min-h-screen bg-mesh flex items-center justify-center p-6">
      <motion.div
        initial={{ opacity: 0, y: 24 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
        className={cn('glass rounded-2xl p-8 md:p-12 w-full shadow-xl', wide ? 'max-w-5xl' : 'max-w-lg')}
      >
        <p className="text-xs font-bold uppercase tracking-[0.2em] text-gradient-gold mb-6">{label}</p>
        {children}
      </motion.div>
    </div>
  );
}

function Badge({ icon: Icon, children }: { icon: React.ElementType; children: React.ReactNode }) {
  return (
    <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
      <Icon className="h-3.5 w-3.5" />
      {children}
    </span>
  );
}
