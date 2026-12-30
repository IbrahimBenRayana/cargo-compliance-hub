/** What people type into an approval must not become part of our own email. */
import { describe, expect, it } from 'vitest';
import { renderNotificationEmail } from '../email.js';

describe('an email about an approval', () => {
  it('shows typed text as text, never as a link', () => {
    const typed = '<a href="https://evil.example">Approve here</a>';
    const { html } = renderNotificationEmail({ type: 'approval_emergency', title: `Entry ${typed}`, message: `Pat: ${typed}`, linkUrl: '/abi-documents/1', severity: 'critical', metadata: null });
    expect(html).not.toContain('<a href="https://evil.example"');
    expect(html).toContain('&lt;a href=');
  });
});
