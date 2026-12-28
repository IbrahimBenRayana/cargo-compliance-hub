/**
 * Sentry initialization — MUST be the first import in index.ts.
 *
 * Sentry's docs are emphatic about this: the SDK has to be initialized
 * before any other module loads, otherwise it can't instrument the http
 * layer (Express requests, outbound fetches) or capture errors that
 * happen during module loading.
 *
 * We read DSN/environment/release from process.env directly (NOT from
 * config/env.ts) because env.ts validates with Zod at module load — if
 * that throws we want Sentry already wired so it can capture the error
 * instead of dying silently.
 *
 * Sentry is OFF by default — empty DSN means init() is skipped, no events
 * are sent, the SDK is essentially a no-op. Set SENTRY_DSN in prod via
 * GitHub Secrets → VPS .env to enable.
 */

import * as Sentry from '@sentry/node';

/**
 * Addresses of the off-site storage carry its token (services/offsiteCopy.ts),
 * and Sentry would keep them, in traces and next to errors.
 */
export const withoutStorageCalls = Sentry.nativeNodeFetchIntegration({ ignoreOutgoingRequests: (url) => /[?&]sig=/.test(url) });

/** What a person typed is in the request body: importer numbers, some of them Social Security numbers. `sendDefaultPii: false` does not leave it out. */
export function withoutBody<E extends { request?: { data?: unknown } }>(event: E): E {
  if (event.request) delete event.request.data;
  return event;
}

const dsn = process.env.SENTRY_DSN || '';

if (dsn) {
  Sentry.init({
    dsn,
    environment: process.env.SENTRY_ENVIRONMENT || 'production',
    release: process.env.SENTRY_RELEASE || undefined,
    // Performance tracing: 10% of requests get a full trace. Bump per
    // route via Sentry.startSpan(...) for endpoints we care about more.
    tracesSampleRate: 0.1,
    // Send PII (cookies, headers) only if we ever explicitly opt in.
    // Default off — JWT secrets, refresh cookies, etc. would leak.
    sendDefaultPii: false,
    beforeSend: withoutBody,
    beforeSendTransaction: withoutBody,
    integrations: [withoutStorageCalls],
    // Common noisy errors we don't want to alert on.
    ignoreErrors: [
      'ECONNRESET',
      'ECONNABORTED',
      'AbortError',
    ],
  });

  // eslint-disable-next-line no-console
  console.log(`[Sentry] Initialized (env=${process.env.SENTRY_ENVIRONMENT || 'production'})`);
}
