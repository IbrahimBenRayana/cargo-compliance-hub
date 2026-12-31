/**
 * Settings, Approvals: what needs approval before it goes to CBP, and who can
 * give it (docs/specs/filing-approval.md, rules 1, 2 and 8). The server decides
 * who may change this; everybody else reads it.
 */
import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { TINT } from '@/components/dashboard/tones';
import { Loader2, Plus } from '@/components/icons';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { useApprovalTeam, useChangeApprovers } from '@/hooks/useApprovals';
import { useAuthStore } from '@/hooks/useAuth';
import { cn } from '@/lib/utils';
import type { ApprovalPerson, ApprovalTeam } from '@/types/approval';

const PANEL = 'overflow-hidden rounded-xl border border-border/70 bg-card shadow-card';
const TH = 'px-5 py-2 text-left text-[12px] font-medium text-muted-foreground';
const TD = 'block align-top sm:table-cell sm:px-5 sm:py-3';

type Scope = ApprovalTeam['scope'];
const SCOPES: Array<{ value: Scope; label: string; text: string }> = [
  { value: 'OFF', label: 'Nothing', text: 'Everybody who prepares filings can send them.' },
  { value: 'ENTRIES', label: 'Entries, releases and in-bonds', text: 'ISFs and air waybills go without approval.' },
  { value: 'ALL', label: 'Everything', text: 'ISFs and air waybills too. An ISF is due 24 hours before loading, so somebody has to be there to approve it.' },
];
const LACKS: Record<NonNullable<ApprovalPerson['missing']>, string> = {
  VIEWER: 'can only view',
  EMAIL_NOT_VERIFIED: 'has to confirm their email first',
  TWO_STEP_NEEDED: 'has to turn on two-step sign-in first',
};
const EMERGENCY = 'Somebody who cannot wait can send without approval and has to say why. Every approver is told at once, and one of them has to review it. Never for deleting a filing at CBP.';
const day = (at: string) => new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const spins = <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />;

function Section({ title, description, children }: { title: string; description: string; children: React.ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={PANEL}>
      <div className="px-5 py-3.5">
        <h2 id={id} className="text-[14px] font-semibold">{title}</h2>
        <p className="text-[13px] text-muted-foreground">{description}</p>
      </div>
      <div className="border-t border-border/70 text-[13px]">{children}</div>
    </section>
  );
}
const Notice = ({ children }: { children: React.ReactNode }) => <p role="status" className="rounded-xl bg-soon-tint px-5 py-3 text-[13px]">{children}</p>;

