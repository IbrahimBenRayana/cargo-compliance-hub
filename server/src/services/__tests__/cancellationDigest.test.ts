/**
 * Cancelling several filings in a row sends one email that names each one.
 * Before this, ten cancelled drafts sent ten identical "Filing Cancelled" emails.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { prisma, mail } = vi.hoisted(() => ({
  prisma: { notificationDelivery: { findMany: vi.fn(), update: vi.fn() } },
  mail: { sendMail: vi.fn() },
}));
vi.mock('../../config/database.js', () => ({ prisma }));
vi.mock('../email.js', async (orig) => {
  const real = await orig<typeof import('../email.js')>();
  return { ...real, sendMail: mail.sendMail };
});

import { drainEmailDeliveries } from '../notificationDeliveryWorker.js';

const row = (id: string, bol: string, type = 'filing_cancelled', recipient = 'a@x.co') => ({
  id, recipient, attempts: 0,
  notification: {
    id: `n-${id}`, type, title: 'Filing Cancelled', message: `ISF filing ${bol} has been cancelled.`,
    linkUrl: `/shipments/f-${id}`, severity: 'info', metadata: { bolNumber: bol, masterBol: 'MASTER1' },
  },
});

beforeEach(() => {
  vi.clearAllMocks();
  prisma.notificationDelivery.findMany.mockReset().mockResolvedValue([]);
  mail.sendMail.mockResolvedValue(true);
});

describe('cancellation emails', () => {
  it('sends one email listing every cancelled filing', async () => {
    prisma.notificationDelivery.findMany.mockResolvedValueOnce([row('1', 'HOUSE1'), row('2', '<i>HOUSE2</i>')]);
    await drainEmailDeliveries();
    expect(mail.sendMail).toHaveBeenCalledTimes(1);
    const { subject, html } = mail.sendMail.mock.calls[0][0];
    expect(subject).toBe('2 ISF filings cancelled');
    expect(html).toContain('HOUSE1');
    expect(html).toContain('/shipments/f-1');
    expect(html).toContain('MASTER1');
    expect(html).toContain('&lt;i&gt;HOUSE2');
    expect(html).not.toContain('<i>HOUSE2</i>');
    expect(html).not.toContain('deadline');
  });

  it('takes along cancellations still waiting for the same person', async () => {
    prisma.notificationDelivery.findMany
      .mockResolvedValueOnce([row('1', 'HOUSE1')])
      .mockResolvedValueOnce([row('2', 'HOUSE2')]);
    await drainEmailDeliveries();
    expect(prisma.notificationDelivery.findMany.mock.calls[1][0].where).toMatchObject({
      status: 'queued', channel: 'email', attempts: 0,
      OR: [{ recipient: 'a@x.co', notification: { type: 'filing_cancelled' } }],
    });
    expect(mail.sendMail).toHaveBeenCalledTimes(1);
    expect(prisma.notificationDelivery.update.mock.calls.map((c) => c[0].where.id)).toEqual(['1', '2']);
  });

  it('does not look for waiting emails when nothing due can be combined', async () => {
    prisma.notificationDelivery.findMany.mockResolvedValueOnce([row('1', 'HOUSE1', 'filing_accepted')]);
    await drainEmailDeliveries();
    expect(prisma.notificationDelivery.findMany).toHaveBeenCalledTimes(1);
  });

  it('puts the bill in the subject of a single cancellation', async () => {
    prisma.notificationDelivery.findMany.mockResolvedValueOnce([row('1', '<i>H1</i>')]);
    await drainEmailDeliveries();
    expect(mail.sendMail.mock.calls[0][0].subject).toBe('ISF filing cancelled: <i>H1</i>');
    expect(mail.sendMail.mock.calls[0][0].html).not.toContain('<i>H1</i>');
  });

  it('puts the bill in the subject of an amendment, and never combines amendments', async () => {
    prisma.notificationDelivery.findMany.mockResolvedValueOnce([row('1', 'HOUSE1', 'filing_amended'), row('2', 'HOUSE2', 'filing_amended')]);
    await drainEmailDeliveries();
    expect(mail.sendMail.mock.calls.map((c) => c[0].subject)).toEqual(['ISF amendment submitted: HOUSE1', 'ISF amendment submitted: HOUSE2']);
  });

  it('never mixes cancellations with deadline reminders', async () => {
    prisma.notificationDelivery.findMany.mockResolvedValueOnce([row('1', 'HOUSE1'), row('2', 'HOUSE2', 'deadline_warning')]);
    await drainEmailDeliveries();
    expect(mail.sendMail).toHaveBeenCalledTimes(2);
  });
});
