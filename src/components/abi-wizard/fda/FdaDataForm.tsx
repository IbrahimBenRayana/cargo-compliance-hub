/** The FDA data of one product on a line. What it may hold comes from the server's rules, and so does every message. */
import { useEffect, useId, useRef, useState } from 'react';
import type { ABIDocumentDraft } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useCurrentUser } from '@/hooks/useAuth';
import type { FdaChoice, FdaLineData, Firm, PgaDeclaration, PgaDraftIssue } from '@/types/pga';
import { ComboboxField, COUNTRIES, HintLabel, SelectField, TextField } from '../shared';
import { FdaAffirmations } from './FdaAffirmations';
import { FdaFirms } from './FdaFirms';
import { FdaFromSaved } from './FdaFromSaved';
import { ProductCodePicker } from './ProductCodePicker';
import { ProductCodeSuggestions } from './ProductCodeSuggestions';
import { choiceFor, clockOf, errorsIn, hhmmOf, intendedUseFor, kindOf, kinds, takesPriorNotice, withKind, type DraftItem } from './lineData';

/** Fields with a place of their own; anything else that is wrong is said at the end. */
const PLACED = /^(program|processing|data\.(productCode|intendedUseCode|tradeName|commonName|countryOfProduction|arrivalTime|parties|affirmations|priorNotice))/;

