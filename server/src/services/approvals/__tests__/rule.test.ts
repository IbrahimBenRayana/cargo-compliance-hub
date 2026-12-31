/** Who may let a filing go to CBP (docs/specs/filing-approval.md). */
import { describe, expect, it } from 'vitest';
import { allKnown, contentHash, decide, warningKey, type Question } from '../rule.js';

const HASH = 'a'.repeat(64);
const approval = { id: 'ap1', contentHash: HASH, warningKeys: ['POWER_EXPIRED:x'], rightLive: true };
const ask = (over: Partial<Question> = {}): Question => ({
  scope: 'ALL', kind: 'filing', action: 'SEND', by: 'APP', contentHash: HASH, warningKeys: [],
  approval: null, senderMayApprove: false, emergency: { allowed: false, reason: null }, ...over,
});
const code = (q: Partial<Question>) => { const a = decide(ask(q)); return a.ok ? a.use : a.code; };

describe('what needs approval', () => {
  it('nothing, when approvals are off', () => {
    for (const kind of ['filing', 'abi_document', 'inbond_filing', 'inbond_event', 'air_house_waybill'] as const) {
      expect(decide(ask({ scope: 'OFF', kind }))).toEqual({ ok: true, use: 'NOT_NEEDED' });
    }
  });
  it('entries, releases and in-bond, but not ISF and air, with ENTRIES', () => {
    expect(code({ scope: 'ENTRIES', kind: 'abi_document' })).toBe('APPROVAL_NEEDED');
    expect(code({ scope: 'ENTRIES', kind: 'abi_document', action: 'RELEASE' })).toBe('APPROVAL_NEEDED');
    expect(code({ scope: 'ENTRIES', kind: 'inbond_filing' })).toBe('APPROVAL_NEEDED');
    expect(code({ scope: 'ENTRIES', kind: 'inbond_event', action: 'EVENT' })).toBe('APPROVAL_NEEDED');
    expect(code({ scope: 'ENTRIES', kind: 'filing' })).toBe('NOT_NEEDED');
    expect(code({ scope: 'ENTRIES', kind: 'air_house_waybill' })).toBe('NOT_NEEDED');
  });
  it('everything with ALL, and with a setting it does not know', () => {
    expect(code({ kind: 'filing' })).toBe('APPROVAL_NEEDED');
    expect(code({ kind: 'air_house_waybill', action: 'CANCEL' })).toBe('APPROVAL_NEEDED');
    expect(code({ scope: 'SOMETHING_NEW' })).toBe('APPROVAL_NEEDED');
  });
});

describe('an approval', () => {
  it('lets exactly its content go, whoever sends it and however', () => {
    for (const by of ['APP', 'BULK', 'API'] as const) expect(decide(ask({ by, approval }))).toEqual({ ok: true, use: 'APPROVAL', approvalId: 'ap1' });
  });
  it('does not cover other content', () => expect(code({ approval, contentHash: 'b'.repeat(64) })).toBe('APPROVAL_OUTDATED'));
  it('covers the warnings the approver saw, and no other', () => {
    expect(code({ approval, warningKeys: ['POWER_EXPIRED:x'] })).toBe('APPROVAL');
    expect(code({ approval, warningKeys: ['POWER_EXPIRED:x', 'BOND_ENDED:y'] })).toBe('APPROVAL_NEW_WARNING');
  });
  it('is void once the approver lost the right', () => expect(code({ approval: { ...approval, rightLive: false } })).toBe('APPROVAL_VOID'));
});

describe('an approver sending', () => {
  it('approves what they send themselves, also when an older approval no longer fits', () => {
    expect(code({ senderMayApprove: true })).toBe('OWN_SEND');
    expect(code({ senderMayApprove: true, approval, contentHash: 'b'.repeat(64) })).toBe('OWN_SEND');
    expect(code({ senderMayApprove: true, action: 'CANCEL' })).toBe('OWN_SEND');
  });
  it('approves nothing in bulk or by key', () => {
    expect(code({ senderMayApprove: true, by: 'BULK' })).toBe('APPROVAL_NEEDED');
    expect(code({ senderMayApprove: true, by: 'API' })).toBe('APPROVAL_NEEDED');
  });
});

describe('an emergency send', () => {
  const emergency = { allowed: true, reason: 'Vessel loads tonight' };
  it('goes when the broker allows it and a reason is typed', () => expect(code({ emergency })).toBe('EMERGENCY'));
  it('is refused when the broker does not allow it', () => expect(code({ emergency: { ...emergency, allowed: false } })).toBe('EMERGENCY_NOT_ALLOWED'));
  it('needs a reason', () => {
    expect(code({ emergency: { allowed: true, reason: '   ' } })).toBe('APPROVAL_NEEDED');
    expect(code({ emergency: { allowed: true, reason: null } })).toBe('APPROVAL_NEEDED');
    expect(code({ emergency: { allowed: true, reason: ' ok ' } })).toBe('EMERGENCY_REASON');
  });
  it('never cancels a filing', () => expect(code({ emergency, action: 'CANCEL' })).toBe('EMERGENCY_NOT_ALLOWED'));
  it('is never used by key or in bulk', () => {
    expect(code({ emergency, by: 'API' })).toBe('EMERGENCY_NOT_ALLOWED');
    expect(code({ emergency, by: 'BULK' })).toBe('EMERGENCY_NOT_ALLOWED');
  });
  it('is not recorded as one when an approval is there', () => expect(code({ emergency, approval })).toBe('APPROVAL'));
});

describe('contentHash', () => {
  const content = { lines: ['SE10A', 'SE20B'], filerCode: 'ABC', environment: 'CERT', port: '1303', clientId: null };
  it('is the same for the same content', () => {
    expect(contentHash(content)).toMatch(/^[0-9a-f]{64}$/);
    expect(contentHash({ clientId: null, port: '1303', filerCode: 'ABC', environment: 'CERT', lines: ['SE10A', 'SE20B'] })).toBe(contentHash(content));
  });
  it('changes with every part', () => {
    const others = [{ lines: ['SE10A'] }, { lines: ['SE10A\nSE20B'] }, { lines: ['SE20B', 'SE10A'] }, { filerCode: 'S7P' }, { environment: 'PROD' }, { port: '2704' }, { clientId: 'c1' }];
    const all = [content, ...others.map((o) => ({ ...content, ...o }))].map(contentHash);
    expect(new Set(all).size).toBe(all.length);
  });
});

describe('what the clock adds', () => {
  const late = warningKey({ code: 'DEADLINE_PASSED', message: 'This ISF is late.' });
  it('does not stop what was approved in time', () => {
    expect(allKnown([late], [])).toBe(true);
    expect(allKnown([late, 'POWER_EXPIRED:x'], [])).toBe(false);
  });
  it('is the same warning an hour later', () => {
    expect(warningKey({ code: 'FDA_PN_TIMING', message: 'arrival is in 7 hours' })).toBe(warningKey({ code: 'FDA_PN_TIMING', message: 'arrival is in 6 hours' }));
  });
});

describe('warningKey', () => {
  it('tells two warnings with the same code apart by what they say', () => {
    const a = warningKey({ code: 'POWER_LIMITED', message: 'limited to: port of LA' });
    expect(a).toMatch(/^POWER_LIMITED:[0-9a-f]{16}$/);
    expect(warningKey({ code: 'POWER_LIMITED', message: 'limited to: port of NY' })).not.toBe(a);
    expect(warningKey({ code: 'POWER_LIMITED', message: 'limited to: port of LA' })).toBe(a);
  });
});
