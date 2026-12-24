/** Why a draft save failed, in words: only a request that got no answer is a connection problem. */
export function saveErrorText(err: unknown): string {
  const { status, message } = (err ?? {}) as { status?: number; message?: string };
  if (status !== undefined && status < 500 && message) return message.startsWith('Not saved') ? message : `Not saved. ${message}`;
  if (status !== undefined) return 'Not saved. The server had a problem. Try again in a moment.';
  if (err instanceof TypeError || !message) return 'Not saved. Check your connection and try again.';
  return `Not saved. ${message}`;
}

/** Why a send was refused: the server's heading, then its first reasons. */
export function sendErrorText(err: unknown): string {
  const { message, body } = (err ?? {}) as { message?: string; body?: { issues?: { message: string }[] } };
  if (!message) return 'The entry was not sent. Try again in a moment.';
  const reasons = (body?.issues ?? []).map((i) => i.message).filter((m) => m !== message);
  const shown = reasons.slice(0, 3).map((m) => (/[.?!]$/.test(m) ? m : `${m}.`));
  const more = reasons.length > 3 ? [`And ${reasons.length - 3} more, listed on Review.`] : [];
  return [message, ...shown, ...more].join(' ');
}
