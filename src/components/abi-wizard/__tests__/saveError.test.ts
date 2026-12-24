import { describe, it, expect } from 'vitest';
import { saveErrorText } from '../saveError';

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
