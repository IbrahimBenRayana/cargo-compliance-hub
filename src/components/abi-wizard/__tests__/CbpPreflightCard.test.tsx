import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { CbpPreflightCard } from '../CbpPreflightCard';

vi.mock('@/api/client', () => ({ abiDocumentsApi: { preflight: vi.fn().mockResolvedValue({
  ready: false, error: 'This entry does not meet CBP rules yet.', issues: [
    { record: 'IorRule', field: 'ior.usIorAttested', message: 'Confirm on the Importer step that this importer meets 19 CFR 110.2.' },
    { record: '40-Record', field: 'countryOfOrigin', message: 'mandatory field missing' },
  ],
}) } }));

it('names the field only when the message does not say it in words', async () => {
  render(<QueryClientProvider client={new QueryClient()}><CbpPreflightCard docId="e1" /></QueryClientProvider>);
  expect(await screen.findByText(/Confirm on the Importer step/)).toBeInTheDocument();
  expect(screen.queryByText('ior.usIorAttested')).toBeNull();
  expect(screen.getByText('countryOfOrigin')).toBeInTheDocument();
});