/** Everybody of the team; who cannot be named yet says why. */
function PersonSelect({ id, people, value, onChange }: { id: string; people: ApprovalPerson[]; value: string; onChange: (id: string) => void }) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger id={id}><SelectValue placeholder="Choose a person" /></SelectTrigger>
      <SelectContent>
        {people.map((p) => <SelectItem key={p.userId} value={p.userId} disabled={!!p.missing}>{p.missing ? `${p.name}, ${LACKS[p.missing]}` : p.name}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}
function NumberField({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>Broker licence number</Label>
      <Input id={id} value={value} onChange={(e) => onChange(e.target.value)} maxLength={20} autoComplete="off" className="font-mono" />
    </div>
  );
}

function Rules({ team }: { team: ApprovalTeam }) {
  const id = useId();
  const change = useChangeApprovers();
  const [scope, setScope] = useState<Scope>(team.scope);
  const [emergency, setEmergency] = useState(team.emergencySend);
  const [holder, setHolder] = useState('');
  const [number, setNumber] = useState('');
  const [asking, setAsking] = useState(false);
  const { mayChange, mayTurnOn } = team.me;

  if (!mayChange && !mayTurnOn) {
    const now = SCOPES.find((s) => s.value === team.scope)!;
    return (
      <div className="space-y-1 px-5 py-4">
        <p className="font-medium">{now.label}</p>
        <p className="text-muted-foreground">{now.text}</p>
        {team.scope !== 'OFF' && <p className="pt-2">{team.emergencySend ? 'Emergency sends without approval are allowed.' : 'Emergency sends without approval are not allowed.'}</p>}
        <p className="pt-2 text-muted-foreground">{team.approvers.some((a) => a.isLicenceHolder) ? 'Only a licence holder can change this.' : 'Only an owner can turn approvals on.'}</p>
      </div>
    );
  }

  const on = scope !== 'OFF';
  const me = team.people?.find((p) => p.userId === holder);
  // Only the licence holder decides about emergency sends: not an owner who names somebody else.
  const showsEmergency = on && mayChange;
  const next = { scope, ...(showsEmergency && { emergencySend: emergency }), ...(mayTurnOn && { licenceHolder: { userId: holder, licenceNumber: number.trim() } }) };
  const changed = scope !== team.scope || (showsEmergency && emergency !== team.emergencySend);
  const ready = changed && (!mayTurnOn || (!!holder && !!number.trim()));
  const save = () => change.mutate({ what: 'settings', body: next }, {
    onSuccess: () => { toast.success(on ? 'Approval settings saved' : 'Approvals are off'); },
    onSettled: () => setAsking(false),
  });

  return (
    <form className="space-y-4 px-5 py-4" onSubmit={(e) => { e.preventDefault(); if (ready) { if (scope !== team.scope) setAsking(true); else save(); } }}>
      <fieldset>
        <legend className="sr-only">What needs approval</legend>
        <RadioGroup value={scope} onValueChange={(v) => setScope(v as Scope)} disabled={change.isPending} className="gap-0 overflow-hidden rounded-lg border">
          {SCOPES.map((s) => (
            <div key={s.value} className={cn('flex items-start gap-3 border-t px-3 py-3 first:border-t-0', s.value === scope && 'bg-muted/50')}>
              <RadioGroupItem id={`${id}-${s.value}`} value={s.value} aria-describedby={`${id}-${s.value}-text`} className="mt-0.5 shrink-0" />
              <div className="min-w-0">
                <Label htmlFor={`${id}-${s.value}`} className="cursor-pointer text-[13.5px] font-medium leading-5">{s.label}</Label>
                <p id={`${id}-${s.value}-text`} className="mt-0.5 text-[12.5px] text-muted-foreground">{s.text}</p>
              </div>
            </div>
          ))}
        </RadioGroup>
      </fieldset>

      {mayTurnOn && on && (
        <div className="space-y-3">
          <p>Name the licence holder. They can approve and name others who can. Afterwards, only they can change this.</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-holder`}>Licence holder</Label>
              <PersonSelect id={`${id}-holder`} people={team.people ?? []} value={holder} onChange={setHolder} />
            </div>
            <NumberField id={`${id}-number`} value={number} onChange={setNumber} />
          </div>
        </div>
      )}
      {showsEmergency && (
        <div className="flex items-start gap-3">
          <Checkbox id={`${id}-emergency`} checked={emergency} onCheckedChange={(v) => setEmergency(v === true)} disabled={change.isPending} aria-describedby={`${id}-emergency-text`} className="mt-0.5 rounded-[4px]" />
          <div>
            <Label htmlFor={`${id}-emergency`} className="cursor-pointer text-[13.5px] font-medium leading-5">Allow emergency sends</Label>
            <p id={`${id}-emergency-text`} className="mt-0.5 text-[12.5px] text-muted-foreground">{EMERGENCY}</p>
          </div>
        </div>
      )}
      <div className="flex justify-end"><Button type="submit" disabled={!ready || change.isPending}>{change.isPending && spins}Save</Button></div>

      <AlertDialog open={asking} onOpenChange={(o) => { if (!change.isPending) setAsking(o); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{on ? (team.scope === 'OFF' ? 'Turn approvals on?' : 'Change what needs approval?') : 'Turn approvals off?'}</AlertDialogTitle>
            <AlertDialogDescription>
              {team.scope === 'OFF'
                ? `From now on, ${scope === 'ALL' ? 'nothing goes' : 'no entry, release or in-bond goes'} to CBP without approval. This also holds for filings sent through your API keys.${me ? ` ${me.name} becomes the licence holder.` : ''}`
                : `${on ? '' : 'Everybody who prepares filings can send them again. '}What was asked for or approved and not sent yet is cancelled${on ? ' and has to be asked for again' : ''}.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={change.isPending}>Go back</AlertDialogCancel>
            <AlertDialogAction disabled={change.isPending} onClick={(e) => { e.preventDefault(); save(); }}>{change.isPending && spins}{on ? (team.scope === 'OFF' ? 'Turn on' : 'Change') : 'Turn off'}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </form>
  );
}

type Approver = ApprovalTeam['approvers'][number];

/** Names somebody, or gives somebody named another role or number. */
function NameForm({ team, about, onDone }: { team: ApprovalTeam; about?: Approver; onDone: () => void }) {
  const id = useId();
  const change = useChangeApprovers();
  const me = useAuthStore((s) => s.user?.id);
  const [person, setPerson] = useState(about?.userId ?? '');
  const [isLicenceHolder, setHolder] = useState(about?.isLicenceHolder ?? false);
  const [number, setNumber] = useState(about?.licenceNumber ?? '');
  const others = (team.people ?? []).filter((p) => !team.approvers.some((a) => a.userId === p.userId));
  const same = !!about && about.isLicenceHolder === isLicenceHolder && (about.licenceNumber ?? '') === (isLicenceHolder ? number.trim() : '');
  const ready = !!person && (!isLicenceHolder || !!number.trim()) && !same;
  return (
    <form
      aria-label={about ? `Change ${about.name}` : 'Name an approver'}
      className="space-y-4 border-t border-border/70 bg-muted/40 px-5 py-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) change.mutate({ what: 'name', body: { userId: person, isLicenceHolder, licenceNumber: isLicenceHolder ? number.trim() : null } }, { onSuccess: () => { toast.success('Saved'); onDone(); } });
      }}
    >
      {about ? <p className="font-medium">{about.name}</p> : (
        <div className="space-y-1.5 sm:max-w-sm">
          <Label htmlFor={`${id}-person`}>Person</Label>
          <PersonSelect id={`${id}-person`} people={others} value={person} onChange={setPerson} />
        </div>
      )}
      <div className="flex items-start gap-3">
        <Checkbox id={`${id}-holder`} checked={isLicenceHolder} onCheckedChange={(v) => setHolder(v === true)} aria-describedby={`${id}-holder-text`} className="mt-0.5 rounded-[4px]" />
        <div>
          <Label htmlFor={`${id}-holder`} className="cursor-pointer text-[13.5px] font-medium leading-5">Licence holder</Label>
          <p id={`${id}-holder-text`} className="mt-0.5 text-[12.5px] text-muted-foreground">Can also change these settings and name others.</p>
        </div>
      </div>
      {isLicenceHolder && <div className="sm:max-w-sm"><NumberField id={`${id}-number`} value={number} onChange={setNumber} /></div>}
      {about && about.isLicenceHolder !== isLicenceHolder && (
        <p role="status" className="rounded-lg bg-soon-tint px-3 py-2">
          What {about.name} approved and nobody sent yet no longer counts.{about.userId === me && !isLicenceHolder && ' You can no longer change these settings.'}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={!ready || change.isPending}>{change.isPending && spins}Save</Button>
        <Button type="button" size="sm" variant="outline" onClick={onDone} disabled={change.isPending}>Cancel</Button>
      </div>
    </form>
  );
}

function People({ team }: { team: ApprovalTeam }) {
  const change = useChangeApprovers();
  const [form, setForm] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Approver | null>(null);
  const { mayChange } = team.me;
  const about = team.approvers.find((a) => a.id === form);
  return (
    <>
      <table className="block w-full sm:table">
        <thead className="hidden sm:table-header-group"><tr><th scope="col" className={TH}>Person</th><th scope="col" className={TH}>Role</th><th scope="col" className={TH}>Since</th>{mayChange && <th scope="col" className={TH}><span className="sr-only">Actions</span></th>}</tr></thead>
        <tbody className="block sm:table-row-group">
          {team.approvers.map((a) => (
            <tr key={a.id} className="block space-y-0.5 border-t border-border/60 px-5 py-3 first:border-t-0 sm:table-row sm:space-y-0 sm:first:border-t">
              <td className={cn(TD, 'break-words')}>
                <p className="font-medium">{a.name}</p>
                {a.email && a.email !== a.name && <p className="break-all text-muted-foreground">{a.email}</p>}
                {a.twoStep === false && <p className={cn('mt-1 w-fit rounded-md px-2 py-0.5 text-[12px] font-medium', TINT.soon)}>Cannot approve until two-step sign-in is on</p>}
              </td>
              <td className={TD}>{a.isLicenceHolder ? 'Licence holder' : 'Approver'}{a.licenceNumber && <> <span className="font-mono">{a.licenceNumber}</span></>}</td>
              <td className={cn(TD, 'whitespace-nowrap tabular-nums text-muted-foreground')}><span className="sm:hidden">Since </span>{day(a.since)}</td>
              {mayChange && (
                <td className={cn(TD, 'pt-1.5 sm:text-right')}>
                  <span className="inline-flex gap-2">
                    <Button size="sm" variant="outline" className="h-7 px-2.5 text-[12px]" aria-label={`Change ${a.name}`} onClick={() => setForm(a.id)}>Change</Button>
                    <Button size="sm" variant="outline" className="h-7 px-2.5 text-[12px]" aria-label={`Remove ${a.name}`} onClick={() => setRemoving(a)}>Remove</Button>
                  </span>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {mayChange && (form
        ? <NameForm key={form} team={team} about={about} onDone={() => setForm(null)} />
        : <div className="border-t border-border/70 px-5 py-3"><Button size="sm" variant="outline" onClick={() => setForm('new')}><Plus aria-hidden />Name an approver</Button></div>)}

      <AlertDialog open={!!removing} onOpenChange={(o) => { if (!o && !change.isPending) setRemoving(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {removing?.name}?</AlertDialogTitle>
            <AlertDialogDescription>They can no longer approve filings. What they approved and nobody sent yet no longer counts.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={change.isPending}>Go back</AlertDialogCancel>
            <AlertDialogAction disabled={change.isPending} onClick={(e) => { e.preventDefault(); change.mutate({ what: 'remove', id: removing!.id }, { onSuccess: () => { toast.success('Removed'); setForm(null); }, onSettled: () => setRemoving(null) }); }}>{change.isPending && spins}Remove</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

export function ApprovalSettings() {
  const { data: team, isError, refetch } = useApprovalTeam();
  if (!team) {
    return isError
      ? <section className={cn(PANEL, 'px-5 py-10 text-center text-[13px]')}><p>We could not load the approval settings.</p><Button size="sm" className="mt-3" onClick={() => refetch()}>Try again</Button></section>
      : <Skeleton className="h-[320px] rounded-xl" aria-label="Loading the approval settings" />;
  }
  const holder = team.approvers.some((a) => a.isLicenceHolder);
  return (
    <>
      {team.scope !== 'OFF' && !holder && <Notice>No licence holder is left on the team, so nothing that needs approval can be sent. Contact us to name one.</Notice>}
      {team.legacyRoute && team.scope === 'OFF' && <Notice>Your account still files over the legacy route, which cannot carry approvals. Contact us before turning them on.</Notice>}
      {team.me.twoStepNeeded && <Notice>You are named here, but it does not count until you <Link to="/settings" className="font-medium underline underline-offset-2">turn on two-step sign-in</Link>.</Notice>}
      <Section title="What needs approval" description="Before it goes to CBP, a licence holder or somebody they name has to approve it.">
        {/* Starts again from what is stored once that changes. */}
        <Rules key={`${team.scope}${team.emergencySend}${team.me.mayChange}`} team={team} />
      </Section>
      {team.approvers.length > 0 && <Section title="Who can approve" description="Each approval is kept with the name of the person who gave it."><People team={team} /></Section>}
    </>
  );
}
