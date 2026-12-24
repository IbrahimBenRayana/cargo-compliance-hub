/** The client mirror of server/src/services/abiWrite.ts isEntryEditable: opening the form by its address must agree. */
import { describe, it, expect } from 'vitest';
import { isEntryEditable } from '@/lib/entryLifecycle';

const doc = (over: object) => ({ status: 'ACCEPTED', cbpState: 'ON_FILE', pendingAction: null, lastTransmissionId: 't', ...over }) as Parameters<typeof isEntryEditable>[0];

describe('isEntryEditable', () => {
  it('allows a change to an entry CBP holds', () => expect(isEntryEditable(doc({}))).toBe(true));
  it('refuses an entry CBP cancelled, though CBP once held it', () => expect(isEntryEditable(doc({ status: 'CANCELLED' }))).toBe(false));
});
