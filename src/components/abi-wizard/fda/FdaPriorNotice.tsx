/** How FDA hears of the food before it arrives: with this entry, or from a Prior Notice filed before. */
import { useId, useRef, useState } from 'react';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import type { FdaChoice, FdaLineData, FdaPriorNotice as Notice, PgaDeclaration, PgaDraftIssue, TripFacts } from '@/types/pga';
import { ComboboxField, COUNTRIES, TextField } from '../shared';
import type { Trip } from './lineData';
import { ListField } from './ListField';
import { leftBehind, withNotice, type Filing, type Left } from './priorNotice';

const WAYS: { value: Filing; label: string; about: string }[] = [
  { value: 'inEntry', label: 'File it with this entry', about: 'FDA gets it when CBP passes the entry on.' },
  { value: 'filed', label: 'Already filed with FDA', about: 'You have its confirmation number.' },
  { value: 'none', label: 'These goods do not need one', about: 'Most food does.' },
];
const upper = (v: string) => v.toUpperCase();
const plate = (v: string) => v.replace(/[^a-z0-9]/gi, '').toUpperCase();

export function FdaPriorNotice({ declaration, choices, choice, trip, mode, issues, showBlank, onChange, onTrip }: {
  declaration: PgaDeclaration; choices: FdaChoice[]; choice: FdaChoice | undefined; trip: Trip;
  /** CBP's code for how the goods travel, from the entry. */
  mode: string | undefined;
  issues: PgaDraftIssue[]; showBlank: boolean;
  onChange: (change: (now: PgaDeclaration) => PgaDeclaration) => void;
  /** Said of the trip, so it holds for every Prior Notice of the entry. */
  onTrip: (facts: TripFacts) => void;
}) {
  const id = useId();
  const data = declaration.data!;
  const notice = data.priorNotice;
  const filing: Filing = notice?.kind ?? 'none';
  const left = useRef<Partial<Record<Filing, Left>>>({});
  const file = (way: Filing) => {
    const back = left.current[way];
    left.current[filing] = leftBehind(declaration, withNotice(declaration, way, choices, trip, back));
    onChange((now) => withNotice(now, way, choices, trip, back));
  };
  const inEntry = notice?.kind === 'inEntry' ? notice : undefined;
  const mine = issues.filter((i) => i.field.startsWith('data.priorNotice') || i.field === 'data.countryOfShipment');
  const error = (field: string, value: unknown) => (value || showBlank ? mine.find((i) => i.severity === 'error' && i.field.startsWith(field))?.message : undefined);
  const facts = inEntry && mode ? (choice?.facts ?? []).filter((f) => f.modes.includes(mode)) : [];
  // Once typed in, the box stays while it is blank for a moment.
  const [typedCarrier, setTypedCarrier] = useState(false);
  const carrier = inEntry && (typedCarrier || inEntry.carrierName !== undefined || mine.some((i) => i.field === 'data.priorNotice.carrierName'));
  const boxes = new Set(['data.countryOfShipment', 'data.priorNotice.confirmationNumber', ...facts.map((f) => `data.priorNotice.${f.fact}`), ...(carrier ? ['data.priorNotice.carrierName'] : [])]);
  const loose = mine.filter((i) => !boxes.has(i.field));
  const wrong = loose.filter((i) => i.severity === 'error' && (showBlank || !!inEntry));
  const warning = (field: string) => mine.find((i) => i.severity === 'warning' && i.field === field)?.message;
  const set = (patch: Partial<FdaLineData>) => onChange((now) => ({ ...now, data: { ...now.data!, ...patch } }));

  return (
    <section aria-labelledby={`${id}-title`} className="space-y-3">
      <div>
        <h6 id={`${id}-title`} className="text-[13px] font-semibold">Prior Notice</h6>
        <p className="text-xs text-muted-foreground">FDA must know of most food before it arrives.</p>
      </div>
      <RadioGroup
        value={filing} aria-labelledby={`${id}-title`} aria-invalid={wrong.length > 0 || undefined} aria-describedby={wrong.length > 0 ? `${id}-wrong` : undefined} className="grid-cols-1 gap-2 md:grid-cols-3"
        onValueChange={(way) => file(way as Filing)}
      >
        {WAYS.map((w) => (
          <label key={w.value} className="flex cursor-pointer items-start gap-2 text-sm">
            <RadioGroupItem value={w.value} className="mt-0.5 shrink-0" aria-describedby={`${id}-${w.value}`} aria-label={w.label} />
            <span className="min-w-0">{w.label}<span id={`${id}-${w.value}`} className="block text-xs text-muted-foreground">{w.about}</span></span>
          </label>
        ))}
      </RadioGroup>
      {wrong.length > 0 && <div id={`${id}-wrong`} className="space-y-1 text-xs text-urgent">{wrong.map((i) => <p key={i.message}>{i.message}{i.field === 'data.priorNotice.vesselName' && ' Add it on the Manifest step.'}</p>)}</div>}
      {loose.filter((i) => i.severity === 'warning').map((i) => <p key={i.message} className="text-xs text-soon">{i.message}</p>)}
      {notice?.kind === 'filed' && (
        <TextField
          label="Confirmation number" required value={notice.confirmationNumber ?? ''} note="The 12 digits FDA gave for it." className="md:max-w-[50%]" error={error('data.priorNotice.confirmationNumber', notice.confirmationNumber)}
          onChange={(v) => set({ priorNotice: { kind: 'filed', confirmationNumber: v.replace(/\D/g, '').slice(0, 12) } as Notice })}
        />
      )}
      {inEntry && (
        <>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <ComboboxField
              label="Country it was shipped from" required value={data.countryOfShipment ?? ''} options={COUNTRIES} placeholder="Search countries" hint="Where the goods were loaded for the United States."
              error={error('data.countryOfShipment', data.countryOfShipment)} onChange={(countryOfShipment) => set({ countryOfShipment })}
            />
            {facts.map(({ fact, label, optional }) => {
              const field = { label, required: !optional, error: error(`data.priorNotice.${fact}`, inEntry[fact]) };
              return fact === 'containers' || fact === 'railCars'
                ? <ListField key={fact} {...field} value={inEntry[fact]} clean={fact === 'containers' ? plate : upper} note={`As on the bill, with commas between.${fact === 'railCars' ? ' If there is none, type DOES NOT EXIST.' : ''}`} onChange={(list) => onTrip({ [fact]: list })} />
                : <TextField key={fact} {...field} value={inEntry[fact] ?? ''} maxLength={30} note={warning(`data.priorNotice.${fact}`) ?? (fact === 'voyageNumber' && !optional ? 'If there is none, type DOES NOT EXIST.' : undefined)} onChange={(v) => onTrip({ [fact]: upper(v) || undefined })} />;
            })}
            {carrier && <TextField label="Carrier name" required value={inEntry.carrierName ?? ''} maxLength={30} note="Needed while the entry has no carrier code." error={error('data.priorNotice.carrierName', inEntry.carrierName)} onChange={(v) => { setTypedCarrier(true); onTrip({ carrierName: v || undefined }); }} />}
          </div>
          <p className="text-xs text-muted-foreground">{mode ? 'What you say of the trip is used for every Prior Notice on this entry.' : 'Choose the mode of transport on the first step, and we ask here for what FDA needs of the trip.'}</p>
        </>
      )}
    </section>
  );
}