export function FdaDataForm({ declaration, choices, draft, item, issues, startsFilled, onChange, onArrival, onFirmEdited }: {
  declaration: PgaDeclaration; choices: FdaChoice[]; draft: ABIDocumentDraft; item: DraftItem; issues: PgaDraftIssue[];
  /** It was here before the form opened, so what is blank is said at once. */
  startsFilled: boolean;
  onChange: (change: (now: PgaDeclaration) => PgaDeclaration) => void;
  onArrival: (hhmm: string | undefined) => void;
  onFirmEdited: (firm: Firm) => void;
}) {
  const id = useId();
  const suggest = useCurrentUser().data?.features?.fdaSuggest === true;
  const [showBlank, setShowBlank] = useState(startsFilled);
  const form = useRef<HTMLDivElement>(null);
  // The button is gone by then, so the first field to fill in takes over.
  const goToBlank = useRef(false);
  useEffect(() => { if (goToBlank.current) (form.current?.querySelector<HTMLElement>('[aria-invalid="true"]') ?? form.current)?.focus(); goToBlank.current = false; }, [showBlank]);
  const data = declaration.data!;
  const { program, processing } = declaration;
  const choice = choiceFor(choices, declaration);
  const use = intendedUseFor(choice, declaration);
  const errors = errorsIn(issues);
  const notice = data.priorNotice;
  const placed = (field: string) => PLACED.test(field) && !(notice?.kind === 'inEntry' && field.startsWith('data.priorNotice'));

  const set = (patch: Partial<FdaLineData>) => onChange((now) => ({ ...now, data: { ...now.data!, ...patch } }));
  const messages = (field: string, severity: 'error' | 'warning') => issues.find((i) => i.severity === severity && i.field.startsWith(field))?.message;
  /** Wrong is said at once, blank only once asked. */
  const problem = (field: string, value: string | undefined) => (value || showBlank ? messages(field, 'error') : undefined);
  const blank = !!program && !showBlank && errors.some((i) => !placed(i.field) || /^(program|data\.(productCode|intendedUseCode|commonName|countryOfProduction|arrivalTime|parties\.))/.test(i.field));
  const others = [...new Set(errors.filter((i) => !placed(i.field)).map((i) => i.message))];
  // The server says HHMM; here it is a clock.
  const noTime = problem('data.arrivalTime', data.arrivalTime) && 'Give the expected arrival time.';

  return (
    <div ref={form} tabIndex={-1} className="space-y-5 outline-none">
      {!program && !data.productCode && data.parties.length === 0 && <FdaFromSaved item={item} onFill={onChange} />}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <SelectField
          label="Kind of product" required value={kindOf(declaration)} options={kinds(choices)} placeholder="Choose what it is"
          hint="Drugs, biologics, tobacco and veterinary products cannot be entered here yet." error={program || showBlank ? messages('program', 'error') ?? messages('processing', 'error') : undefined}
          onChange={(kind) => onChange((now) => withKind(now, kind, choices))}
        />
        {program && (
          <>
            <div className="space-y-1.5">
              <HintLabel label="FDA product code" required htmlFor={`${id}-code`} />
              {suggest && !data.productCode && <ProductCodeSuggestions description={item.description ?? ''} program={program} processing={processing} hts={item.htsNumber} onPick={(pick) => set({ productCode: pick.code })} />}
              <ProductCodePicker id={`${id}-code`} program={program} processing={processing} value={data.productCode} error={problem('data.productCode', data.productCode)} onChange={(productCode) => set({ productCode })} />
            </div>
            <TextField
              label="Common name" required value={data.commonName ?? ''} maxLength={57} hint="What the product is usually called, such as lipstick or coffee maker."
              error={problem('data.commonName', data.commonName)} onChange={(v) => set({ commonName: v || undefined })}
            />
            <TextField label="Brand name" value={data.tradeName ?? ''} hint="If the product has one." error={messages('data.tradeName', 'error')} onChange={(v) => set({ tradeName: v || undefined })} />
            {use && (
              <ComboboxField
                label="Intended use" required={use.required} value={data.intendedUseCode ?? ''} placeholder="Choose how it will be used" searchPlaceholder="Search uses"
                hint="Who will use the product, and what for." error={problem('data.intendedUseCode', data.intendedUseCode)}
                options={[
                  ...(!use.required ? [{ value: '', label: 'Not given' }] : []),
                  ...use.codes.map((c) => ({ value: c.code, label: `${c.code} — ${c.description}` })),
                  ...(use.unkAllowed ? [{ value: 'UNK', label: 'UNK — Unknown. FDA usually reviews these by hand.' }] : []),
                ]}
                onChange={(v) => set({ intendedUseCode: v || undefined })}
              />
            )}
            <ComboboxField
              label="Country where it was produced" required value={data.countryOfProduction} options={COUNTRIES} placeholder="Search countries"
              error={problem('data.countryOfProduction', data.countryOfProduction)} onChange={(countryOfProduction) => set({ countryOfProduction })}
            />
            <div className="space-y-1.5">
              <HintLabel label="Expected arrival time" required htmlFor={`${id}-time`} />
              <Input
                id={`${id}-time`} type="time" value={clockOf(data.arrivalTime)} onChange={(e) => onArrival(hhmmOf(e.target.value))} aria-describedby={`${id}-time-note`}
                aria-invalid={noTime ? true : undefined} className={noTime && 'border-urgent'}
              />
              <p id={`${id}-time-note`} className="text-xs text-muted-foreground">
                {noTime ? <span className="text-urgent">{noTime}</span> : 'Local time at the port. Used for every FDA line of this entry.'}
              </p>
            </div>
            {takesPriorNotice(declaration) && notice?.kind !== 'inEntry' && (
              <TextField
                label="Prior Notice confirmation number" value={notice?.kind === 'filed' ? notice.confirmationNumber : ''} maxLength={12}
                note="Most food needs one. File the Prior Notice with FDA first (its website is PNSI) and type the number here. MyCargoLens cannot file it for you yet."
                error={messages('data.priorNotice', 'error')} onChange={(v) => { const confirmationNumber = v.replace(/\D/g, ''); set({ priorNotice: confirmationNumber ? { kind: 'filed', confirmationNumber } : undefined }); }}
              />
            )}
          </>
        )}
      </div>
      {messages('data.intendedUseCode', 'warning') && <p className="text-xs text-soon">{messages('data.intendedUseCode', 'warning')}</p>}
      {choice && (
        <>
          <FdaFirms choice={choice} declaration={declaration} draft={draft} item={item} issues={issues} showBlank={showBlank} onChange={(change) => onChange((now) => ({ ...now, data: { ...now.data!, parties: change(now.data!.parties) } }))} onEdited={onFirmEdited} />
          <FdaAffirmations choices={choice.affirmations} value={data.affirmations ?? []} issues={issues} onChange={(affirmations) => set({ affirmations })} />
        </>
      )}
      {others.length > 0 && showBlank && <ul className="space-y-0.5 text-xs text-urgent">{others.map((m) => <li key={m}>{m}</li>)}</ul>}
      {blank && <Button type="button" variant="outline" size="sm" onClick={() => { goToBlank.current = true; setShowBlank(true); }}>Show what is missing</Button>}
    </div>
  );
}
