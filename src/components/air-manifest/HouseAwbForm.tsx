/**
 * House air waybill form: the 19 CFR 122.48a(d)(2) elements a house filer
 * keys. Shape checks only; CBP's rules run in the server engine, whose issues
 * show on the bill's detail before anything can be sent.
 */
import { useState, type FormEvent, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Loader2 } from '@/components/icons';
import type { AirHouseKeys, AirHousePayload, AirPartyDraft } from '@/api/client';

export interface HouseAwbFormValue extends AirHouseKeys {
  payload: AirHousePayload;
}

const EMPTY_PARTY: AirPartyDraft = { name: '', street: '', city: '', state: '', country: '', postal: '', phone: '' };

export const emptyHouseAwb = (): HouseAwbFormValue => ({
  mawbPrefix: '',
  mawbSerial: '',
  hawbNumber: '',
  payload: {
    originAirport: '', pieces: 1, weightCode: 'K', weight: '', description: '',
    shipper: { ...EMPTY_PARTY }, consignee: { ...EMPTY_PARTY, country: 'US' },
  },
});

/** "999-1234 5675" -> prefix 999, serial 12345675. */
export function splitMasterAwb(raw: string): { mawbPrefix: string; mawbSerial: string } {
  const flat = raw.toUpperCase().replace(/[\s-]/g, '');
  return { mawbPrefix: flat.slice(0, 3), mawbSerial: flat.slice(3, 11) };
}

/** Drop empty optional strings so the engine sees "absent", not "blank". */
function clean<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== '' && v !== undefined)) as T;
}

function Field({ id, label, hint, children }: { id: string; label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-xs">{label}</Label>
      {children}
      {hint && <p id={`${id}-hint`} className="text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  );
}

function PartyFields({ prefix, title, value, onChange }: { prefix: string; title: string; value: AirPartyDraft; onChange: (v: AirPartyDraft) => void }) {
  const set = (k: keyof AirPartyDraft) => (e: React.ChangeEvent<HTMLInputElement>) => onChange({ ...value, [k]: e.target.value });
  return (
    <fieldset className="space-y-3">
      <legend className="text-sm font-medium">{title}</legend>
      <Field id={`${prefix}-name`} label="Name"><Input id={`${prefix}-name`} value={value.name} onChange={set('name')} maxLength={35} /></Field>
      <Field id={`${prefix}-street`} label="Street"><Input id={`${prefix}-street`} value={value.street ?? ''} onChange={set('street')} maxLength={35} /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field id={`${prefix}-city`} label="City"><Input id={`${prefix}-city`} value={value.city} onChange={set('city')} maxLength={17} /></Field>
        <Field id={`${prefix}-state`} label="State / province"><Input id={`${prefix}-state`} value={value.state ?? ''} onChange={set('state')} maxLength={9} /></Field>
        <Field id={`${prefix}-country`} label="Country (ISO 2)">
          <Input id={`${prefix}-country`} value={value.country} onChange={(e) => onChange({ ...value, country: e.target.value.toUpperCase().slice(0, 2) })} maxLength={2} />
        </Field>
        <Field id={`${prefix}-postal`} label="Postal code"><Input id={`${prefix}-postal`} value={value.postal ?? ''} onChange={set('postal')} maxLength={9} /></Field>
      </div>
      <Field id={`${prefix}-phone`} label="Phone"><Input id={`${prefix}-phone`} value={value.phone ?? ''} onChange={set('phone')} maxLength={14} /></Field>
    </fieldset>
  );
}

interface Props {
  initial: HouseAwbFormValue;
  /** The AWB numbers cannot change once CBP holds the record. */
  keysLocked?: boolean;
  submitting: boolean;
  submitLabel: string;
  onSubmit: (value: HouseAwbFormValue) => void;
}

export function HouseAwbForm({ initial, keysLocked, submitting, submitLabel, onSubmit }: Props) {
  const [v, setV] = useState<HouseAwbFormValue>(initial);
  const [master, setMaster] = useState(initial.mawbPrefix ? `${initial.mawbPrefix}-${initial.mawbSerial}` : '');
  const [hts, setHts] = useState((initial.payload.shipmentDescription?.hts ?? []).join(', '));
  const p = v.payload;
  const setP = (patch: Partial<AirHousePayload>) => setV((cur) => ({ ...cur, payload: { ...cur.payload, ...patch } }));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const htsList = hts.split(/[\s,]+/).map((s) => s.replace(/\D/g, '')).filter(Boolean);
    const sd = clean({ ...(p.shipmentDescription ?? {}), hts: htsList.length ? htsList : undefined });
    onSubmit({
      ...v,
      ...splitMasterAwb(master),
      payload: clean({
        ...p,
        shipper: p.shipper ? clean(p.shipper) : undefined,
        consignee: p.consignee ? clean(p.consignee) : undefined,
        shipmentDescription: Object.keys(sd).length ? sd : undefined,
      }),
    });
  };

  return (
    <form onSubmit={submit} className="space-y-6">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field id="mawb" label="Master AWB" hint="Airline prefix and 8-digit serial, e.g. 999-12345675.">
          <Input id="mawb" value={master} onChange={(e) => setMaster(e.target.value)} disabled={keysLocked} required className="font-mono" aria-describedby="mawb-hint" />
        </Field>
        <Field id="hawb" label="House AWB" hint="Up to 12 letters or digits.">
          <Input
            id="hawb"
            value={v.hawbNumber}
            onChange={(e) => setV({ ...v, hawbNumber: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12) })}
            disabled={keysLocked}
            required
            className="font-mono"
            aria-describedby="hawb-hint"
          />
        </Field>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Field id="origin" label="Origin airport" hint="Foreign airport, IATA code.">
          <Input id="origin" value={p.originAirport} onChange={(e) => setP({ originAirport: e.target.value.toUpperCase().slice(0, 3) })} className="font-mono" />
        </Field>
        <Field id="pieces" label="Pieces">
          <Input id="pieces" type="number" min={1} value={p.pieces} onChange={(e) => setP({ pieces: Number(e.target.value) })} />
        </Field>
        <Field id="weight" label="Weight">
          <Input id="weight" inputMode="decimal" value={p.weight} onChange={(e) => setP({ weight: e.target.value })} />
        </Field>
        <Field id="weight-unit" label="Unit">
          <select
            id="weight-unit"
            value={p.weightCode}
            onChange={(e) => setP({ weightCode: e.target.value as 'K' | 'L' })}
            className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
          >
            <option value="K">Kilograms</option>
            <option value="L">Pounds</option>
          </select>
        </Field>
      </div>

      <Field id="description" label="Cargo description" hint="A precise description, or give 6-digit HTS numbers below.">
        <Textarea id="description" value={p.description} onChange={(e) => setP({ description: e.target.value })} rows={2} />
      </Field>
      <Field id="hts" label="HTS numbers (optional)" hint="6 to 10 digits each, separated by commas.">
        <Input id="hts" value={hts} onChange={(e) => setHts(e.target.value)} className="font-mono" />
      </Field>

      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        <PartyFields prefix="shp" title="Shipper (foreign)" value={p.shipper ?? EMPTY_PARTY} onChange={(shipper) => setP({ shipper })} />
        <PartyFields prefix="cne" title="Consignee" value={p.consignee ?? EMPTY_PARTY} onChange={(consignee) => setP({ consignee })} />
      </div>

      <div className="flex justify-end">
        <Button type="submit" disabled={submitting}>
          {submitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
