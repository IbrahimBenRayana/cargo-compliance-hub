import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render as draw, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ABIDocumentDraft } from '@/api/client';

const auth = vi.hoisted(() => ({ statements: true }));
vi.mock('@/hooks/useAuth', () => ({ useCurrentUser: () => ({ data: { role: 'owner', features: { cbpStatements: auth.statements, clientFiles: false } } }) }));
vi.mock('@/components/clients/ClientPicker', () => ({ ClientPicker: () => null }));
import Step2ImporterBond from '../Step2ImporterBond';

const render = (ui: React.ReactElement) => draw(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);
let latest: ABIDocumentDraft;
function Harness({ initial }: { initial: ABIDocumentDraft }) {
  const [draft, setDraft] = useState(initial);
  latest = draft;
  return <Step2ImporterBond value={draft} onChange={(patch) => setDraft((d) => ({ ...d, ...patch }))} />;
}

beforeEach(() => {
  auth.statements = true;
  vi.useFakeTimers({ toFake: ['Date'] });
  // Monday Jan 4 2027, 10:00 in New York.
  vi.setSystemTime(new Date('2027-01-04T15:00:00Z'));
});
afterEach(() => vi.useRealTimers());

describe('paying an entry by statement', () => {
  it('suggests the 7th working day after entry, and sets it only when asked', () => {
    render(<Harness initial={{ dates: { entryDate: '20270111' }, payment: { typeCode: 3 } }} />);
    expect(screen.getByText('Suggested: Thu, Jan 21, the 7th working day after the entry date.')).toBeTruthy();
    expect(latest.payment?.preliminaryStatementDate).toBeUndefined();
    fireEvent.click(screen.getByRole('button', { name: 'Use it' }));
    expect(latest.payment?.preliminaryStatementDate).toBe('20270121');
    expect(screen.queryByText(/^Suggested:/)).toBeNull();
  });

  it('suggests the month after the entry month for a periodic monthly type', () => {
    render(<Harness initial={{ dates: { entryDate: '20270111' }, payment: { typeCode: 7, preliminaryStatementDate: '20270121' } }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Use it' }));
    expect(latest.payment?.periodicStatementMonth).toBe('02');
  });

  it('takes a statement branch of two letters or digits', () => {
    render(<Harness initial={{ payment: { typeCode: 3 } }} />);
    fireEvent.change(screen.getByLabelText(/Statement Branch/), { target: { value: 'a-1x' } });
    expect(latest.payment?.statementBranch).toBe('A1');
  });

  it('while statements are off, neither suggestions nor the branch show', () => {
    auth.statements = false;
    render(<Harness initial={{ dates: { entryDate: '20270111' }, payment: { typeCode: 7 } }} />);
    expect(screen.queryByText(/^Suggested:/)).toBeNull();
    expect(screen.queryByLabelText(/Statement Branch/)).toBeNull();
  });
});
