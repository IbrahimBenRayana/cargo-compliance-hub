/** The copy button asks the server for the link: the list no longer carries the token. */
import { it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import TeamPage from '../TeamPage';
import { organizationApi } from '@/api/client';

vi.mock('@/hooks/useAuth', () => ({ useAuthStore: (s: (x: object) => unknown) => s({ user: { id: 'u1', role: 'admin' } }) }));
vi.mock('@/hooks/useFilings', () => {
  const idle = () => ({ mutateAsync: vi.fn(), isPending: false });
  return {
    useOrgOverview: () => ({ data: { maxUsers: 10, _count: { users: 1 } }, isLoading: false }),
    useOrgMembers: () => ({ data: { data: [] }, isLoading: false }),
    useOrgInvitations: () => ({ isLoading: false, data: { data: [{
      id: 'i1', email: 'jane@example.com', role: 'viewer', status: 'pending', createdAt: '2026-12-01T00:00:00Z',
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(), invitedBy: { firstName: 'A', lastName: 'B', email: 'a@example.com' },
    }] } }),
    useChangeRole: idle, useRemoveMember: idle, useSendInvitation: idle, useRevokeInvitation: idle,
  };
});
vi.mock('@/api/client', async (original) => ({ ...(await original<object>()), organizationApi: { invitationLink: vi.fn() } }));

const writeText = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
});

it('copies the link the server gives for that invitation', async () => {
  vi.mocked(organizationApi.invitationLink).mockResolvedValue({ inviteLink: '/register?invite=abc' });
  render(<TeamPage />);
  fireEvent.mouseDown(screen.getByRole('tab', { name: /Invitations/ }), { button: 0 });
  fireEvent.click(await screen.findByRole('button', { name: 'Copy invite link for jane@example.com' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/register?invite=abc`));
  expect(organizationApi.invitationLink).toHaveBeenCalledWith('i1');
});
