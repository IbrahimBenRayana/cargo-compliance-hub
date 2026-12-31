/**
 * Rate Limiting Middleware
 * 
 * Different limits for different endpoint groups:
 * - Auth endpoints: 10 requests / minute per address (brute force protection)
 * - Filing mutations: 30 requests / minute
 * - General API: 100 requests / minute
 *
 * Signed in, each person has their own: an office shares one address.
 */

import type { Request } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { REFRESH_COOKIE, verifyAccessToken, verifyRefreshToken } from './auth.js';

const whose = (verify: (token: string) => { sub: string }, token: string | undefined): string | undefined => {
  try { return token ? verify(token).sub : undefined; } catch { return undefined; }
};

/** The person, when the request carries a valid session; the address otherwise, or made-up tokens would lift the limit. */
function personOrAddress(req: Request): string {
  const [scheme, token] = (req.headers.authorization ?? '').split(' ');
  const person = whose(verifyAccessToken, scheme === 'Bearer' ? token : undefined) ?? whose(verifyRefreshToken, req.cookies?.[REFRESH_COOKIE]);
  return person ? `user:${person}` : ipKeyGenerator(req.ip ?? '');
}

// Auth endpoints — strict to prevent brute force, and always per address
export const authLimiter = rateLimit({
  windowMs: 60 * 1000,       // 1 minute
  max: 10,                    // 10 requests per minute
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: 'Too many authentication attempts. Please try again in a minute.',
    code: 'RATE_LIMIT_AUTH',
  },
  // Default key is req.ip which is fine for auth rate limiting
});

// Filing mutations (create, update, submit, amend, cancel)
export const filingMutationLimiter = rateLimit({
  windowMs: 60 * 1000,       // 1 minute
  max: 30,
  keyGenerator: personOrAddress,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: 'Too many filing operations. Please slow down.',
    code: 'RATE_LIMIT_FILING',
  },
});

// General API — generous limit
export const generalLimiter = rateLimit({
  windowMs: 60 * 1000,       // 1 minute
  max: 100,
  keyGenerator: personOrAddress,
  standardHeaders: true,
  legacyHeaders: false,
  // API routes only: page loads, JS chunks and other static files are served
  // by the same app (express.static + SPA fallback) and must not spend the
  // API budget. The public API has its own limiter (publicApiIpLimiter, on
  // its router so 429s honor XML); counting it here too made each call count
  // twice (~50/min).
  // The router ignores capitals, so this must too.
  skip: (req) => !/^\/api\//i.test(req.originalUrl) || /^\/api\/public\//i.test(req.originalUrl),
  message: {
    error: 'Too many requests. Please try again shortly.',
    code: 'RATE_LIMIT_GENERAL',
  },
});

/** The company's whole history, up to 500 lines at a time; its largest file takes 20. */
export const historyLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  keyGenerator: personOrAddress,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please try again in a minute.', code: 'RATE_LIMIT_HISTORY' },
});

/** Each one reads all there is of a filing, or of many. */
export const auditPackLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  keyGenerator: personOrAddress,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many audit packs. Please try again in a minute.', code: 'RATE_LIMIT_AUDIT_PACK' },
});

/** Per-IP bound for the public API, before key auth (same budget as general). */
export const publicApiIpLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: 'Too many requests. Please try again shortly.',
    code: 'RATE_LIMIT_GENERAL',
  },
});

// Marketing contact form — strict, anti-spam. The form is unauthenticated
// and routed to a real inbox, so we cap aggressively per IP. 5/hr is enough
// for a legitimate visitor who hits "send" twice + waits + retries; deters
// drive-by scraper spam.
export const contactFormLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: 'Too many contact-form submissions. Please email us directly.',
    code: 'RATE_LIMIT_CONTACT',
  },
});

// Step 2 of the /book-a-demo form updates the lead saved by step 1. Kept off
// contactFormLimiter so a two-step submission costs one contact slot, not two.
export const leadUpdateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: 'Too many contact-form submissions. Please email us directly.',
    code: 'RATE_LIMIT_CONTACT',
  },
});

// AI chat — cap on message/stream traffic, per person or per visitor's address. The assistant is also bounded
// by the per-key daily AI cap inside services/ai.ts (userId for signed-in users,
// anon:<visitorId> for marketing visitors); this protects the endpoint itself
// (and the OpenAI budget) from a burst. 20/min comfortably covers an active
// back-and-forth.
export const chatLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  keyGenerator: personOrAddress,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: 'You are sending messages too quickly. Please wait a moment.',
    code: 'RATE_LIMIT_CHAT',
  },
});

// New-conversation creation — anti-abuse on the unauthenticated marketing path,
// where each create can mint a visitor token. 30/hr/IP deters churn/spam while
// leaving plenty of headroom for legitimate visitors who reopen the widget.
export const chatCreateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 30,
  keyGenerator: personOrAddress,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: 'Too many new chats from this network. Please try again later.',
    code: 'RATE_LIMIT_CHAT_CREATE',
  },
});

// CBP filing API calls — protect against accidental hammering of external API
export const ccApiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  keyGenerator: personOrAddress,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: 'Too many filing requests. Please wait a moment before trying again.',
    code: 'RATE_LIMIT_FILING_API',
  },
});

// Public API — per-API-KEY ceiling (not per-IP). The generalLimiter only bounds
// per IP, so a single key hammering from many IPs, or a leaked key, could still
// burst. This caps each key independently. Mounted AFTER apiKeyAuth so
// req.apiContext.keyId is set; keying on the key id (never the IP) also avoids
// the IPv6 key-generator pitfall.
export const apiKeyLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => (req as { apiContext?: { keyId?: string } }).apiContext?.keyId ?? 'unauthenticated',
  message: {
    error: 'API rate limit exceeded for this key. Please slow down.',
    code: 'RATE_LIMIT_API_KEY',
  },
});

/** HTS classifier: each request can make several AI calls. */
export const classifyLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  keyGenerator: personOrAddress,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many HTS suggestion requests. Please wait a minute.' },
});

/** AI reviews of a filing. Their own count: on authLimiter they used up the office's sign-ins. */
export const aiReviewLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  keyGenerator: personOrAddress,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many AI reviews. Please wait a minute.', code: 'RATE_LIMIT_AI_REVIEW' },
});
