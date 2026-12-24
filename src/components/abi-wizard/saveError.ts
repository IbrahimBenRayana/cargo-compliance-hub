/** Why a draft save failed, in words: only a request that got no answer is a connection problem. */
export function saveErrorText(err: unknown): string {
  const { status, message } = (err ?? {}) as { status?: number; message?: string };
  if (status !== undefined && status < 500 && message) return message.startsWith('Not saved') ? message : `Not saved. ${message}`;
  if (status !== undefined) return 'Not saved. The server had a problem. Try again in a moment.';
  if (err instanceof TypeError || !message) return 'Not saved. Check your connection and try again.';
  return `Not saved. ${message}`;
}
