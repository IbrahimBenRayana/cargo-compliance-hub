/** 19 CFR 110.2 in short, and the kinds of records CBP names for this check. */
import type { ImporterCheck, ImporterRecord } from '@/types/client';

const COMPANY = 'It is located in the United States and organized under U.S. law, and';
export const BASES: Record<NonNullable<ImporterCheck['basis']>, { label: string; means: string }> = {
  INDIVIDUAL: { label: 'Person: U.S. citizen or permanent resident', means: 'A U.S. citizen or lawful permanent resident.' },
  OWNERSHIP: { label: 'Company: at least 51% owned by U.S. citizens or permanent residents', means: `${COMPANY} U.S. citizens or lawful permanent residents are at least 51% of its beneficial owners and control it.` },
  PROPERTY: { label: 'Company: directly owns U.S. real property', means: `${COMPANY} it directly owns a significant amount of U.S. real property, with no mortgage, lien or other claim on it.` },
};
export const RECORDS: Record<ImporterRecord, { label: string; short: string }> = {
  IDENTITY: { label: 'Proof of citizenship or permanent residence', short: 'proof of citizenship or permanent residence' },
  FORMATION: { label: 'Company registration or charter', short: 'company registration or charter' },
  OWNERSHIP: { label: 'Ownership records, such as a share ledger', short: 'ownership records' },
  FINANCIAL: { label: 'Financial statements or tax returns', short: 'financial statements or tax returns' },
  BANK: { label: 'Bank statements', short: 'bank statements' },
  PROPERTY: { label: 'Property deeds or other titles', short: 'property deeds or other titles' },
  ADDRESS: { label: 'Proof of its U.S. address, such as a lease', short: 'proof of its U.S. address' },
  PURCHASES: { label: 'Purchase receipts or invoices', short: 'purchase receipts or invoices' },
  OTHER: { label: 'Something else', short: 'something else' },
};
