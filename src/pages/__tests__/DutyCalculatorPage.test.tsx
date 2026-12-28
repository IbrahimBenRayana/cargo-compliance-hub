/** A battery's HTS code can also cover auto parts: the calculator asks, rather than charging 25% unasked. */
import { beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import DutyCalculatorPage from '../DutyCalculatorPage';

const { calculate } = vi.hoisted(() => ({ calculate: vi.fn() }));
vi.mock('@/hooks/useDutyCalculation', async () => {
  const { useState } = await import('react');
  const useCalc = () => {
    const [data, setData] = useState<unknown>();
    return { data, isPending: false, reset: () => setData(undefined), mutateAsync: async (body: unknown) => { const d = { data: calculate(body) }; setData(d); return d; } };
  };
  return { useDutyCalculate: useCalc, useAIDutyCalculate: useCalc };
});
vi.mock('@/components/duty-calc/SourcePicker', () => ({ SourcePicker: () => null, ProvenanceChip: () => null }));

const AUTO = { hts: '99039405', name: 'AUTO PRT', duty: 2500, dutyPercentage: 25, section: 'auto-parts', program: 'Section 232 - Automobiles and Auto Parts', kind: 'DUTY' };
const answer = (exempt: boolean, autoCode = true) => ({
  currency: 'USD', summary: { totalDutiesFees: exempt || !autoCode ? 4090 : 5340 },
  items: [{
    classification: { hts: '8507600090', name: 'Batteries' }, totalDutiable: 10000, duty: 340, subheadingDuties: 2500, userFee: 0,
    subheadings: exempt || !autoCode ? [] : [AUTO],
    tariffAdjustments: exempt || !autoCode ? [] : [{ type: 'CLAIMABLE', flag: 'isAutoPartExempt', value: true, label: 'Auto parts exemption', saving: 1250 }],
  }],
});

async function calculateBattery() {
  render(<DutyCalculatorPage />);
  fireEvent.change(screen.getByPlaceholderText('7320.20.1000'), { target: { value: '8507600090' } });
  fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '10000' } });
  fireEvent.change(screen.getByPlaceholderText('What the goods are'), { target: { value: 'Battery pack' } });
  fireEvent.click(screen.getByRole('button', { name: 'Calculate duties' }));
}

beforeEach(() => {
  vi.clearAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
  calculate.mockImplementation((body: { items: { isAutoPartExempt?: boolean }[] }) => answer(!!body.items[0].isAutoPartExempt));
});

it('asks before it shows a total', async () => {
  await calculateBattery();
  expect(await screen.findByRole('group', { name: /Are the goods on line 1 auto parts/ })).toBeInTheDocument();
  expect(screen.queryByText('$5,340.00')).not.toBeInTheDocument();
});

it('works it out again without the auto parts tariff on a no', async () => {
  await calculateBattery();
  fireEvent.click(await screen.findByRole('radio', { name: 'No' }));
  fireEvent.click(screen.getByRole('button', { name: 'Show the estimate' }));
  expect(await screen.findByText('$4,090.00')).toBeInTheDocument();
  expect(calculate.mock.calls[1][0].items[0]).toMatchObject({ hts: '8507600090', isAutoPartExempt: true });
  expect(screen.getByText(/Estimated duties/)).toBeInTheDocument();
});

it('keeps the tariff on a yes, without calculating again', async () => {
  await calculateBattery();
  fireEvent.click(await screen.findByRole('radio', { name: 'Yes' }));
  fireEvent.click(screen.getByRole('button', { name: 'Show the estimate' }));
  expect(await screen.findByText('$5,340.00')).toBeInTheDocument();
  expect(calculate).toHaveBeenCalledTimes(1);
});

it('asks again when the code changes', async () => {
  await calculateBattery();
  fireEvent.click(await screen.findByRole('radio', { name: 'Yes' }));
  fireEvent.click(screen.getByRole('button', { name: 'Show the estimate' }));
  await screen.findByText('$5,340.00');
  fireEvent.change(screen.getByPlaceholderText('7320.20.1000'), { target: { value: '8507600030' } });
  fireEvent.click(screen.getByRole('button', { name: 'Calculate duties' }));
  expect(await screen.findByRole('group', { name: /line 1 auto parts/ })).toBeInTheDocument();
});

it('asks nothing when the code raises no such question', async () => {
  calculate.mockImplementation(() => answer(false, false));
  await calculateBattery();
  await waitFor(() => expect(screen.getByText('$4,090.00')).toBeInTheDocument());
  expect(screen.queryByRole('radio', { name: 'No' })).not.toBeInTheDocument();
});

it('promises no tariff that has ended', () => {
  render(<DutyCalculatorPage />);
  expect(document.body.textContent).not.toMatch(/IEEPA|reciprocal/i);
});
