import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FdaSuggestion } from '@/api/client';

const { suggestProductCode, recordSuggestionChoice } = vi.hoisted(() => ({ suggestProductCode: vi.fn(), recordSuggestionChoice: vi.fn() }));
vi.mock('@/api/client', () => ({ fdaApi: { suggestProductCode, recordSuggestionChoice } }));

import { ProductCodeSuggestions } from '../ProductCodeSuggestions';

const base = { model: 'gpt-x', verifyModel: 'gpt-x', version: 'fda-suggest-3', intendedUse: null, questions: [] };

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
      { code: '16A--04', complete: false, description: 'Bass', evidence: ['SEABASS'], confidence: 'high' },
      { code: '80F--MF', complete: true, description: 'Syringe, Piston', evidence: [], confidence: 'check' },
    ] });
    expect(suggestProductCode).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Suggest a code/ }));
    expect(await screen.findByText(/from: .SEABASS./)).toBeTruthy();
    expect(screen.getByText('Check')).toBeTruthy();
    // The two middle letters are still to be chosen, and the chip says so.
    expect(screen.getByText('16A··04')).toBeTruthy();
    expect(screen.getByText('80F--MF')).toBeTruthy();
    expect(onPick).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Bass'));
    expect(onPick).toHaveBeenCalledWith({ code: '16A--04', complete: false, source: 'ai', model: 'gpt-x', version: 'fda-suggest-3', shown: ['16A--04', '80F--MF'] });
    expect(recordSuggestionChoice).toHaveBeenCalledWith({ chosen: '16A--04', shown: ['16A--04', '80F--MF'], model: 'gpt-x', version: 'fda-suggest-3' });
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
