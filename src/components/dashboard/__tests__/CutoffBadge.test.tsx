import { it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.hoisted(() => { process.env.TZ = 'America/New_York'; });
import { CutoffBadge, SummaryDueBadge } from '../CutoffBadge';
import { StatusBadge } from '@/components/StatusBadge';

it('names the time zone of the cutoff', () => {
  const at = '2025-12-10T15:00:00.000Z';
  const { container } = render(<CutoffBadge at={at} basis="LADING" now={Date.parse('2025-12-09T15:00:00.000Z')} />);
  expect(container.querySelector('time')!.title).toMatch(/Dec 10(, 2025)?, 10:00 AM EST/);
});

it('does not say an amendment is done while CBP has not answered it', () => {
  render(<StatusBadge status="amended" />);
  expect(screen.getByText('Amendment sent')).toBeInTheDocument();
});

it.each([
  ['2027-01-20T12:00:00Z', 'Jan 25'],
  ['2027-01-26T02:00:00Z', 'Today'], // still the 25th in New York
  ['2027-01-26T12:00:00Z', 'Jan 25, late'],
])('shows the day a summary is due, at %s', (now, text) => {
  const { container } = render(<SummaryDueBadge at="2027-01-26T04:59:59.999Z" tone="soon" now={Date.parse(now)} />);
  expect(container.querySelector('time')).toHaveTextContent(new RegExp(`^${text}$`));
  expect(container.querySelector('time')!.title).toBe('Summary due by Jan 25, 2027');
});
