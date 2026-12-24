/** With AI down the panel tells people to use "Talk to a human", so that button has to be there. */
import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ChatWidget } from '../ChatWidget';

vi.mock('@/hooks/useChat', () => ({
  useChat: () => ({
    state: { config: { enabled: true, aiEnabled: false }, mode: 'ai', messages: [], busy: false, agentTyping: false, loading: false, error: null, aiUnavailable: false },
    send: vi.fn(), escalate: vi.fn(),
  }),
}));

vi.mock('../MessageList', () => ({ MessageList: () => null }));

it('offers a person when AI is offline', async () => {
  render(<ChatWidget />);
  fireEvent.click(screen.getByRole('button', { name: 'Open chat assistant' }));
  expect(await screen.findByRole('button', { name: /Talk to a human/ })).toBeInTheDocument();
});
