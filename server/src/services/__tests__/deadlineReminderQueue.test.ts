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
vi.mock('../webhooks.js', () => ({ emitWebhook: vi.fn() }));
vi.mock('../notificationStream.js', () => ({ publishNotificationEvents: vi.fn(async () => undefined) }));

import { notifyDeadlineApproaching, notifyFilingChangeRejected } from '../notifications.js';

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

  it('sends other alerts straight away', async () => {
    await notifyFilingChangeRejected('o1', 'u1', 'f1', 'BOL1', 'amendment', 'reason');
    expect(queued().nextAttemptAt).toBeUndefined();
  });
});
