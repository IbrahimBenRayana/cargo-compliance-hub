/**
 * One deadline run must give each person one email, however many filings
 * hit a threshold. Before this, two drafts × five users = ten emails in one minute.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { prisma, mail } = vi.hoisted(() => ({
  prisma: {
    notificationDelivery: { findMany: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
  },
  mail: { sendMail: vi.fn() },
}));
vi.mock('../../config/database.js', () => ({ prisma }));
vi.mock('../email.js', async (orig) => {
  const real = await orig<typeof import('../email.js')>();
  return { ...real, sendMail: mail.sendMail };
});

import { drainEmailDeliveries, planEmailSends } from '../notificationDeliveryWorker.js';
import { renderDeadlineDigest } from '../email.js';

function row(id: string, recipient: string, type: string, bol: string, hours = 72, attempts = 0) {
  return {
    id, recipient, attempts,
    notification: {
      id: `n-${id}`, type, title: `Deadline in ${hours}h`, message: null,
      linkUrl: `/shipments/f-${id}`, severity: 'warning',
      metadata: { bolNumber: bol, hoursRemaining: hours },
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mail.sendMail.mockResolvedValue(true);
  prisma.notificationDelivery.findMany.mockReset().mockResolvedValue([]);
});

describe('planEmailSends', () => {
  it('groups deadline reminders per recipient and leaves other kinds alone', () => {
    const plan = planEmailSends([
      row('1', 'a@x.co', 'deadline_warning', 'BOL1'),
      row('2', 'a@x.co', 'deadline_warning', 'BOL2'),
      row('3', 'b@x.co', 'deadline_warning', 'BOL1'),
      row('4', 'a@x.co', 'filing_accepted', 'BOL9'),
    ]);
    expect(plan.map((g) => g.map((r) => r.id))).toEqual([['1', '2'], ['3'], ['4']]);
  });
});

describe('drainEmailDeliveries', () => {
  it('sends one digest for several reminders to the same person and marks every row sent', async () => {
    prisma.notificationDelivery.findMany.mockResolvedValueOnce([
      row('1', 'a@x.co', 'deadline_warning', 'BOL1', 72),
      row('2', 'a@x.co', 'deadline_warning', 'BOL2', 24),
    ]);
    await drainEmailDeliveries();

    expect(mail.sendMail).toHaveBeenCalledTimes(1);
    const sent = mail.sendMail.mock.calls[0][0];
    expect(sent.to).toBe('a@x.co');
    expect(sent.subject).toBe('Urgent: 2 ISF deadlines coming up');
    expect(sent.html).toContain('BOL1');
    expect(sent.html).toContain('BOL2');
    const marked = prisma.notificationDelivery.update.mock.calls.map((c) => [c[0].where.id, c[0].data.status]);
    expect(marked).toEqual([['1', 'sent'], ['2', 'sent']]);
  });

  it('keeps the single-filing email when only one reminder is due', async () => {
    prisma.notificationDelivery.findMany.mockResolvedValueOnce([row('1', 'a@x.co', 'deadline_warning', 'BOL1', 72)]);
    await drainEmailDeliveries();
    expect(mail.sendMail).toHaveBeenCalledTimes(1);
    expect(mail.sendMail.mock.calls[0][0].subject).toBe('Reminder: ISF deadline in 72h — BOL1');
  });

  it('retries every row in the digest when the send fails', async () => {
    mail.sendMail.mockResolvedValue(false);
    prisma.notificationDelivery.findMany.mockResolvedValueOnce([
      row('1', 'a@x.co', 'deadline_warning', 'BOL1'),
      row('2', 'a@x.co', 'deadline_warning', 'BOL2'),
    ]);
    await drainEmailDeliveries();
    const updates = prisma.notificationDelivery.update.mock.calls.map((c) => [c[0].where.id, c[0].data.attempts, c[0].data.status]);
    expect(updates).toEqual([['1', 1, undefined], ['2', 1, undefined]]);
  });
});

describe('renderDeadlineDigest', () => {
  it('lists the most urgent filing first and escapes bill numbers', () => {
    const n = (bol: string, hours: number) => ({
      type: 'deadline_warning', title: '', message: null, linkUrl: '/shipments/x',
      severity: 'warning' as const, metadata: { bolNumber: bol, hoursRemaining: hours },
    });
    const { subject, html } = renderDeadlineDigest([n('LATER', 72), n('<b>SOON</b>', 48)]);
    expect(subject).toBe('Soon: 2 ISF deadlines coming up');
    expect(html.indexOf('&lt;b&gt;SOON')).toBeGreaterThan(-1);
    expect(html.indexOf('&lt;b&gt;SOON')).toBeLessThan(html.indexOf('LATER'));
    expect(html).not.toContain('<b>SOON</b>');
  });
});
