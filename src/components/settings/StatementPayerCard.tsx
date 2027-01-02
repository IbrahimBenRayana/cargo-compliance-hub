import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { organizationApi, type OrgStatementPayer } from '@/api/client';
import { PickField, TextField } from '@/components/clients/fields';

const PANEL = 'overflow-hidden rounded-xl border border-border/70 bg-card shadow-card';
const METHODS = [
  { value: 'DEBIT', label: 'ACH Debit: CBP takes it from the account' },
  { value: 'CREDIT', label: 'ACH Credit: we send it to CBP' },
  { value: 'NONE', label: 'Not set up for ACH' },
];
const YES_NO = [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }];
const yesNo = (v: boolean | null) => (v == null ? '' : v ? 'yes' : 'no');
const fromYesNo = (v: string) => (v === '' ? null : v === 'yes');

interface Draft { achMethod: string; pms: string; statementBranch: string; refund: string; payerUnitNumber: string }
const draftOf = (s: OrgStatementPayer): Draft => ({
  achMethod: s.achMethod ?? '', pms: yesNo(s.pmsEnrolled), statementBranch: s.statementBranch ?? '', refund: yesNo(s.achRefundSetUp), payerUnitNumber: s.payerUnitNumber ?? '',
});

/**
 * How the company pays the statements it files under its own filer code
 * (types 2 and 6). The payer unit number is shown as ••••12; bank details
 * stay with CBP and the bank. Owners and admins change it.
 */
export function StatementPayerCard({ statements, canEdit }: { statements: OrgStatementPayer; canEdit: boolean }) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState(() => draftOf(statements));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (change: Partial<Draft>) => setDraft((d) => ({ ...d, ...change }));
  const dirty = JSON.stringify(draft) !== JSON.stringify(draftOf(statements));

  const save = useMutation({
    mutationFn: () => organizationApi.setStatementPayer({
      achMethod: (draft.achMethod || null) as OrgStatementPayer['achMethod'], pmsEnrolled: fromYesNo(draft.pms), statementBranch: draft.statementBranch.trim() || null,
      achRefundSetUp: fromYesNo(draft.refund), payerUnitNumber: draft.payerUnitNumber.trim() || null,
    }),
    onSuccess: ({ statements: saved }) => {
      setErrors({});
      setDraft(draftOf(saved));
      queryClient.setQueryData(['org', 'cbp'], (old: any) => (old ? { ...old, cbp: { ...old.cbp, statements: saved } } : old));
      toast.success('Statement payment saved');
    },
    onError: (err: any) => {
      setErrors(Object.fromEntries((err?.body?.issues ?? []).map((i: { field: string; message: string }) => [i.field, i.message])));
      toast.error(err?.body?.code === 'INVALID' ? 'Not saved. Check the fields marked.' : err instanceof Error ? err.message : 'Could not save');
    },
  });

  return (
    <section aria-labelledby="statement-payer-title" className={PANEL}>
      <div className="px-5 py-3.5">
        <h2 id="statement-payer-title" className="text-[14px] font-semibold">Paying your statements</h2>
        <p className="text-[13px] text-muted-foreground">How you pay CBP for statements under your own filer code. Your bank details stay with CBP and your bank.</p>
      </div>
      <form
        className="border-t border-border/70 px-5 py-4"
        onSubmit={(e) => { e.preventDefault(); save.mutate(); }}
      >
        <fieldset disabled={!canEdit || save.isPending} className="grid gap-4 sm:grid-cols-6">
          <PickField label="ACH payment" className="sm:col-span-4" options={METHODS} value={draft.achMethod} onChange={(v) => set({ achMethod: v })} error={errors.achMethod} />
          <TextField
            label="Payer unit number" mono className="sm:col-span-2" value={draft.payerUnitNumber} onChange={(v) => set({ payerUnitNumber: v })} error={errors.payerUnitNumber}
            hint={draft.payerUnitNumber.startsWith('•') ? 'Type a new one to change it.' : '6 digits, from CBP'}
          />
          <PickField label="In periodic monthly statements" className="sm:col-span-2" empty="Not checked" options={YES_NO} value={draft.pms} onChange={(v) => set({ pms: v })} error={errors.pmsEnrolled} />
          <PickField label="Refunds by ACH set up" className="sm:col-span-2" empty="Not checked" options={YES_NO} value={draft.refund} onChange={(v) => set({ refund: v })} error={errors.achRefundSetUp} />
          <TextField
            label="Statement branch" mono className="sm:col-span-2" hint="2 letters or digits, if you use them"
            value={draft.statementBranch} onChange={(v) => set({ statementBranch: v.toUpperCase().slice(0, 2) })} error={errors.statementBranch}
          />
        </fieldset>
        {canEdit ? (
          <div className="mt-4 flex justify-end"><Button type="submit" size="sm" disabled={!dirty || save.isPending}>Save</Button></div>
        ) : (
          <p className="mt-3 text-[12px] text-muted-foreground">Only an owner or admin changes these.</p>
        )}
      </form>
    </section>
  );
}
