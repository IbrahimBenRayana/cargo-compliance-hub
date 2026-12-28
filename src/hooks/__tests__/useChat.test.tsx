/** CHAT-01: when the assistant cannot answer, offer a person and leave no empty bubble behind. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useChat } from '../useChat';

const { api } = vi.hoisted(() => ({ api: { getConfig: vi.fn(), createConversation: vi.fn(), getConversation: vi.fn(), sendMessage: vi.fn(), escalate: vi.fn() } }));
vi.mock('@/api/client', () => ({ chatApi: api }));
vi.mock('@/hooks/useChatEventStream', () => ({ useChatEventStream: () => ({ connected: true }) }));

beforeEach(() => {
  localStorage.clear();
  api.getConfig.mockResolvedValue({ enabled: true, aiEnabled: true });
  api.createConversation.mockResolvedValue({ conversationId: 'c1', mode: 'ai', surface: 'app' });
});

describe('useChat', () => {
  it('drops the empty reply and flags AI as unavailable', async () => {
    api.sendMessage.mockImplementation(async function* () {
      yield { type: 'error', message: 'The AI assistant is not available right now. You can connect with a human instead.', code: 'ai_unavailable' };
    });
    const { result } = renderHook(() => useChat(true));
    await waitFor(() => expect(result.current.state.conversationId).toBe('c1'));
    await act(async () => { await result.current.send('when is an ISF due?'); });
    expect(result.current.state.messages.map((m) => m.role)).toEqual(['user']);
    expect(result.current.state).toMatchObject({ aiUnavailable: true, busy: false });
  });

  it('brings the assistant back by itself once AI answers again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.getConfig.mockResolvedValueOnce({ enabled: true, aiEnabled: false });
    const { result } = renderHook(() => useChat(true));
    await waitFor(() => expect(result.current.state.config?.aiEnabled).toBe(false));
    await act(async () => { await vi.advanceTimersByTimeAsync(61_000); });
    expect(result.current.state.config?.aiEnabled).toBe(true);
    vi.useRealTimers();
  });

  it('keeps a reply that has text', async () => {
    api.sendMessage.mockImplementation(async function* () { yield { type: 'delta', text: '24 hours before loading.' }; });
    const { result } = renderHook(() => useChat(true));
    await waitFor(() => expect(result.current.state.conversationId).toBe('c1'));
    await act(async () => { await result.current.send('when is an ISF due?'); });
    expect(result.current.state.messages.at(-1)).toMatchObject({ role: 'assistant', content: '24 hours before loading.', streaming: false });
  });
});
