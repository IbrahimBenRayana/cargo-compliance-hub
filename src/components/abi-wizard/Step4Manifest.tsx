/**
 * Step 4 — Manifest (Bill + Carrier + Ports).
 *
 * Phase 1 models a single manifest (`manifest[0]`). Invoices/items belong to
 * that manifest and are handled in Step 5.
 */
import { Plane, Ship } from '@/components/icons';
import type { ABIDocumentDraft, AbiDocument } from '@/api/client';
import { BILL_TYPES, QUANTITY_UOM } from '@/data/abiEnums';
import { ENTRY_PORTS } from '@/data/schedule-d-ports';
import { isVesselEntry, readBills } from './bills';
import { isAirEntry, isManifestUnit, needsForeignPortOfLading } from './validators';
import {
  ComboboxField,
  SectionHeader,
  SelectField,
  TextField,
} from './shared';

interface Props {
  value: ABIDocumentDraft;
  onChange: (patch: ABIDocumentDraft) => void;
  doc?: AbiDocument;
  errors?: Record<string, string>;
}

export default function Step4Manifest({ value, onChange, doc, errors = {} }: Props) {
  type ManifestSlice = NonNullable<ABIDocumentDraft['manifest']>[number];
  const manifest = (value.manifest?.[0] || {}) as ManifestSlice;
  const bill: NonNullable<ManifestSlice['bill']> = manifest.bill ?? {};
  const carrier: NonNullable<ManifestSlice['carrier']> = manifest.carrier ?? {};
  const ports: NonNullable<ManifestSlice['ports']> = manifest.ports ?? {};

  const setManifest = (patch: Partial<typeof manifest>) => {
    const rest = value.manifest ? value.manifest.slice(1) : [];
    onChange({
      manifest: [
        { ...manifest, ...patch } as typeof manifest,
        ...rest,
      ] as ABIDocumentDraft['manifest'],
    });
  };

  const prefilled = !!doc?.manifestQueryId;
  // Air entries (MOT 40/41) carry air waybills and an IATA carrier code.
  const air = isAirEntry(value);
  const SectionIcon = air ? Plane : Ship;
  const { master, house } = readBills(value);
  const scac = (v: string) => v.toUpperCase().replace(/[^A-Z]/g, '') || undefined;
  const received = [master && !master.error && `master bill ${master.issuer} ${master.number}`, house && !house.error && `house bill ${house.issuer} ${house.number}`].filter(Boolean);
  const awb = (v: string) => v.toUpperCase().replace(/[\s-]/g, '');

  return (
    <div className="space-y-6">
      {prefilled && (
        <div className="rounded-md border border-blue-200 bg-blue-50 dark:bg-blue-950/20 dark:border-blue-900/40 text-xs text-info px-3 py-2">
          Pre-populated from Manifest Query {doc?.manifestQueryId}
        </div>
      )}

      <div>
        <SectionHeader
          icon={<SectionIcon className="h-4 w-4 text-primary" />}
          title={air ? 'Air Waybill' : 'Bill of Lading'}
        />
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          <SelectField
            label="Bill Type"
            required
            value={bill.type || ''}
            onChange={(v) =>
              setManifest({
                bill: { ...bill, type: v } as typeof bill,
              })
            }
            options={BILL_TYPES}
            error={errors['bill.type']}
          />
          <TextField
            label={air ? 'Master AWB' : 'Master BOL'}
            required
            value={bill.mBOL || ''}
            onChange={(raw) => {
              const v = air ? awb(raw) : raw;
              // Auto-fill hBOL with the master value for non-consolidated
              // shipments. CC requires hBOL non-empty; CBP convention for
              // straight bills is hBOL = mBOL. The user can still override.
              const nextBill = { ...bill, mBOL: v } as typeof bill;
              if (!bill.hBOL || bill.hBOL === bill.mBOL) nextBill.hBOL = v;
              setManifest({ bill: nextBill });
            }}
            placeholder={air ? 'e.g., 99912345675' : 'e.g., MAEU1234567890'}
            maxLength={air ? 13 : 50}
            hint={air ? '3-character airline prefix and 8-digit serial, as printed on the master air waybill.' : undefined}
            error={errors['bill.mBOL']}
          />
          <TextField
            label={air ? 'House AWB' : 'House BOL'}
            required
            value={bill.hBOL || ''}
            onChange={(v) =>
              setManifest({
                bill: { ...bill, hBOL: air ? awb(v) : v } as typeof bill,
              })
            }
            placeholder={air ? 'e.g., ABC123456789' : 'e.g., HCLA12345678'}
            maxLength={50}
            hint={
              air
                ? 'Up to 12 letters or digits. If there is no house air waybill, use the master AWB (we auto-fill it).'
                : 'If you have no separate house bill, use the Master BOL value (we auto-fill it).'
            }
            error={errors['bill.hBOL']}
          />
          {master && (
            <TextField
              label="Master bill issuer (SCAC)"
              value={bill.issuerCode || ''}
              onChange={(v) => setManifest({ bill: { ...bill, issuerCode: scac(v) } as typeof bill })}
              placeholder={master.issuer}
              maxLength={4}
              hint="Who issued the master bill. Leave blank when it is the carrier below."
              error={errors['bill.issuerCode']}
            />
          )}
          {(house || (isVesselEntry(value) && bill.type === 'H')) && (
            <TextField
              label="House bill issuer (SCAC)"
              required={!!house}
              value={bill.houseIssuerCode || ''}
              onChange={(v) => setManifest({ bill: { ...bill, houseIssuerCode: scac(v) } as typeof bill })}
              placeholder={house?.issuer}
              maxLength={4}
              hint="The forwarder or NVOCC that issued the house bill."
              error={errors['bill.houseIssuerCode']}
            />
          )}
        </div>
        {received.length > 0 && (
          <p className="mt-3 text-[13px] text-muted-foreground">CBP will receive {received.join(' and ')}.</p>
        )}
      </div>

      <div>
        <SectionHeader
          icon={<SectionIcon className="h-4 w-4 text-primary" />}
          title={air ? 'Airline & Port' : 'Carrier & Port'}
        />
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <TextField
            label={air ? 'IATA Carrier Code' : 'Carrier SCAC Code'}
            required
            value={carrier.code || ''}
            onChange={(v) =>
              setManifest({
                carrier: { ...carrier, code: v.toUpperCase() } as typeof carrier,
              })
            }
            placeholder={air ? 'BA' : 'MAEU'}
            maxLength={air ? 3 : 4}
            hint={air ? 'The airline\'s 2-character IATA code, e.g. BA or LH.' : 'Standard Carrier Alpha Code — 4 uppercase letters.'}
            error={errors['carrier.code']}
          />
          {isVesselEntry(value) && (
            <TextField
              label="Vessel name"
              required
              value={carrier.vesselName || ''}
              onChange={(v) => setManifest({ carrier: { ...carrier, vesselName: v.toUpperCase() } as typeof carrier })}
              placeholder="As the carrier gives it"
              maxLength={20}
              hint="The ship that brings the goods to the U.S. CBP takes 20 characters."
              error={errors['carrier.vesselName']}
            />
          )}
          <ComboboxField
            label="Port of Unlading"
            required
            value={ports.portOfUnlading || ''}
            onChange={(v) =>
              setManifest({
                ports: { ...ports, portOfUnlading: v } as typeof ports,
              })
            }
            options={ENTRY_PORTS}
            placeholder="Select port…"
            searchPlaceholder="Search by code or city…"
            hint="CBP Schedule D port where the cargo is unladen (4 digits)."
            error={errors['ports.portOfUnlading']}
          />
          <TextField
            label="Foreign Port of Lading"
            required={needsForeignPortOfLading(value)}
            value={ports.foreignPortOfLading || ''}
            onChange={(v) =>
              setManifest({
                ports: { ...ports, foreignPortOfLading: v.replace(/\D/g, '').slice(0, 5) || undefined } as typeof ports,
              })
            }
            placeholder="e.g., 57035"
            maxLength={5}
            hint="5-digit Schedule K code of the foreign port where the cargo was loaded. Required for vessel entries."
            error={errors['ports.foreignPortOfLading']}
          />
          <div className="grid grid-cols-2 gap-3">
            <TextField
              label="Quantity"
              required
              value={manifest.quantity || ''}
              onChange={(v) => setManifest({ quantity: v })}
              placeholder="100"
              type="number"
              error={errors.quantity}
            />
            <SelectField
              label="Qty UOM"
              required
              value={manifest.quantityUOM || ''}
              onChange={(v) => setManifest({ quantityUOM: v })}
              // A code stored before stays visible, so it can be seen and replaced.
              options={manifest.quantityUOM && !isManifestUnit(manifest.quantityUOM)
                ? [...QUANTITY_UOM, { value: manifest.quantityUOM, label: `${manifest.quantityUOM} (choose again)` }]
                : QUANTITY_UOM}
              error={errors.quantityUOM}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
