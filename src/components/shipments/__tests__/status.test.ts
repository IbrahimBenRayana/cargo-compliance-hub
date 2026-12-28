import { describe, it, expect } from 'vitest';
import { canAmend, lateness, refOf, statusOf } from '../status';

describe('statusOf', () => {
  it('shows an amendment CBP has not answered as sent, not as done', () => {
    expect(statusOf('amended')).toMatchObject({ word: 'Amendment sent', tone: 'info' });
  });
});

describe('refOf', () => {
  it('names a shipment by its bill, and never by its id', () => {
    expect(refOf({ houseBol: 'H1', masterBol: 'M1' })).toBe('H1');
    expect(refOf({ houseBol: null, masterBol: 'M1' })).toBe('M1');
    expect(refOf({ houseBol: '', masterBol: null })).toBe('No bill number yet');
  });
});

describe('lateness', () => {
  const NOW = Date.parse('2026-11-11T12:00:00.000Z');
  const f = (over = {}) => ({ filingType: 'ISF-10', status: 'rejected', cutoff: { at: '2026-11-11T11:00:00.000Z', basis: 'LADING' }, ...over }) as Parameters<typeof lateness>[0];
  it('covers drafts and rejected ISFs past their cutoff, and nothing CBP already has', () => {
    expect(lateness(f(), NOW)).toBe('late');
    expect(lateness(f({ status: 'draft', cutoff: { at: '2026-11-11T11:00:00.000Z', basis: 'ETD_ESTIMATE' } }), NOW)).toBe('maybe');
    expect(lateness(f({ status: 'accepted' }), NOW)).toBeNull();
    expect(lateness(f({ cutoff: { at: '2026-11-11T13:00:00.000Z', basis: 'LADING' } }), NOW)).toBeNull();
  });
});

describe('canAmend', () => {
  it('is only for an ISF CBP holds with nothing still unanswered', () => {
    expect(canAmend({ status: 'accepted', cbpState: 'ON_FILE', pendingAction: null })).toBe(true);
    expect(canAmend({ status: 'accepted', cbpState: 'ON_FILE', pendingAction: 'DELETE' })).toBe(false);
    expect(canAmend({ status: 'amended', cbpState: 'ON_FILE', pendingAction: 'REPLACE' })).toBe(false);
    expect(canAmend({ status: 'accepted', cbpState: 'NOT_ON_FILE', pendingAction: null })).toBe(false);
    expect(canAmend({ status: 'amended', cbpState: 'NOT_ON_FILE', pendingAction: null, ccFilingId: 'cc1' })).toBe(true);
  });
});
