import { it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.hoisted(() => { process.env.TZ = 'America/New_York'; });
import { CutoffBadge } from '../CutoffBadge';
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
