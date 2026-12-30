import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FdaSuggestion } from '@/api/client';

const { suggestProductCode, recordSuggestionChoice } = vi.hoisted(() => ({ suggestProductCode: vi.fn(), recordSuggestionChoice: vi.fn() }));
vi.mock('@/api/client', () => ({ fdaApi: { suggestProductCode, recordSuggestionChoice } }));

import { ProductCodeSuggestions } from '../ProductCodeSuggestions';

const base = { model: 'gpt-x', verifyModel: 'gpt-x', version: 'fda-suggest-2', intendedUse: null, questions: [] };

function show(result: FdaSuggestion, props: Partial<Parameters<typeof ProductCodeSuggestions>[0]> = {}) {
  suggestProductCode.mockResolvedValue(result);
  const onPick = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ProductCodeSuggestions description="FROZEN SEABASS FILLETS" program="FOO" onPick={onPick} {...props} />
    </QueryClientProvider>,
  );
  return onPick;
}

beforeEach(() => {
  suggestProductCode.mockReset();
  recordSuggestionChoice.mockReset().mockResolvedValue({ ok: true });
});

describe('ProductCodeSuggestions', () => {
  it('asks only when the user does, and fills nothing until a chip is picked', async () => {
    const onPick = show({ ...base, status: 'suggested', chips: [
      { code: '16A--04', description: 'Bass', evidence: ['SEABASS'], confidence: 'high' },
      { code: '16A--99', description: 'Fish, N.E.C.', evidence: [], confidence: 'check' },
    ] });
    expect(suggestProductCode).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Suggest a code/ }));
    expect(await screen.findByText(/from: .SEABASS./)).toBeTruthy();
    expect(screen.getByText('Check')).toBeTruthy();
    expect(onPick).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Bass'));
    expect(onPick).toHaveBeenCalledWith({ code: '16A--04', source: 'ai', model: 'gpt-x', version: 'fda-suggest-2', shown: ['16A--04', '16A--99'] });
    expect(recordSuggestionChoice).toHaveBeenCalledWith({ chosen: '16A--04', shown: ['16A--04', '16A--99'], model: 'gpt-x', version: 'fda-suggest-2' });
  });

  it('shows our question instead of a guess', async () => {
    show({ ...base, status: 'needs_detail', chips: [], questions: [{ code: 'what_product', text: 'What exactly is the product?' }] });
    fireEvent.click(screen.getByRole('button', { name: /Suggest a code/ }));
    expect(await screen.findByText('What exactly is the product?')).toBeTruthy();
  });

  it('waits for a program and a description', () => {
    show({ ...base, status: 'no_match', chips: [] }, { program: undefined });
    expect(screen.getByRole('button', { name: /Suggest a code/ })).toHaveProperty('disabled', true);
  });
});
