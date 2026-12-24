import { describe, it, expect } from 'vitest';
import { saveErrorText, sendErrorText } from '../saveError';

describe('saveErrorText', () => {
  it('repeats what the server said when it refused the data', () => {
    const err = Object.assign(new Error('Not saved. Invoice 1, line 2, total value: missing'), { status: 400 });
    expect(saveErrorText(err)).toBe('Not saved. Invoice 1, line 2, total value: missing');
  });
  it('blames the server for a server error', () => {
    expect(saveErrorText(Object.assign(new Error('HTTP 500'), { status: 500 }))).toBe('Not saved. The server had a problem. Try again in a moment.');
  });
  it('mentions the connection only when nothing came back', () => {
    expect(saveErrorText(new TypeError('Failed to fetch'))).toBe('Not saved. Check your connection and try again.');
  });
  it('repeats a sign-in problem, which has no status', () => {
    expect(saveErrorText(new Error('Session expired'))).toBe('Not saved. Session expired');
  });
});

describe('sendErrorText', () => {
  const refused = (messages: string[]) => Object.assign(new Error('This entry is missing required information.'), { status: 422, body: { issues: messages.map((message) => ({ message })) } });
  it('gives the reasons, not just that there are some', () => {
    expect(sendErrorText(refused(['A is missing.', 'B is missing.']))).toBe('This entry is missing required information. A is missing. B is missing.');
    expect(sendErrorText(refused(['A', 'B', 'C', 'D', 'E']))).toBe('This entry is missing required information. A. B. C. And 2 more, listed on Review.');
  });
  it('says a single reason once', () => {
    expect(sendErrorText(Object.assign(new Error('A is missing.'), { body: { issues: [{ message: 'A is missing.' }] } }))).toBe('A is missing.');
  });
  it('falls back to the message', () => {
    expect(sendErrorText(new Error('Too many requests'))).toBe('Too many requests');
    expect(sendErrorText(undefined)).toBe('The entry was not sent. Try again in a moment.');
  });
});
