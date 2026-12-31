import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { OrgStatementPayer } from '@/api/client';

const api = vi.hoisted(() => ({ setStatementPayer: vi.fn() }));
vi.mock('@/api/client', () => ({ organizationApi: api }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
import { StatementPayerCard } from '../StatementPayerCard';

const SAVED: OrgStatementPayer = { achMethod: 'DEBIT', pmsEnrolled: false, statementBranch: '01', achRefundSetUp: true, payerUnitNumber: '••••17' };
const show = (canEdit: boolean) => render(<QueryClientProvider client={new QueryClient()}><StatementPayerCard statements={SAVED} canEdit={canEdit} /></QueryClientProvider>);
const box = (label: string) => screen.getByLabelText(label) as HTMLInputElement;

beforeEach(() => vi.clearAllMocks());

describe('paying your statements', () => {
  it('shows the number as ••••17 and sends it back as it came when only the rest changed', async () => {
    api.setStatementPayer.mockResolvedValue({ statements: { ...SAVED, pmsEnrolled: true } });
    show(true);
    expect(box('Payer unit number').value).toBe('••••17');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.change(box('In periodic monthly statements'), { target: { value: 'yes' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.setStatementPayer).toHaveBeenCalledWith({ achMethod: 'DEBIT', pmsEnrolled: true, statementBranch: '01', achRefundSetUp: true, payerUnitNumber: '••••17' }));
  });

  it('marks the field the server refused', async () => {
    api.setStatementPayer.mockRejectedValue(Object.assign(new Error('x'), { body: { code: 'INVALID', issues: [{ field: 'payerUnitNumber', message: 'A payer unit number has 6 digits.' }] } }));
    show(true);
    fireEvent.change(box('Payer unit number'), { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(box('Payer unit number')).toHaveAccessibleDescription('A payer unit number has 6 digits.'));
  });

  it('cannot be changed by an operator or viewer', () => {
    show(false);
    expect(box('Payer unit number')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.getByText('Only an owner or admin changes these.')).toBeInTheDocument();
  });
});
