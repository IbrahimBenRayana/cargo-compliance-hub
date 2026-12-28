/** What stops a filing here instead of asking the person who sends it. */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { useSaveSendRules, useSendRules } from '@/hooks/useClients';
import type { SendStop } from '@/types/client';
import { Shell } from './RecordDialog';

const RULES: Array<{ stop: SendStop; label: string; about: string }> = [
  { stop: 'CLIENT', label: 'The client is not on file', about: 'None of your clients has the importer number on the filing.' },
  { stop: 'POWER', label: 'No valid power of attorney', about: 'There is none on file, or it expired or was revoked.' },
  { stop: 'BOND', label: 'No active continuous bond', about: 'There is none on file, or it ended or has not started. Single transaction bonds are not checked.' },
];

export function SendRulesDialog({ onClose }: { onClose: () => void }) {
  const saved = useSendRules();
  const save = useSaveSendRules();
  const [chosen, setChosen] = useState<SendStop[] | null>(null);
  const [refusal, setRefusal] = useState('');
  const stops = chosen ?? saved.data?.stops;
  const submit = () => {
    if (!stops) return setRefusal('Your rules are not loaded yet. Try again in a moment.');
    setRefusal('');
    save.mutate(stops, { onSuccess: onClose, onError: (err) => setRefusal((err as { body?: { error?: string } }).body?.error ?? 'This was not saved. Try again.') });
  };
  return (
    <Shell title="Sending rules" about="Before an ISF or an entry goes to CBP, we check the client's file and ask about what is missing. Tick what should stop the filing for everyone instead."
      refusal={refusal} onRefuse={setRefusal} busy={save.isPending} submit="Save" onSubmit={submit} onClose={onClose}>
      {saved.isError && !stops ? (
        <div className="text-[13px] sm:col-span-2">We could not load your rules. <Button type="button" variant="link" size="sm" className="h-auto p-0" onClick={() => saved.refetch()}>Try again</Button></div>
      ) : RULES.map(({ stop, label, about }) => (
        <div key={stop} className="flex items-start gap-3 sm:col-span-2">
          <Checkbox id={`stop-${stop}`} className="mt-0.5 rounded-[4px]" disabled={!stops} checked={!!stops?.includes(stop)} aria-describedby={`stop-${stop}-about`}
            onCheckedChange={(on) => setChosen([...(stops ?? []).filter((s) => s !== stop), ...(on === true ? [stop] : [])])} />
          <div className="min-w-0">
            <label htmlFor={`stop-${stop}`} className="block cursor-pointer text-[13px] font-medium leading-5">{label}</label>
            <p id={`stop-${stop}-about`} className="text-[12.5px] text-muted-foreground">{about}</p>
          </div>
        </div>
      ))}
    </Shell>
  );
}
