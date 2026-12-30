/**
 * Step 1 — Entry & Shipment Info
 *
 * Entry types: 01 (consumption), 03 (consumption with AD/CVD cases) and
 * 11 (informal). 86 (de minimis) stays listed but disabled: CBP suspended it.
 */
import { useState } from 'react';
import { Loader2, Ship, Sparkles } from '@/components/icons';
import { toast } from 'sonner';
import { abiDocumentsApi } from '@/api/client';
import type { ABIDocumentDraft, AbiDocument } from '@/api/client';
import { validateEntryNumberLocal } from '@/lib/entryNumber';
import { keyLocked } from '@/components/entries/release';
import { Button } from '@/components/ui/button';
import { ENTRY_TYPES, MODES_OF_TRANSPORT } from '@/data/abiEnums';
import { withMode } from './fda/priorNotice';
import { ENTRY_PORTS } from '@/data/schedule-d-ports';
import {
  ComboboxField,
  DateField,
  SectionHeader,
  SelectField,
  TextField,
  US_STATES,
} from './shared';

export interface StepProps {
  value: ABIDocumentDraft;
  onChange: (patch: ABIDocumentDraft) => void;
  doc?: AbiDocument;
  errors?: Record<string, string>;
}

export default function Step1EntryShipment({ value, onChange, doc, errors = {} }: StepProps) {
  // CBP knows the release by these three. An entry that has moved away from it can still go back.
  const locked = keyLocked(doc);
  const numberLocked = !locked && !!doc?.cargoRelease?.numberLocked;
  const dates = value.dates || {};
  const location = value.location || {};

  // ── Entry number: auto-draw + check-digit hint ──
  const [drawing, setDrawing] = useState(false);
  const [drawnRemaining, setDrawnRemaining] = useState<number | null>(null);

  const handleDraw = async () => {
    setDrawing(true);
    try {
      const { data } = await abiDocumentsApi.drawEntryNumber();
      onChange({ entryNumber: data.entryNumber });
      setDrawnRemaining(data.remaining);
      if (data.remaining <= 50) {
        toast.warning(`Entry number block is running low — ${data.remaining} left.`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to draw an entry number';
      // no_blocks / exhausted come back as 409 with a human message.
      toast.error(msg);
    } finally {
      setDrawing(false);
    }
  };

  // Local AE Table 1 check-digit validation: only fires on a fully formed
  // number, so it never nags mid-keystroke.
  const checkDigit = validateEntryNumberLocal(value.entryNumber || '');
  const flat10 = (value.entryNumber || '').replace(/-/g, '').toUpperCase().slice(0, 10);
  const checkDigitError =
    checkDigit.valid === false && checkDigit.expectedCheckDigit !== undefined
      ? `Check digit should be ${checkDigit.expectedCheckDigit} — did you mean ${flat10.slice(0, 3)}-${flat10.slice(3)}-${checkDigit.expectedCheckDigit}?`
      : undefined;

  const setDates = (patch: Partial<NonNullable<ABIDocumentDraft['dates']>>) =>
    onChange({ dates: { ...dates, ...patch } as ABIDocumentDraft['dates'] });

  const setLocation = (
    patch: Partial<NonNullable<ABIDocumentDraft['location']>>,
  ) =>
    onChange({
      location: { ...location, ...patch } as ABIDocumentDraft['location'],
    });

  return (
    <div className="space-y-6">
      <SectionHeader
        icon={<Ship className="h-4 w-4 text-primary" />}
        title="Entry type & transport"
        description="Identify the filing type and how the cargo is arriving."
      />

      {locked && (
        <p className="rounded-lg bg-info-tint px-4 py-3 text-[13px]">
          The release went to CBP under this entry number, so the number, entry type and port of entry cannot change now.
        </p>
      )}

      {numberLocked && (
        <p className="rounded-lg bg-info-tint px-4 py-3 text-[13px]">
          CBP may have a release under this entry number, so the number cannot change. If it is wrong, contact MyCargoLens support.
        </p>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <SelectField
          label="Entry Type"
          required
          disabled={locked}
          value={value.entryType || '01'}
          onChange={(v) => onChange({ entryType: v as '01' | '03' | '11' | '86' })}
          options={ENTRY_TYPES}
          hint="Goods under an antidumping or countervailing duty order file as 03. CBP suspended de minimis (Type 86)."
          disabledValues={['86']}
          error={errors.entryType}
        />
        <SelectField
          label="Mode of Transport"
          required
          value={value.modeOfTransport || ''}
          onChange={(v) => onChange(withMode(value, v))}
          options={MODES_OF_TRANSPORT}
          hint="CBP code describing how the shipment moves (vessel, air, truck, rail)."
          error={errors.modeOfTransport}
        />
      </div>

      <div className="space-y-2">
        <TextField
          label="Entry Number"
          required
          disabled={locked || numberLocked}
          value={value.entryNumber || ''}
          onChange={(v) => onChange({ entryNumber: v.toUpperCase() })}
          placeholder="S4G12580927 or S4G-1258092-7"
          maxLength={13}
          hint="Filer-assigned entry number (3-letter filer code + 7-digit sequence + 1-digit check digit). Hyphens are stripped before transmission."
          error={errors.entryNumber ?? checkDigitError}
        />
        <div className="flex items-center gap-3">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleDraw}
            disabled={drawing || locked || numberLocked}
          >
            {drawing ? (
              <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5 mr-1.5" />
            )}
            Assign next number
          </Button>
          <span className="text-xs text-muted-foreground">
            {drawnRemaining !== null
              ? `Drawn from your block — ${drawnRemaining.toLocaleString('en-US')} numbers remaining.`
              : 'Draws the next number from your filer block (configure blocks in Settings).'}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <DateField
          label="Entry Date"
          required
          value={dates.entryDate || ''}
          onChange={(v) => setDates({ entryDate: v })}
          hint="Date the entry is being filed with CBP."
          error={errors['dates.entryDate']}
        />
        <DateField
          label="Import Date"
          required
          value={dates.importDate || ''}
          onChange={(v) => setDates({ importDate: v })}
          hint="Date goods first crossed into the customs territory."
          error={errors['dates.importDate']}
        />
        <DateField
          label="Arrival Date"
          required
          value={dates.arrivalDate || ''}
          onChange={(v) => setDates({ arrivalDate: v })}
          hint="Date the conveyance arrived at the port of entry."
          error={errors['dates.arrivalDate']}
        />
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <ComboboxField
          label="Port of Entry"
          required
          disabled={locked}
          value={location.portOfEntry || ''}
          onChange={(v) => setLocation({ portOfEntry: v })}
          options={ENTRY_PORTS}
          placeholder="Select port…"
          searchPlaceholder="Search by code or city…"
          hint="CBP Schedule D port code where goods enter the US."
          error={errors['location.portOfEntry']}
        />
        <SelectField
          label="Destination State"
          required
          value={location.destinationStateUS || ''}
          onChange={(v) => setLocation({ destinationStateUS: v })}
          options={US_STATES}
          hint="Final US state of delivery."
          error={errors['location.destinationStateUS']}
        />
        <TextField
          label="FIRMS Code"
          required
          value={value.firms || ''}
          onChange={(v) => onChange({ firms: v.toUpperCase() })}
          placeholder="ABCD"
          maxLength={4}
          hint="4-character Facilities Information & Resources Management System code."
          error={errors.firms}
        />
      </div>
    </div>
  );
}
