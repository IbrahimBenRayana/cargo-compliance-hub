/**
 * Deadline reminders wait a minute in the email queue so the worker sees a
 * whole deadline run at once and can send each person one combined email.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { prisma } = vi.hoisted(() => ({
  prisma: {
    notification: { findFirst: vi.fn(), createManyAndReturn: vi.fn() },
    notificationDelivery: { createMany: vi.fn() },
    notificationPreference: { findMany: vi.fn() },
    user: { findMany: vi.fn() },
    membership: { findMany: vi.fn() },
  },
}));
vi.mock('../../config/database.js', () => ({ prisma }));
const { emitWebhook } = vi.hoisted(() => ({ emitWebhook: vi.fn() }));
vi.mock('../webhooks.js', () => ({ emitWebhook }));
vi.mock('../notificationStream.js', () => ({ publishNotificationEvents: vi.fn(async () => undefined) }));

import { notifyDeadlineApproaching, notifyFilingAmended, notifyFilingCancelled, notifyFilingChangeRejected, notifyFilingDeletedAtCbp } from '../notifications.js';

const queued = () => prisma.notificationDelivery.createMany.mock.calls[0][0].data[0];

beforeEach(() => {
  vi.clearAllMocks();
  prisma.notification.findFirst.mockResolvedValue(null);
  prisma.user.findMany.mockResolvedValue([{ id: 'u1', email: 'a@b.co', role: 'OWNER' }]);
  prisma.membership.findMany.mockResolvedValue([{ userId: 'u1', role: 'OWNER' }]);
  prisma.notification.createManyAndReturn.mockResolvedValue([{ id: 'n1', userId: 'u1' }]);
  prisma.notificationPreference.findMany.mockResolvedValue([]);
});

describe('email queue timing', () => {
  it('holds a deadline reminder for about a minute', async () => {
    const before = Date.now();
    await notifyDeadlineApproaching('o1', 'f1', 'BOL1', 72);
    const at = queued().nextAttemptAt as Date;
    expect(at.getTime() - before).toBeGreaterThanOrEqual(59_000);
    expect(at.getTime() - before).toBeLessThan(70_000);
  });

  it('holds a cancellation too, so several in a row go out as one email', async () => {
    const before = Date.now();
    await notifyFilingCancelled('o1', 'u1', 'f1', { houseBol: 'HOUSE1', masterBol: 'MASTER1' });
    expect((queued().nextAttemptAt as Date).getTime() - before).toBeGreaterThanOrEqual(59_000);
  });

  it('sends other alerts straight away', async () => {
    await notifyFilingChangeRejected('o1', 'f1', 'BOL1', 'REPLACE', 'reason');
    expect(queued().nextAttemptAt).toBeUndefined();
  });
});

describe('which filing the email means', () => {
  const created = () => prisma.notification.createManyAndReturn.mock.calls[0][0].data[0];

  it('names the house bill, with its master bill beside it', async () => {
    await notifyFilingCancelled('o1', 'u1', 'f1', { houseBol: 'HOUSE1', masterBol: 'MASTER1' });
    expect(created().message).toBe('ISF filing HOUSE1 (master bill MASTER1) has been cancelled.');
    expect(created().metadata).toMatchObject({ bolNumber: 'HOUSE1', masterBol: 'MASTER1' });
  });

  it('names the master bill when there is no house bill', async () => {
    await notifyFilingCancelled('o1', 'u1', 'f1', { houseBol: null, masterBol: 'MASTER1' });
    expect(created().message).toBe('ISF filing MASTER1 has been cancelled.');
  });

  it('names the house bill of an amended filing too, and sends it straight away', async () => {
    await notifyFilingAmended('o1', 'u1', 'f1', { houseBol: 'HOUSE1', masterBol: 'MASTER1' });
    expect(created().message).toBe('Amendment for ISF filing HOUSE1 (master bill MASTER1) has been submitted.');
    expect(created().metadata).toMatchObject({ bolNumber: 'HOUSE1', masterBol: 'MASTER1' });
    expect(queued().nextAttemptAt).toBeUndefined();
  });

  it('says CBP deleted the ISF, and marks the webhook as a delete', async () => {
    await notifyFilingDeletedAtCbp('o1', 'f1', { houseBol: 'HOUSE1', masterBol: 'MASTER1' });
    expect(created()).toMatchObject({
      type: 'filing_cancelled', title: 'ISF Deleted at CBP',
      message: 'CBP accepted the delete of ISF filing HOUSE1 (master bill MASTER1). It is no longer on file at CBP.',
    });
    expect(emitWebhook).toHaveBeenCalledWith('o1', 'filing.accepted', { filingId: 'f1', bolNumber: 'HOUSE1', action: 'DELETE', onFile: false });
  });
});
