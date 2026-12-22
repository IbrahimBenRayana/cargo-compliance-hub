/**
 * Native in-bond lifecycle (docs/specs/native-inbond.md): status follows
 * CBP's verdict only. CBP has no amend, so a correction is delete then
 * re-add under the same number. Entry type decides which events apply
 * (INB-56): 61 arrives, 62 arrives then exports, 63 only exports.
 */
import { describe, it, expect } from 'vitest';
import {
  canStartInbondAdd,
  canStartInbondDelete,
  canStartInbondEvent,
  canReopenInbond,
  inbondStateOnStart,
  inbondStateOnVerdict,
  inbondStateOnSendFailed,
  INBOND_EDITABLE_STATUSES,
} from '../inbondLifecycle.js';

const ready = { status: 'READY', cbpState: 'NOT_ON_FILE', pendingAction: null };
const authorized = { status: 'AUTHORIZED', cbpState: 'ON_FILE', pendingAction: null };
const arrived = { status: 'ARRIVED', cbpState: 'ON_FILE', pendingAction: null };

describe('canStartInbondAdd', () => {
  it('sends a built in-bond that CBP does not hold', () => {
    expect(canStartInbondAdd(ready).ok).toBe(true);
  });

  it('re-adds under the same number after CBP accepted a delete', () => {
    expect(canStartInbondAdd({ ...ready, cbpState: 'DELETED' }).ok).toBe(true);
  });

  it('refuses a draft that has not been built', () => {
    expect(canStartInbondAdd({ ...ready, status: 'DRAFT' }).ok).toBe(false);
  });

  it('refuses when CBP already holds it', () => {
    expect(canStartInbondAdd({ ...authorized, status: 'READY' }).ok).toBe(false);
  });

  it('never starts while another action is waiting for CBP', () => {
    expect(canStartInbondAdd({ ...ready, pendingAction: 'ADD' }).ok).toBe(false);
  });
});

describe('canStartInbondDelete', () => {
  it('deletes an authorized in-bond still in transit', () => {
    expect(canStartInbondDelete(authorized).ok).toBe(true);
  });

  it('refuses what CBP does not hold', () => {
    expect(canStartInbondDelete(ready).ok).toBe(false);
  });

  it('refuses once the in-bond has arrived', () => {
    expect(canStartInbondDelete(arrived).ok).toBe(false);
  });
});

describe('canStartInbondEvent', () => {
  it('arrives an IT or T&E in transit', () => {
    expect(canStartInbondEvent(authorized, '1', '61').ok).toBe(true);
    expect(canStartInbondEvent(authorized, '2', '62').ok).toBe(true);
  });

  it('never arrives an IE, which only exports', () => {
    expect(canStartInbondEvent(authorized, '1', '63').ok).toBe(false);
  });

  it('exports an IE in transit', () => {
    expect(canStartInbondEvent(authorized, '5', '63').ok).toBe(true);
  });

  it('exports a T&E only after it arrived', () => {
    expect(canStartInbondEvent(authorized, '5', '62').ok).toBe(false);
    expect(canStartInbondEvent(arrived, '6', '62').ok).toBe(true);
  });

  it('never exports an IT', () => {
    expect(canStartInbondEvent(arrived, '5', '61').ok).toBe(false);
  });

  it('transfers liability or asks to divert only while in transit', () => {
    expect(canStartInbondEvent(authorized, 'A', '61').ok).toBe(true);
    expect(canStartInbondEvent(authorized, 'Z', '62').ok).toBe(true);
    expect(canStartInbondEvent(arrived, 'Z', '62').ok).toBe(false);
  });

  it('refuses any event on an in-bond CBP does not hold', () => {
    expect(canStartInbondEvent({ ...ready, status: 'AUTHORIZED' }, '1', '61').ok).toBe(false);
  });

  it('refuses while another action is waiting for CBP', () => {
    expect(canStartInbondEvent({ ...authorized, pendingAction: 'EVENT' }, '1', '61').ok).toBe(false);
  });
});

