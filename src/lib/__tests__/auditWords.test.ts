import { describe, it, expect } from 'vitest';
import { auditWords } from '../auditWords';

describe('auditWords', () => {
  it('says what happened in plain words', () => {
    expect(auditWords('user.login_mfa_pending')).toBe('Password accepted, waiting for the sign-in code');
    expect(auditWords('filing.submitted')).toBe('Filing sent to CBP');
    expect(auditWords('entry_number.draw')).toBe('Entry number assigned');
  });
  it('reads an action it does not know without dots or underscores', () => {
    expect(auditWords('filing.status_update.on_hold')).toBe('Filing status update on hold');
  });
});
