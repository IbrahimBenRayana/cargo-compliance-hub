/**
 * How the payer of a client's statements pays CBP (docs/specs/cbp-ach.md).
 * Only what is needed to pick the right payment type and to refuse a send
 * that would fail: bank details stay with CBP and the payer's bank.
 */
import { Checkbox } from '@/components/ui/checkbox';
import type { PayDraft } from './clientDraft';
import { PickField, TextField } from './fields';

const METHODS = [
  { value: 'DEBIT', label: 'ACH Debit: CBP takes it from the account' },
  { value: 'CREDIT', label: 'ACH Credit: the payer sends it to CBP' },
  { value: 'NONE', label: 'Not set up for ACH' },
];
const YES_NO = [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }];

export function StatementPayment({ pay, onChange, errors }: { pay: PayDraft; onChange: (change: Partial<PayDraft>) => void; errors: Record<string, string> }) {
  return (
    <>
      <div className="sm:col-span-6">
        <label className="flex w-fit items-center gap-2 text-[13px]">
          <Checkbox className="rounded-[4px]" checked={pay.brokerPays} onCheckedChange={(v) => onChange({ brokerPays: v === true })} />
          We pay this client’s statements under our own payer unit number
        </label>
      </div>
      <PickField label="ACH payment" className="sm:col-span-4" options={METHODS} value={pay.achMethod} onChange={(v) => onChange({ achMethod: v })} error={errors.achMethod} />
      <TextField
        label="Statement branch" mono className="sm:col-span-2" hint="2 letters or digits, if you use them"
        value={pay.statementBranch} onChange={(v) => onChange({ statementBranch: v.toUpperCase().slice(0, 2) })} error={errors.statementBranch}
      />
      <PickField label="In periodic monthly statements" className="sm:col-span-3" empty="Not checked" options={YES_NO} value={pay.pms} onChange={(v) => onChange({ pms: v as PayDraft['pms'] })} error={errors.pmsEnrolled} />
      <PickField label="Refunds by ACH set up" className="sm:col-span-3" empty="Not checked" options={YES_NO} value={pay.refund} onChange={(v) => onChange({ refund: v as PayDraft['refund'] })} error={errors.achRefundSetUp} />
    </>
  );
}