describe('inbondStateOnStart', () => {
  it('an add shows as transmitted', () => {
    expect(inbondStateOnStart(ready, 'ADD')).toEqual({ status: 'TRANSMITTED', cbpState: 'NOT_ON_FILE', pendingAction: 'ADD' });
  });

  it('a delete or event keeps the status until CBP answers', () => {
    expect(inbondStateOnStart(authorized, 'DELETE')).toEqual({ ...authorized, pendingAction: 'DELETE' });
    expect(inbondStateOnStart(authorized, 'EVENT')).toEqual({ ...authorized, pendingAction: 'EVENT' });
  });
});

describe('inbondStateOnVerdict', () => {
  const sentAdd = { status: 'TRANSMITTED', cbpState: 'NOT_ON_FILE', pendingAction: 'ADD' };

  it('an accepted add is authorized and on file', () => {
    expect(inbondStateOnVerdict(sentAdd, 'ACCEPTED')).toEqual({ status: 'AUTHORIZED', cbpState: 'ON_FILE', pendingAction: null });
  });

  it('a rejected add is rejected and still not on file', () => {
    expect(inbondStateOnVerdict(sentAdd, 'REJECTED')).toEqual({ status: 'REJECTED', cbpState: 'NOT_ON_FILE', pendingAction: null });
  });

  it('a rejected re-add after a delete stays deleted at CBP', () => {
    expect(inbondStateOnVerdict({ ...sentAdd, cbpState: 'DELETED' }, 'REJECTED').cbpState).toBe('DELETED');
  });

  it('an accepted delete cancels; a rejected one leaves it authorized', () => {
    const sentDelete = { ...authorized, pendingAction: 'DELETE' };
    expect(inbondStateOnVerdict(sentDelete, 'ACCEPTED')).toEqual({ status: 'CANCELLED', cbpState: 'DELETED', pendingAction: null });
    expect(inbondStateOnVerdict(sentDelete, 'REJECTED')).toEqual(authorized);
  });

  it('an accepted arrival arrives; an accepted export exports', () => {
    const sentEvent = { ...authorized, pendingAction: 'EVENT' };
    expect(inbondStateOnVerdict(sentEvent, 'ACCEPTED', '3').status).toBe('ARRIVED');
    expect(inbondStateOnVerdict({ ...arrived, pendingAction: 'EVENT' }, 'ACCEPTED', '5').status).toBe('EXPORTED');
  });

  it('a transfer or diversion request leaves the status as it was', () => {
    const sentEvent = { ...authorized, pendingAction: 'EVENT' };
    expect(inbondStateOnVerdict(sentEvent, 'ACCEPTED', 'A')).toEqual(authorized);
    expect(inbondStateOnVerdict(sentEvent, 'ACCEPTED', 'Z')).toEqual(authorized);
  });

  it('a rejected event changes nothing but clears the pending action', () => {
    expect(inbondStateOnVerdict({ ...authorized, pendingAction: 'EVENT' }, 'REJECTED', '1')).toEqual(authorized);
  });

  it('a late or duplicate response with nothing pending changes nothing', () => {
    expect(inbondStateOnVerdict(authorized, 'REJECTED')).toEqual(authorized);
  });
});

describe('inbondStateOnSendFailed', () => {
  it('an add that never reached CBP goes back to ready', () => {
    expect(inbondStateOnSendFailed({ status: 'TRANSMITTED', cbpState: 'NOT_ON_FILE', pendingAction: 'ADD' }))
      .toEqual({ status: 'READY', cbpState: 'NOT_ON_FILE', pendingAction: null });
  });

  it('a delete or event that never reached CBP just clears the pending action', () => {
    expect(inbondStateOnSendFailed({ ...authorized, pendingAction: 'DELETE' })).toEqual(authorized);
  });
});

describe('reopen and editing', () => {
  it('reopens a cancelled or rejected in-bond, nothing else', () => {
    expect(canReopenInbond({ status: 'CANCELLED', cbpState: 'DELETED', pendingAction: null }).ok).toBe(true);
    expect(canReopenInbond({ status: 'REJECTED', cbpState: 'NOT_ON_FILE', pendingAction: null }).ok).toBe(true);
    expect(canReopenInbond(authorized).ok).toBe(false);
  });

  it('edits only drafts, built and rejected in-bonds', () => {
    expect([...INBOND_EDITABLE_STATUSES].sort()).toEqual(['DRAFT', 'READY', 'REJECTED']);
  });
});
