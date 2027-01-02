/**
 * Step 2 — Importer of Record, Bond, and Payment.
 */
import { Building2, Landmark } from '@/components/icons';
import type { ABIDocumentDraft, AbiDocument } from '@/api/client';
import { BOND_TYPES, PAYMENT_TYPE_CODES, STATEMENT_MONTHS } from '@/data/abiEnums';
import {
  DateField,
  SectionHeader,
  SelectField,
  TextField,
} from './shared';
import { ClientPicker } from '@/components/clients/ClientPicker';
import { fillEntry, paymentTypeChange } from '@/lib/clientFill';
import { useCurrentUser } from '@/hooks/useAuth';
import { StatementSuggestion } from './StatementSuggestion';
import { easternToday, PRINT_DATE_WORKING_DAYS, shownDay, suggestedPrintDate, suggestedStatementMonth } from '@/lib/statementDates';
import IorDeclarationFields from './IorDeclarationFields';
import { iorNumberChange, TAXID_HINT } from './validators';

interface Props {
  value: ABIDocumentDraft;
  onChange: (patch: ABIDocumentDraft) => void;
  doc?: AbiDocument;
  errors?: Record<string, string>;
}

export default function Step2ImporterBond({ value, onChange, errors = {} }: Props) {
  const ior = value.ior || {};
  const bond = value.bond || {};
  const payment = value.payment || {};
  // Suggested statement dates and the branch (docs/specs/cbp-ach.md), while CBP_STATEMENTS shows them.
  const statements = useCurrentUser().data?.features?.cbpStatements === true;
  const today = easternToday();
  const printDate = suggestedPrintDate(value.dates?.entryDate, today);
  const month = suggestedStatementMonth(value.dates?.entryDate, today);
  const monthName = (mm: string) => new Date(Date.UTC(2000, Number(mm) - 1, 1)).toLocaleDateString('en-US', { month: 'long', timeZone: 'UTC' });

  const setIor = (patch: Partial<NonNullable<ABIDocumentDraft['ior']>>) =>
    onChange({ ior: { ...ior, ...patch } as ABIDocumentDraft['ior'] });

  const setBond = (patch: Partial<NonNullable<ABIDocumentDraft['bond']>>) =>
    onChange({ bond: { ...bond, ...patch } as ABIDocumentDraft['bond'] });

  const setPayment = (
    patch: Partial<NonNullable<ABIDocumentDraft['payment']>>,
  ) =>
    onChange({
      payment: { ...payment, ...patch } as ABIDocumentDraft['payment'],
    });

  return (
    <div className="space-y-8">
      <ClientPicker
        clientId={value.clientId}
        number={(ior.brokerActingAsIor ? ior.principalOnPoa : ior.number) ?? ''}
        asPrincipal={ior.brokerActingAsIor}
        onChoose={(file, before, numberId) => {
          if (!file) return onChange({ clientId: null });
          const { patch, report } = fillEntry(value, { file, before, numberId });
          onChange({ clientId: file.client.id, ...patch });
          return report;
        }}
      />

      <div>
        <SectionHeader
          icon={<Building2 className="h-4 w-4 text-primary" />}
          title="Importer of Record (IOR)"
          description="Party legally responsible for payment of duties and taxes."
        />
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <TextField
            label="IOR Number"
            required
            value={ior.number || ''}
            onChange={(v) => setIor(iorNumberChange(ior, v.toUpperCase()))}
            placeholder="12-3456789"
            maxLength={12}
            hint={TAXID_HINT}
            error={errors['ior.number']}
          />
          <TextField
            label="IOR Name"
            required
            value={ior.name || ''}
            onChange={(v) => setIor({ name: v })}
            placeholder="e.g., Acme Imports Inc"
            maxLength={35}
            hint="Max 35 characters. No periods — CBP rejects them."
            error={errors['ior.name']}
          />
        </div>
      </div>

      <IorDeclarationFields ior={ior} setIor={setIor} errors={errors} />

      <div>
        <SectionHeader
          icon={<Landmark className="h-4 w-4 text-primary" />}
          title="Bond"
          description="Customs bond that secures payment of duties and fees."
        />
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <SelectField
            label="Bond Type"
            required
            value={bond.type || ''}
            onChange={(v) => setBond({ type: v as '8' | '9', ...(v === '8' && { stbAmount: undefined }) })}
            options={BOND_TYPES}
            hint="Continuous (8) or single transaction (9)."
            error={errors['bond.type']}
          />
          <TextField
            label="Bond Tax ID"
            required
            value={bond.taxId || ''}
            onChange={(v) => setBond({ taxId: v })}
            placeholder="EIN of the bond holder"
            maxLength={15}
            hint="Tax ID of the party holding the bond. Often the same as the IOR."
            error={errors['bond.taxId']}
          />
          <TextField
            label="Surety Code"
            required
            value={bond.suretyCode || ''}
            onChange={(v) => setBond({ suretyCode: v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 3) })}
            placeholder="e.g., 050, 211"
            maxLength={3}
            hint="CBP-issued code identifying the surety company that backs this bond (different from your tax ID)."
            error={errors['bond.suretyCode']}
          />
          {bond.type === '9' && (
            <TextField
              label="Bond Amount (USD)"
              required
              type="number"
              value={bond.stbAmount ? String(bond.stbAmount) : ''}
              onChange={(v) => setBond({ stbAmount: v === '' ? undefined : Math.round(Number(v)) })}
              hint="The single transaction bond's amount, in whole dollars, as written by the surety."
              error={errors['bond.stbAmount']}
            />
          )}
        </div>
      </div>

      <div>
        <SectionHeader
          icon={<Landmark className="h-4 w-4 text-primary" />}
          title="Payment"
          description="How duties and fees will be paid to CBP."
        />
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <SelectField
            label="Payment Type Code"
            required
            value={
              payment.typeCode !== undefined && payment.typeCode !== null
                ? String(payment.typeCode)
                : ''
            }
            onChange={(v) => setPayment(paymentTypeChange(Number(v)))}
            options={PAYMENT_TYPE_CODES}
            hint="ABI payment method code."
            error={errors['payment.typeCode']}
          />
          {payment.typeCode !== undefined && payment.typeCode !== null && payment.typeCode !== 1 && (
            <div>
              <DateField
                label="Preliminary Statement Date"
                required
                value={payment.preliminaryStatementDate || ''}
                onChange={(v) => setPayment({ preliminaryStatementDate: v })}
                hint="The weekday CBP prints the preliminary statement this entry joins."
                error={errors['payment.preliminaryStatementDate']}
              />
              {statements && printDate && payment.preliminaryStatementDate !== printDate && (
                <StatementSuggestion
                  text={`Suggested: ${shownDay(printDate)}, the ${PRINT_DATE_WORKING_DAYS}th working day after ${value.dates?.entryDate ? 'the entry date' : 'today'}.`}
                  onUse={() => setPayment({ preliminaryStatementDate: printDate })}
                />
              )}
            </div>
          )}
          {(payment.typeCode === 6 || payment.typeCode === 7 || payment.typeCode === 8) && (
            <div>
              <SelectField
                label="Statement Month"
                required
                value={payment.periodicStatementMonth || ''}
                onChange={(v) => setPayment({ periodicStatementMonth: v })}
                options={STATEMENT_MONTHS}
                hint="The month of the periodic monthly statement that pays this entry."
                error={errors['payment.periodicStatementMonth']}
              />
              {statements && payment.periodicStatementMonth !== month && (
                <StatementSuggestion
                  text={`Suggested: ${monthName(month)}, the month after ${value.dates?.entryDate ? 'the entry month' : 'this one'}.`}
                  onUse={() => setPayment({ periodicStatementMonth: month })}
                />
              )}
            </div>
          )}
          {statements && payment.typeCode !== undefined && payment.typeCode !== null && payment.typeCode !== 1 && (
            <TextField
              label="Statement Branch"
              value={payment.statementBranch || ''}
              onChange={(v) => setPayment({ statementBranch: v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 2) || undefined })}
              maxLength={2}
              hint="Only when CBP approved a client branch for this importer at the port. From the client's file when it has one."
              error={errors['payment.statementBranch']}
            />
          )}
        </div>
      </div>
    </div>
  );
}
