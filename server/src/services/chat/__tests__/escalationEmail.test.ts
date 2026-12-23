/** CHAT-01: asking for a person emails support, for signed-in customers as well as website visitors. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { prisma, sendMail } = vi.hoisted(() => ({
  prisma: { chatConversation: { findUnique: vi.fn(), update: vi.fn() }, chatMessage: { create: vi.fn(), findMany: vi.fn() } },
  sendMail: vi.fn(),
}));
vi.mock('../../../config/database.js', () => ({ prisma }));
vi.mock('../../email.js', () => ({ sendMail }));
vi.mock('../chatStream.js', () => ({ publishChatEvent: vi.fn() }));
vi.mock('../../../config/env.js', () => ({ env: { CHAT_SUPPORT_EMAIL: 'support@example.com', FRONTEND_URL: 'https://app.example.com' } }));

import { escalateConversation } from '../chatService.js';

const visitor = { id: 'c1', mode: 'ai', surface: 'marketing', visitorName: 'Vi', visitorEmail: 'vi@example.com', user: null, organization: null };
const customer = {
  id: 'c1', mode: 'ai', surface: 'app', visitorName: null, visitorEmail: null,
  user: { firstName: 'Ana', lastName: 'Lee', email: 'ana@acme.test' }, organization: { name: 'Acme <Imports>' },
};
const escalate = async (conv: object, reason = 'User requested a human agent.') => {
  prisma.chatConversation.findUnique.mockResolvedValue(conv);
  await escalateConversation({ conversationId: 'c1', reason });
  await new Promise((r) => setTimeout(r, 0));
};

beforeEach(() => {
  vi.clearAllMocks();
  prisma.chatConversation.update.mockResolvedValue({});
  prisma.chatMessage.create.mockResolvedValue({ id: 'm1', role: 'system', content: '', createdAt: new Date() });
  prisma.chatMessage.findMany.mockResolvedValue([{ role: 'user', content: 'My ISF <b>was</b> rejected' }]);
  sendMail.mockResolvedValue(undefined);
});

describe('escalation email', () => {
  it('tells support which customer is waiting and links the staff chat', async () => {
    await escalate(customer);
    expect(sendMail).toHaveBeenCalledOnce();
    const mail = sendMail.mock.calls[0][0];
    expect(mail).toMatchObject({ to: 'support@example.com', subject: '[Chat] Acme <Imports> is waiting for a person' });
    expect(mail.text).toContain('Ana Lee · ana@acme.test · Acme <Imports>');
    expect(mail.text).toContain('https://app.example.com/admin/chat');
    expect(mail.html).toContain('Acme &lt;Imports&gt;');
    expect(mail.html).not.toContain('<b>was</b>');
  });

  it('explains when the assistant was down', async () => {
    await escalate(customer, 'ai_unavailable');
    expect(sendMail.mock.calls[0][0].text).toContain('Reason: The AI assistant was unavailable.');
  });

  it('still emails for a website visitor', async () => {
    await escalate(visitor);
    expect(sendMail.mock.calls[0][0].subject).toBe('[Chat] Website visitor is waiting for a person');
    expect(sendMail.mock.calls[0][0].text).toContain('Vi · vi@example.com');
  });

  it('does not email twice for the same request', async () => {
    await escalate({ ...customer, mode: 'pending_human' });
    expect(sendMail).not.toHaveBeenCalled();
  });
});
