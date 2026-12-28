import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Separator } from '@/components/ui/separator';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { settingsApi, organizationApi } from '@/api/client';
import { useAuthStore } from '@/hooks/useAuth';
import { toast } from 'sonner';
import { LogoMark } from '@/components/LogoMark';
import { useNoCharge } from '@/components/billing/noCharge';
import { OnboardingPaymentStep } from '@/components/billing/OnboardingPaymentStep';
import { cn } from '@/lib/utils';
import {
  Building2, FileText, ArrowRight, CreditCard,
  CheckCircle2, Loader2, Globe, ChevronRight,
} from '@/components/icons';

// ─── Step definitions ─────────────────────────────────────
const STEPS = [
  { id: 'company', label: 'Company Profile', icon: Building2 },
  { id: 'payment', label: 'Payment', icon: CreditCard },
  { id: 'next', label: 'Get Started', icon: FileText },
] as const;
type StepId = (typeof STEPS)[number]['id'];

export default function OnboardingPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const setUser = useAuthStore((s) => s.setUser);
  const user = useAuthStore((s) => s.user);

  const [step, setStep] = useState<StepId>('company');
  // A free plan has nothing to pay, so it gets no payment step.
  const { noCharge, isLoading: planLoading } = useNoCharge();
  const steps = STEPS.filter((s) => s.id !== 'payment' || (!planLoading && !noCharge));
  const stepIndex = steps.findIndex((s) => s.id === step);

  // Only owners and admins can save this page or finish it. Anyone else who
  // lands here before it is done goes straight to the app.
  const canSetUp = user?.role === 'owner' || user?.role === 'admin';
  useEffect(() => {
    if (!user || canSetUp) return;
    if (user.organization.onboardingCompleted) navigate('/', { replace: true });
    else setUser({ ...user, organization: { ...user.organization, onboardingCompleted: true } });
  }, [user, canSetUp, setUser, navigate]);

  // ─── Step 1: Company Profile ────────────────────────────
  const [companyName, setCompanyName] = useState(user?.organization?.name || '');
  const [iorNumber, setIorNumber] = useState('');
  const [einNumber, setEinNumber] = useState('');
  const [phone, setPhone] = useState('');
  const [website, setWebsite] = useState('');

  // ─── Mutations ──────────────────────────────────────────
  const updateOrg = useMutation({
    mutationFn: (data: Record<string, any>) => settingsApi.updateOrganization(data),
  });

  const completeOnboarding = useMutation({
    mutationFn: () => organizationApi.completeOnboarding(),
    onSuccess: () => {
      // Update local user state
      if (user) {
        setUser({
          ...user,
          organization: { ...user.organization, onboardingCompleted: true },
        });
      }
      queryClient.invalidateQueries({ queryKey: ['currentUser'] });
    },
  });

  // ─── Navigation ─────────────────────────────────────────
  const saveCompany = async () => {
    try {
      await updateOrg.mutateAsync({
        name: companyName.trim() || undefined,
        iorNumber: iorNumber.trim() || undefined,
        einNumber: einNumber.trim() || undefined,
        phone: phone.trim() || undefined,
        website: website.trim() || undefined,
      });
      toast.success('Company profile saved');
    } catch {
      toast.error('Failed to save company profile');
      return;
    }
    setStep(noCharge ? 'next' : 'payment');
  };

  // Leave only once the server has it: leaving earlier would bounce the user
  // back here from the next page.
  const finish = async (destination: string) => {
    try {
      await completeOnboarding.mutateAsync();
    } catch {
      toast.error('Failed to complete onboarding');
      return;
    }
    navigate(destination, { replace: true });
  };

  // The number is sent to CBP with an entry, which needs all 10 digits.
  const phoneTooShort = phone.trim() !== '' && phone.replace(/\D/g, '').length < 10;
  const isNextDisabled =
    !companyName.trim() || phoneTooShort || planLoading || updateOrg.isPending || completeOnboarding.isPending;

  if (user && !canSetUp) return null;

  // ─── Render ─────────────────────────────────────────────
  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-50 via-white to-slate-50 dark:from-slate-950 dark:via-slate-950 dark:to-slate-950">
      {/* Top bar */}
      <div className="border-b border-slate-200/80 dark:border-slate-800 bg-white/80 dark:bg-slate-950/70 backdrop-blur-sm">
        <div className="max-w-3xl mx-auto px-6 py-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <LogoMark size={34} className="text-[hsl(222_47%_22%)] dark:text-[hsl(222_30%_64%)]" />
            <span className="text-lg font-bold tracking-tight text-slate-900 dark:text-slate-50">MyCargoLens</span>
          </div>
          <Badge variant="secondary" className="text-[10px] uppercase tracking-[0.1em] font-semibold">Setup</Badge>
        </div>
      </div>

      <div className="max-w-3xl mx-auto px-6 py-10">
        {/* Step indicator */}
        <div className="flex items-center justify-center gap-1 mb-10">
          {steps.map((s, i) => {
            const Icon = s.icon;
            const isActive = i === stepIndex;
            const isCompleted = i < stepIndex;
            return (
              <div key={s.id} className="flex items-center">
                <div className={cn(
                  'flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-semibold transition-all duration-300',
                  isActive && 'bg-primary text-primary-foreground shadow-sm ring-1 ring-primary/20 dark:ring-amber-400/30',
                  isCompleted && 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-400 ring-1 ring-emerald-200/60 dark:ring-emerald-500/20',
                  !isActive && !isCompleted && 'bg-slate-100 text-slate-400 dark:bg-slate-900 dark:text-slate-500',
                )}>
                  {isCompleted ? (
                    <CheckCircle2 className="h-3.5 w-3.5" />
                  ) : (
                    <Icon className="h-3.5 w-3.5" />
                  )}
                  <span className="hidden sm:inline">{s.label}</span>
                </div>
                {i < steps.length - 1 && (
                  <ChevronRight className={cn(
                    'h-4 w-4 mx-1',
                    isCompleted ? 'text-emerald-400 dark:text-emerald-500' : 'text-slate-300 dark:text-slate-700',
                  )} />
                )}
              </div>
            );
          })}
        </div>

        {/* ─── Step 0: Company Profile ────────────────────── */}
        {step === 'company' && (
          <Card className="animate-fade-in-up border border-slate-200 dark:border-slate-800 shadow-sm dark:bg-slate-900/40">
            <CardHeader className="pb-4">
              <div className="flex items-center gap-3 mb-1">
                <div className="h-10 w-10 rounded-xl bg-gradient-to-br from-amber-300 to-amber-500 ring-1 ring-amber-300/60 dark:ring-amber-400/40 shadow-[0_8px_20px_-10px_rgba(245,158,11,0.5)] flex items-center justify-center">
                  <Building2 className="h-5 w-5 text-amber-950" />
                </div>
                <div>
                  <CardTitle className="text-xl">Welcome! Let's set up your company</CardTitle>
                  <CardDescription>This helps pre-fill your ISF filings with importer information</CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-5">
              <div className="space-y-2">
                <Label htmlFor="companyName" className="font-semibold">Company Name *</Label>
                <Input
                  id="companyName"
                  value={companyName}
                  onChange={(e) => setCompanyName(e.target.value)}
                  placeholder="e.g. Acme Import Solutions Inc."
                  className="h-11"
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="ior" className="font-semibold">Importer of Record (IOR) Number</Label>
                  <Input
                    id="ior"
                    value={iorNumber}
                    onChange={(e) => setIorNumber(e.target.value)}
                    placeholder="e.g. 12-3456789"
                  />
                  <p className="text-xs text-muted-foreground">CBP-assigned IRS/EIN number</p>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="ein" className="font-semibold">EIN Number</Label>
                  <Input
                    id="ein"
                    value={einNumber}
                    onChange={(e) => setEinNumber(e.target.value)}
                    placeholder="e.g. 12-3456789"
                  />
                  <p className="text-xs text-muted-foreground">Employer Identification Number</p>
                </div>
              </div>

              <Separator />

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="phone">Phone</Label>
                  <Input
                    id="phone"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    type="tel"
                    maxLength={30}
                    placeholder="+1 (555) 123-4567"
                    aria-invalid={phoneTooShort ? true : undefined}
                    aria-describedby="phone-hint"
                  />
                  <p id="phone-hint" className={cn('text-xs', phoneTooShort ? 'text-urgent' : 'text-muted-foreground')}>
                    {phoneTooShort ? 'Enter a 10-digit phone number, with the area code.' : 'CBP asks for it when you file an entry'}
                  </p>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="website">Website</Label>
                  <Input
                    id="website"
                    value={website}
                    onChange={(e) => setWebsite(e.target.value)}
                    maxLength={255}
                    placeholder="https://example.com"
                  />
                </div>
              </div>
            </CardContent>
          </Card>
        )}

        {/* ─── Step 1: Payment (optional) ─────────────────── */}
        {step === 'payment' && (
          <Card className="animate-fade-in-up border border-slate-200 dark:border-slate-800 shadow-sm dark:bg-slate-900/40">
            <CardHeader className="pb-4">
              <div className="flex items-center gap-3 mb-1">
                <div className="h-10 w-10 rounded-xl bg-gradient-to-br from-amber-300 to-amber-500 ring-1 ring-amber-300/60 dark:ring-amber-400/40 shadow-[0_8px_20px_-10px_rgba(245,158,11,0.5)] flex items-center justify-center">
                  <CreditCard className="h-5 w-5 text-amber-950" />
                </div>
                <div>
                  <CardTitle className="text-xl">Add a payment method</CardTitle>
                  <CardDescription>Add a card so you're ready to file, or skip and add it later.</CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <OnboardingPaymentStep onDone={() => setStep('next')} />
            </CardContent>
          </Card>
        )}

        {/* ─── Step 2: Get Started ────────────────────────── */}
        {step === 'next' && (
          <Card className="animate-fade-in-up border border-slate-200 dark:border-slate-800 shadow-sm dark:bg-slate-900/40">
            <CardHeader className="pb-4">
              <div className="flex items-center gap-3 mb-1">
                <div className="h-10 w-10 rounded-xl bg-gradient-to-br from-amber-300 to-amber-500 ring-1 ring-amber-300/60 dark:ring-amber-400/40 shadow-[0_8px_20px_-10px_rgba(245,158,11,0.5)] flex items-center justify-center">
                  <FileText className="h-5 w-5 text-amber-950" />
                </div>
                <div>
                  <CardTitle className="text-xl">You're almost ready!</CardTitle>
                  <CardDescription>Choose how you'd like to get started with MyCargoLens</CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-5">
              <div className="grid gap-4">
                <button
                  onClick={() => finish('/shipments/new')}
                  disabled={completeOnboarding.isPending}
                  className="flex items-start gap-4 p-5 rounded-xl border border-amber-200/60 dark:border-amber-500/20 bg-amber-50/60 dark:bg-amber-500/[0.05] hover:bg-amber-50 dark:hover:bg-amber-500/[0.08] hover:border-amber-300 dark:hover:border-amber-500/30 transition-colors duration-200 cursor-pointer text-left group focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                >
                  <div className="h-12 w-12 rounded-xl bg-gradient-to-br from-amber-300 to-amber-500 ring-1 ring-amber-300/60 dark:ring-amber-400/40 shadow-[0_8px_20px_-10px_rgba(245,158,11,0.5)] flex items-center justify-center flex-shrink-0">
                    <FileText className="h-6 w-6 text-amber-950" />
                  </div>
                  <div>
                    <h3 className="font-semibold text-base mb-1 text-slate-900 dark:text-slate-50">Create your first ISF filing</h3>
                    <p className="text-sm text-muted-foreground leading-relaxed">
                      Jump right in and create an ISF-10 or ISF-5 filing with our step-by-step wizard.
                      Perfect if you have a shipment ready to file.
                    </p>
                  </div>
                  <ArrowRight className="h-5 w-5 text-amber-600 dark:text-amber-400 mt-1 flex-shrink-0 group-hover:translate-x-0.5 transition-transform duration-200 motion-reduce:transform-none" />
                </button>

                <button
                  onClick={() => finish('/')}
                  disabled={completeOnboarding.isPending}
                  className="flex items-start gap-4 p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors duration-200 cursor-pointer text-left group focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                >
                  <div className="h-12 w-12 rounded-xl bg-slate-100 dark:bg-slate-800 ring-1 ring-slate-200 dark:ring-slate-700 flex items-center justify-center flex-shrink-0">
                    <Globe className="h-6 w-6 text-slate-600 dark:text-slate-300" />
                  </div>
                  <div>
                    <h3 className="font-semibold text-base mb-1 text-slate-900 dark:text-slate-50">Explore the dashboard first</h3>
                    <p className="text-sm text-muted-foreground leading-relaxed">
                      Take a look around the platform — browse the dashboard, check compliance tools,
                      and get familiar before creating your first filing.
                    </p>
                  </div>
                  <ArrowRight className="h-5 w-5 text-slate-400 mt-1 flex-shrink-0 group-hover:translate-x-0.5 transition-transform duration-200 motion-reduce:transform-none" />
                </button>
              </div>
            </CardContent>
          </Card>
        )}

        {/* ─── Navigation buttons ─────────────────────────── */}
        {step === 'company' && (
          <div className="flex items-center justify-end mt-8">
            <Button onClick={saveCompany} disabled={isNextDisabled}>
              {updateOrg.isPending || completeOnboarding.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin mr-2" />
              ) : null}
              Save & Continue
              <ArrowRight className="h-4 w-4 ml-2" />
            </Button>
          </div>
        )}

        {/* Skip link */}
        {step === 'company' && (
          <div className="text-center mt-4">
            <button
              onClick={() => finish('/')}
              disabled={completeOnboarding.isPending}
              className="text-xs text-muted-foreground hover:text-foreground transition-colors underline underline-offset-4"
            >
              Skip setup and go to dashboard
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
