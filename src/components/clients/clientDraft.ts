/** The form's own copy of a client: plain text in every box. */
import { canonicalIorNumber } from '@/components/abi-wizard/validators';
import type { AchMethod, Client, ClientInput, ImporterNumberType, LegalForm } from '@/types/client';

export interface NumberRow { key: string; id?: string; number: string; nameOnFile: string; isMain: boolean }
export interface ContactRow { key: string; name: string; role: string; email: string; phone: string }
const TEXT = ['name', 'notes', 'address1', 'address2', 'city', 'state', 'postalCode', 'country', 'residentAgent', 'paymentType', 'payerUnitNumber', 'form5106Date'] as const;
type YesNo = '' | 'yes' | 'no';
/** How the payer pays CBP statements. Null: the form does not show it, and the save leaves it as it is. */
export interface PayDraft { achMethod: string; pms: YesNo; statementBranch: string; refund: YesNo; brokerPays: boolean }
export type ClientDraft = Record<(typeof TEXT)[number], string> & { legalForm: string; nonResident: boolean; form5106: YesNo; numbers: NumberRow[]; contacts: ContactRow[]; pay: PayDraft | null };
const yesNo = (v: boolean | null | undefined): YesNo => (v == null ? '' : v ? 'yes' : 'no');
const fromYesNo = (v: YesNo) => (v === '' ? null : v === 'yes');

let rows = 0;
/** Names a row while the form is open, so removing one does not mix up the others. */
const key = () => `row-${++rows}`;
export const newNumber = (isMain: boolean): NumberRow => ({ key: key(), number: '', nameOnFile: '', isMain });
export const newContact = (): ContactRow => ({ key: key(), name: '', role: '', email: '', phone: '' });

/** `statements`: the form shows how the payer pays statements (CBP_STATEMENTS). */
export function draftOf(client?: Client, statements = false): ClientDraft {
  return {
    ...(Object.fromEntries(TEXT.map((k) => [k, client?.[k] ?? (k === 'country' && !client ? 'US' : '')])) as Record<(typeof TEXT)[number], string>),
    legalForm: client?.legalForm ?? '',
    nonResident: client?.nonResident ?? false,
    form5106: client?.form5106OnFile == null ? '' : client.form5106OnFile ? 'yes' : 'no',
    numbers: client ? client.numbers.map((n) => ({ key: key(), id: n.id, number: n.number, nameOnFile: n.nameOnFile ?? '', isMain: n.isMain })) : [newNumber(true)],
    contacts: client?.contacts.map((c) => ({ key: key(), name: c.name, role: c.role ?? '', email: c.email ?? '', phone: c.phone ?? '' })) ?? [],
    pay: statements ? {
      achMethod: client?.achMethod ?? '', pms: yesNo(client?.pmsEnrolled), statementBranch: client?.statementBranch ?? '',
      refund: yesNo(client?.achRefundSetUp), brokerPays: client?.brokerPaysStatements ?? false,
    } : null,
  };
}

const blank = (row: object) => Object.entries(row).every(([k, v]) => k === 'key' || k === 'id' || k === 'isMain' || !String(v).trim());

/**
 * What to save. Rows left empty are not sent, so `rows` says which row on
 * screen each sent one was: the server names a wrong field by its place.
 */
export function inputOf(draft: ClientDraft): { input: ClientInput; rows: { numbers: string[]; contacts: string[] } } {
  const numbers = draft.numbers.filter((n) => !blank(n));
  const contacts = draft.contacts.filter((c) => !blank(c));
  const { legalForm, nonResident, form5106, numbers: _n, contacts: _c, pay, ...text } = draft;
  return {
    input: {
      ...(Object.fromEntries(Object.entries(text).map(([k, v]) => [k, v.trim() || null])) as unknown as Omit<ClientInput, 'numbers' | 'contacts'>),
      name: draft.name.trim(),
      legalForm: (legalForm || null) as LegalForm | null,
      nonResident,
      // Boxes that are not on screen any more are not saved.
      residentAgent: nonResident ? draft.residentAgent.trim() || null : null,
      form5106OnFile: form5106 === '' ? null : form5106 === 'yes',
      form5106Date: form5106 === 'yes' ? draft.form5106Date || null : null,
      numbers: numbers.map((n) => ({ ...(n.id && { id: n.id }), number: n.number.trim(), nameOnFile: n.nameOnFile.trim() || null, isMain: n.isMain })),
      contacts: contacts.map((c) => ({ name: c.name.trim(), role: c.role.trim() || null, email: c.email.trim() || null, phone: c.phone.trim() || null })),
      ...(pay && {
        achMethod: (pay.achMethod || null) as AchMethod | null, pmsEnrolled: fromYesNo(pay.pms), statementBranch: pay.statementBranch.trim().toUpperCase() || null,
        achRefundSetUp: fromYesNo(pay.refund), brokerPaysStatements: pay.brokerPays,
      }),
    },
    rows: { numbers: numbers.map((n) => n.key), contacts: contacts.map((c) => c.key) },
  };
}

/** The same, whatever the rows are called on screen. */
export const sameDraft = (a: ClientDraft, b: ClientDraft) => JSON.stringify(inputOf(a).input) === JSON.stringify(inputOf(b).input);

const KINDS: Record<ImporterNumberType, string> = { EI: 'IRS number (EIN)', ANI: 'CBP-assigned number', '34': 'Social Security number' };

/** How a typed number will be read. Nine digits without dashes can be an EIN or a Social Security number; the server takes them as an EIN only for a company. */
export function numberKind(raw: string, legalForm: string): string | null {
  if (/^\s*\d{9}\s*$/.test(raw) && ['', 'INDIVIDUAL', 'SOLE_PROPRIETOR'].includes(legalForm)) return null;
  const number = canonicalIorNumber(raw);
  if (!number) return null;
  return KINDS[/^\d{3}-/.test(number) ? '34' : /^\d{6}-/.test(number) ? 'ANI' : 'EI'];
}

/** A date typed half: the box reports it as empty, so it would be saved as "none". Puts the cursor there. */
export function unfinishedDate(form: HTMLFormElement): boolean {
  const box = [...form.elements].find((el): el is HTMLInputElement => el instanceof HTMLInputElement && el.validity.badInput);
  box?.focus();
  return !!box;
}
export const FINISH_DATE = 'Not saved. Finish the date you started, or clear it.';
