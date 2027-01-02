/**
 * API Client — Typed fetch wrapper with auto-refresh JWT tokens
 */

import { besideThePayload } from '@/lib/entryDraft';
import { shownAs, type Opened } from '@/lib/openRecord';
import type { FdaChoice, FdaProduct, FdaProductInput, Firm, FirmInput, PgaDeclaration, PgaDraftIssue, FirmToCheck, PastRefusalsAnswer } from '@/types/pga';
import { askSameBill, withSameBillReason, type SameBillMatch } from '@/lib/sameBill';
import { askWarnings, withWarningsSeen, type SendWarning } from '@/lib/sendWarnings';
import type { ActionFilter, ActionsPage, DashboardResponse } from '@/types/dashboard';
import type { HtsClassifyResult } from '@/types/htsClassify';
import { needsApproval } from '@/lib/approvalCodes';
import type { ApprovalPast, ApprovalTeam, ApproversChange, QueuedApproval, SendAs } from '@/types/approval';
import type { FilingDocuments } from '@/types/documents';
import type { DocumentPreview, DocumentToCbp, EntryDocumentsToCbp } from '@/types/documentsToCbp';
import type { EntryStatementLine, StaffStatementRow, StatementRead, StatementSummary } from '@/types/statement';
import type { PackQuery, PackSize } from '@/types/auditPack';
import type { CompanyHistory, FilingHistory, HistoryFilter, HistoryKind } from '@/types/history';
import type { AuthSession, LoginResult, MfaMethod, User } from '@/types/auth';
import type { Filing } from '@/types/shipment';
import type { ClientChange, ClientDocument, ClientFilings, FilingKind, PageOf, Bond, BondInput, Client, ClientInput, ClientPage, ClientSearch, ImporterCheck, ImporterCheckInput, PastImporters, PastPick, PowerInput, PowerOfAttorney, RecordFile, SeenSuppliers, SuggestedMid, Supplier, SupplierInput, SendStop } from '@/types/client';
import type { Extraction, ExtractionDecision, ExtractionFilingType, ExtractionStatus, ExtractionSummary } from '@/types/extraction';
import type { IsfBand, OrgPricing } from '@/lib/pricing';

/** No body at all when there is nothing to say. */
const bodyOf = (body: object) => (Object.keys(body).length > 0 ? { body: JSON.stringify(body) } : {});
const API_BASE = import.meta.env.VITE_API_URL || '';

// ─── Shared response envelopes ─────────────────────────────
export interface Pagination {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}
export interface PaginatedResponse<T> {
  data: T[];
  pagination: Pagination;
}
export interface SuccessResponse {
  success: boolean;
  message?: string;
}
export interface MessageResponse {
  message: string;
}

/** Validation issue surfaced by the rule-based validator. */
export interface ValidationIssue {
  field?: string;
  message: string;
  severity: 'critical' | 'warning' | 'info';
  code?: string;
}

// ─── Token Storage ────────────────────────────────────────
// Access token: in-memory only — never localStorage. Lost on tab close,
// regained on demand via /auth/refresh.
// Refresh token: NOT in JS reach. Lives in the mcl_refresh httpOnly
// cookie managed by the server (audit Phase 6). The browser handles
// it automatically when we hit the path-scoped /api/v1/auth/refresh
// endpoint with credentials: 'include'.
let accessToken: string | null = null;

// Remembers the outcome of the most recent /auth/refresh so a late "second
// wave" of 401s on the same page load reuses it instead of starting a SECOND
// token rotation that races the cookie the first rotation just set. See
// tryRefreshToken() below.
let lastRefresh: { at: number; ok: boolean } | null = null;
const REFRESH_REUSE_MS = 4000;

// Drop any legacy localStorage entry from the pre-Phase-6 era so the same
// browser session doesn't keep a now-orphaned token around. Safe to keep
// indefinitely — by the time everyone has rotated, this is a no-op.
try {
  localStorage.removeItem('mcl_refresh');
} catch {
  /* private browsing / SSR fallback */
}

// Signing out can fail to reach the server, which leaves a working refresh
// cookie behind. This keeps the browser signed out until someone signs in.
const SIGNED_OUT = 'mcl_signed_out';
const signedOut = {
  is: () => { try { return localStorage.getItem(SIGNED_OUT) !== null; } catch { return false; } },
  set: () => { try { localStorage.setItem(SIGNED_OUT, '1'); } catch { /* private browsing */ } },
  clear: () => { try { localStorage.removeItem(SIGNED_OUT); } catch { /* private browsing */ } },
};

/** After signing in. */
export function setAccessToken(access: string | null) {
  accessToken = access;
  if (access) signedOut.clear();
}

export function clearTokens() {
  accessToken = null;
  lastRefresh = null;
}

export function getAccessToken() {
  return accessToken;
}

// ─── Core Fetch with Auth ─────────────────────────────────
// Endpoints where a 401 means "these credentials were rejected", not "your
// session expired". Refresh-and-redirect there reloads the login page and
// swallows the error the user needs to see (wrong password, stale MFA token).
const CREDENTIAL_PATHS = new Set([
  '/api/v1/auth/login',
  '/api/v1/auth/mfa/verify',
  '/api/v1/auth/mfa/email/send',
]);

async function apiFetch<T = any>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const url = `${API_BASE}${path}`;
  
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string>),
  };

  if (accessToken) {
    headers['Authorization'] = `Bearer ${accessToken}`;
  }

  let response = await fetch(url, { ...options, headers });

  // If 401, attempt a refresh — the browser will send the httpOnly
  // mcl_refresh cookie if it has one. If it doesn't, the refresh call
  // will fail fast (401) and we surface the original 401 unchanged.
  if (response.status === 401 && !CREDENTIAL_PATHS.has(path)) {
    const refreshed = await tryRefreshToken();
    if (refreshed) {
      headers['Authorization'] = `Bearer ${accessToken}`;
      response = await fetch(url, { ...options, headers });
    } else {
      // Refresh failed — force logout
      clearTokens();
      window.location.href = '/login';
      throw Object.assign(new Error('Session expired'), { status: 401 });
    }
  }

  if (!response.ok) {
    const errorBody = await response.json().catch(() => ({ error: response.statusText }));
    // Email-verification gate: server returned 403 with code='email_not_verified'.
    // The frontend's ProtectedRoute already redirects on app load, but a stale
    // tab whose user state hasn't refreshed could still call a sensitive route.
    // Bounce to /verify-email with the current path as the redirect target.
    if (
      response.status === 403 &&
      errorBody?.code === 'email_not_verified' &&
      typeof window !== 'undefined' &&
      !window.location.pathname.startsWith('/verify-email')
    ) {
      const intent = window.location.pathname + window.location.search;
      window.location.href = `/verify-email?redirect=${encodeURIComponent(intent)}`;
      throw new Error('Email verification required');
    }
    // MFA-enrollment gate: server returned 403 with code='mfa_enrollment_required'
    // (org enforces MFA, user hasn't enrolled). Mirror the email-verify bounce —
    // send a stale tab to /mfa-setup rather than surfacing a raw 403.
    if (
      response.status === 403 &&
      errorBody?.code === 'mfa_enrollment_required' &&
      typeof window !== 'undefined' &&
      !window.location.pathname.startsWith('/mfa-setup')
    ) {
      window.location.href = '/mfa-setup';
      throw new Error('MFA enrollment required');
    }
    const error = new Error(errorBody.error || `HTTP ${response.status}`);
    (error as any).status = response.status;
    (error as any).body = errorBody;
    throw error;
  }

  // 204: done, with nothing to read. response.json() would throw on the empty body.
  if (response.status === 204) return undefined as T;
  return response.json();
}

// Single in-flight refresh promise. Prevents the refresh-token race that
// killed sessions: if N parallel requests all see 401 at once and each
// fires its own refresh, the server rotates the token on the first one
// and rejects the rest — every "loser" then triggers clearTokens() +
// redirect-to-login, kicking the user out mid-flow.
//
// With this guard, the first 401 starts a refresh; concurrent 401s wait
// on the same promise and all see the same outcome.
let refreshInFlight: Promise<boolean> | null = null;

/** Too many requests, or the server is away: that says nothing about the session, so nobody is signed out. */
const notNow = (status: 429 | 503) => {
  const error = status === 429 ? 'Too many requests. Please wait a minute and try again.' : 'We could not reach the server. Please try again.';
  return Object.assign(new Error(error), { status, body: { error } });
};

/** Whether there is a session. Throws when we could not find out. */
async function tryRefreshToken(): Promise<boolean> {
  if (signedOut.is()) return false;

  // Concurrent 401s share the in-flight refresh.
  if (refreshInFlight) return refreshInFlight;

  // A refresh just completed (within the reuse window): the access token it set
  // is still valid, so reuse that outcome and let the caller retry with the new
  // token. This stops a late second 401 from triggering another rotation that
  // would race the freshly-set cookie and bounce the user to /login.
  if (lastRefresh && Date.now() - lastRefresh.at < REFRESH_REUSE_MS) {
    return lastRefresh.ok;
  }

  const inflight = (async () => {
    // credentials: 'include' is what tells the browser to send the
    // path-scoped mcl_refresh cookie. We send no JSON body — the
    // server reads the token from the cookie only (audit Phase 6).
    const res = await fetch(`${API_BASE}/api/v1/auth/refresh`, {
      method: 'POST',
      credentials: 'include',
    }).catch(() => { throw notNow(503); });

    if (res.status === 429) throw notNow(429);
    if (res.status >= 500) throw notNow(503);
    if (!res.ok) return false;

    const data = await res.json().catch(() => { throw notNow(503); });
    accessToken = data.accessToken;
    return true;
  })();

  refreshInFlight = inflight;
  try {
    const ok = await inflight;
    lastRefresh = { at: Date.now(), ok };
    return ok;
  } finally {
    // Release the lock so a later 401 (past the reuse window) can refresh again.
    refreshInFlight = null;
  }
}

// ─── Auth API ─────────────────────────────────────────────
export const authApi = {
  register(data: { email: string; password: string; firstName: string; lastName: string; companyName?: string; iorNumber?: string; inviteToken?: string }) {
    // Phase 6: refresh token now arrives via httpOnly cookie; response body
    // returns the access token + user only. credentials: 'include' so the
    // Set-Cookie response actually lands in the browser.
    return apiFetch<AuthSession>('/api/v1/auth/register', {
      method: 'POST',
      credentials: 'include',
      body: JSON.stringify(data),
    });
  },

  login(email: string, password: string) {
    // May resolve to a full AuthSession OR an MfaChallenge ({ mfaRequired,
    // mfaToken, methods }) when the account has MFA enabled — the caller
    // discriminates via isMfaChallenge().
    return apiFetch<LoginResult>('/api/v1/auth/login', {
      method: 'POST',
      credentials: 'include',
      body: JSON.stringify({ email, password }),
    });
  },

  /**
   * Exchange the login mfaToken + a second-factor code for a real session.
   * No Authorization header — the mfaToken travels in the body. Sends the
   * refresh cookie back (credentials:'include'), identical to login success.
   */
  mfaVerify(mfaToken: string, method: MfaMethod, code: string) {
    return apiFetch<AuthSession>('/api/v1/auth/mfa/verify', {
      method: 'POST',
      credentials: 'include',
      body: JSON.stringify({ mfaToken, method, code }),
    });
  },

  /** Trigger the email-OTP fallback for the current login challenge. */
  mfaEmailSend(mfaToken: string) {
    return apiFetch<{ ok: boolean; expiresInMin: number; cooldownSec: number }>(
      '/api/v1/auth/mfa/email/send',
      { method: 'POST', body: JSON.stringify({ mfaToken }) },
    );
  },

  logout() {
    return apiFetch<MessageResponse>('/api/v1/auth/logout', { method: 'POST' })
      .catch((err) => { signedOut.set(); throw err; })
      .finally(clearTokens);
  },

  me() {
    return apiFetch<User>('/api/v1/auth/me');
  },

  // Invitation lookup for the register page. Public — the token is the credential.
  getInvitation(token: string) {
    return apiFetch<{ email: string; organizationName: string; inviterName: string; role: string }>(
      `/api/v1/auth/invitation/${encodeURIComponent(token)}`,
    );
  },

  // Set-password (sales-led onboarding / reset). Public — the token is the credential.
  validateSetupToken(token: string) {
    return apiFetch<{ valid: boolean; email?: string; error?: string }>(
      `/api/v1/auth/set-password/${encodeURIComponent(token)}`,
    );
  },

  /** Email a 1-hour password reset link (same response whether or not the account exists). */
  forgotPassword(email: string) {
    return apiFetch<{ success: true; message: string }>('/api/v1/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
  },

  setPassword(token: string, password: string) {
    return apiFetch<{ success: true }>('/api/v1/auth/set-password', {
      method: 'POST',
      body: JSON.stringify({ token, password }),
    });
  },

  verifyEmailState() {
    return apiFetch<{
      emailVerified: boolean;
      email: string;
      canResend: boolean;
      cooldownRemainingSec: number;
      codeLength: number;
    }>('/api/v1/auth/verify-email/state');
  },

  verifyEmailResend() {
    return apiFetch<{ ok: boolean; alreadyVerified?: boolean; cooldownSec?: number; expiresInMin?: number }>(
      '/api/v1/auth/verify-email/resend',
      { method: 'POST' },
    );
  },

  verifyEmailConfirm(code: string) {
    return apiFetch<{ ok: boolean }>(
      '/api/v1/auth/verify-email/confirm',
      { method: 'POST', body: JSON.stringify({ code }) },
    );
  },
};

// ─── Filings API ──────────────────────────────────────────
export interface FilingListParams {
  /** One status, or several joined with commas. */
  status?: string;
  filingType?: string;
  search?: string;
  /** Country codes of the first commodity, joined with commas. */
  origin?: string;
  /** ISO instants bounding the estimated departure. */
  etdFrom?: string;
  etdTo?: string;
  consolidationId?: string;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
  page?: number;
  limit?: number;
}

/** Counts for the Shipments filters: statuses under the other filters, and every origin shipped from. */
export interface FilingFacets {
  status: Record<string, number>;
  origins: { code: string; count: number }[];
}

/** A CBP condition as the server describes it (services/cbp/conditions). */
export interface CbpConditionView {
  source: string;
  code: string;
  severity?: string;
  narrative: string;
  explanation?: string;
  /** Plain-language "what this means / what to do". */
  guidance?: string;
  blocking: boolean;
  audience: 'filer' | 'operations';
  pointers?: { type: string; text: string }[];
}

export interface CbpResponseSummary {
  application: string;
  verdict: 'ACCEPTED' | 'REJECTED' | 'CONDITIONAL' | 'INFO';
  conditions: CbpConditionView[];
  keys: { entryNumber?: string; isfTransactionNumber?: string };
  narrative?: string;
}

export interface FilingCbpActivity {
  filing: { id: string; status: string; cbpState: string; pendingAction: string | null; isfFilerCode: string | null; cbpTransactionId: string | null; rejectedChanges?: Record<string, unknown> | null };
  transmissions: Array<{
    id: string;
    environment: string;
    action: string | null;
    filerCode: string;
    status: string;
    sentAt: string | null;
    respondedAt: string | null;
    createdAt: string;
    lastError: string | null;
    isfTransactionNumber: string | null;
    /** CBP wrote about it after our staff found that CBP did not have it. */
    answeredAfterAll?: boolean;
    inbound: Array<{ id: string; application: string | null; receivedAt: string; parsed: CbpResponseSummary | null; /** 'cbp_transmission': it came after our staff found that CBP did not have this send. */ matchedEntityType?: string | null }>;
    /** Sent, and CBP hasn't answered within the expected time (BUG-022). */
    overdue?: boolean;
  }>;
}

/** One transmission to CBP and the messages CBP sent back for it. */
export type CbpTransmissionView = FilingCbpActivity['transmissions'][number] & { application?: string };

export interface EntryCbpActivity {
  entry: {
    id: string; status: AbiDocumentStatus; cbpState: AbiDocument['cbpState']; pendingAction: AbiDocument['pendingAction']; entryNumber: string | null;
    entrySummaryStatus: string | null; cargoReleaseStatus: string | null; releaseRequested: boolean;
    onFileUncertain?: boolean;
    /** A release sent before the summary. */
    cargoRelease?: CargoReleaseView | null;
    pgaSummary?: PgaSummary | null;
  };
  transmissions: CbpTransmissionView[];
}

export interface SameBillFiling {
  id: string;
  status: string;
  masterBol: string | null;
  houseBol: string | null;
  createdAt: string;
}

export const filingsApi = {
  list(params?: FilingListParams) {
    const query = new URLSearchParams();
    if (params) {
      Object.entries(params).forEach(([k, v]) => {
        if (v !== undefined && v !== '') query.set(k, String(v));
      });
    }
    const qs = query.toString();
    return apiFetch<PaginatedResponse<Filing>>(`/api/v1/filings${qs ? `?${qs}` : ''}`);
  },

  facets(params?: Pick<FilingListParams, 'search' | 'origin' | 'etdFrom' | 'etdTo'>) {
    const query = new URLSearchParams();
    Object.entries(params ?? {}).forEach(([k, v]) => {
      if (v !== undefined && v !== '') query.set(k, String(v));
    });
    const qs = query.toString();
    return apiFetch<FilingFacets>(`/api/v1/filings/facets${qs ? `?${qs}` : ''}`);
  },

  get(id: string) {
    return apiFetch<Filing>(`/api/v1/filings/${id}`);
  },

  /** Other live ISFs in the org on the same bill (house number, or master for a regular bill). */
  sameBill(params: { masterBol?: string; houseBol?: string; excludeId?: string }) {
    const query = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => { if (v) query.set(k, v); });
    return apiFetch<{ data: SameBillFiling[]; total: number }>(`/api/v1/filings/same-bill?${query.toString()}`);
  },

  create(data: Partial<Filing> & Record<string, unknown>) {
    return apiFetch<Filing>('/api/v1/filings', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  /**
   * Create a consolidation: N draft filings sharing one Master BOL.
   * `data` matches the standard create payload but uses `houseBills: string[]`
   * instead of a single `houseBol`. Returns the generated consolidationId and
   * the N created filings.
   */
  createConsolidation(data: Partial<Filing> & { houseBills: string[] } & Record<string, unknown>) {
    return apiFetch<{ consolidationId: string; count: number; filings: Filing[] }>(
      '/api/v1/filings/consolidation',
      {
        method: 'POST',
        body: JSON.stringify(data),
      },
    );
  },

  update(id: string, data: Partial<Filing> & Record<string, unknown>) {
    return apiFetch<Filing>(`/api/v1/filings/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  },

  /** Lightweight sibling list for a consolidation — used by the strip + popover. */
  getConsolidation(consolidationId: string) {
    return apiFetch<{
      consolidationId: string;
      count: number;
      filings: Array<{
        id: string;
        houseBol: string | null;
        masterBol: string | null;
        status: string;
        createdAt: string;
        filingDeadline: string | null;
      }>;
    }>(`/api/v1/filings/consolidations/${consolidationId}`);
  },

  delete(id: string) {
    return apiFetch<MessageResponse>(`/api/v1/filings/${id}`, { method: 'DELETE' });
  },

  submit(id: string, opened: Opened = {}, sendAs: SendAs = {}) {
    return withWarningsSeen((seen) => withSameBillReason('isf', (duplicateReason) => apiFetch<{
      filing: Filing;
      ccFilingId: string | null;
      sendResponse?: { success?: boolean; 'Documents sent'?: number } & Record<string, unknown>;
      /** Present when the org files through the native engine. */
      native?: { transmissionId: string; outcome: 'SENT' | 'UNKNOWN'; filerCode: string; status: string; pendingAction: string | null };
    }>(`/api/v1/filings/${id}/submit`, { method: 'POST', ...bodyOf({ ...opened, ...sendAs, ...seen, ...(duplicateReason && { duplicateReason }) }) }), !!sendAs.askApproval), undefined, undefined, !!sendAs.askApproval);
  },

  amend(id: string, data?: Partial<Filing> & Record<string, unknown>, sendAs: SendAs = {}) {
    return withWarningsSeen((seen) => withSameBillReason('isf', (duplicateReason) => apiFetch<{ filing: Filing }>(`/api/v1/filings/${id}/amend`, {
      method: 'POST',
      ...bodyOf({ ...data, ...sendAs, ...seen, ...(duplicateReason && { duplicateReason }) }),
    }), !!sendAs.askApproval), undefined, undefined, !!sendAs.askApproval);
  },

  cancel(id: string, reason?: string, sendAs: SendAs = {}) {
    return apiFetch<{ filing: Filing }>(`/api/v1/filings/${id}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ reason, ...sendAs }),
    });
  },

  duplicate(id: string) {
    return apiFetch<Filing>(`/api/v1/filings/${id}/duplicate`, { method: 'POST' });
  },

  saveAsTemplate(id: string, name: string) {
    return apiFetch<{ id: string; name: string; filingType: string }>(`/api/v1/filings/${id}/save-template`, {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
  },

  validate(id: string) {
    return apiFetch<{ valid: boolean; errors: ValidationIssue[]; score: number; criticalCount: number; warningCount: number; infoCount: number }>(`/api/v1/filings/${id}/validate`, { method: 'POST' });
  },

  /** Native CBP activity: transmissions with CBP's decoded responses. */
  cbpActivity(id: string) {
    return apiFetch<FilingCbpActivity>(`/api/v1/filings/${id}/cbp`);
  },

  checkStatus(id: string) {
    return apiFetch<{
      filing: Filing;
      ccStatus: unknown;
      messages: unknown[];
      statusChanged: boolean;
      newStatus: string | null;
      eventSummary: unknown;
      lastEvent: unknown;
    }>(`/api/v1/filings/${id}/check-status`, { method: 'POST' });
  },

  checkAllStatuses() {
    return apiFetch<{
      checked: number;
      updated: number;
      results: Array<{ filingId: string; bol: string; oldStatus: string; newStatus: string | null; statusChanged: boolean }>;
    }>('/api/v1/filings/check-all-statuses', { method: 'POST' });
  },

  stats() {
    return apiFetch<{ total: number; statusCounts: Record<string, number>; recentFilings: Filing[] }>('/api/v1/filings/stats/overview');
  },
};

// ─── Submission Logs API ──────────────────────────────────
export interface SubmissionLogEntry {
  id: string;
  orgId: string;
  userId: string | null;
  filingId: string | null;
  method: string;
  url: string;
  requestPayload: Record<string, unknown> | null;
  responseStatus: number;
  responseBody: Record<string, unknown> | null;
  latencyMs: number;
  errorMessage: string | null;
  createdAt: string;
}

export const submissionLogsApi = {
  list(params?: { filingId?: string; page?: number; limit?: number; sends?: '1' }) {
    const query = new URLSearchParams();
    if (params) {
      Object.entries(params).forEach(([k, v]) => {
        if (v !== undefined) query.set(k, String(v));
      });
    }
    const qs = query.toString();
    return apiFetch<PaginatedResponse<SubmissionLogEntry>>(`/api/v1/submission-logs${qs ? `?${qs}` : ''}`);
  },
};

// ─── Notifications API ────────────────────────────────────
import type {
  NotificationListResponse,
  NotificationSeverity,
  NotificationPreference,
  NotificationPreferencesResponse,
} from '@/types/notification';

export interface NotificationsListParams {
  unreadOnly?: boolean;
  severity?: NotificationSeverity;
}

export const notificationsApi = {
  list(params: NotificationsListParams = {}) {
    const qs = new URLSearchParams();
    if (params.unreadOnly) qs.set('unreadOnly', 'true');
    if (params.severity) qs.set('severity', params.severity);
    const suffix = qs.toString();
    return apiFetch<NotificationListResponse>(`/api/v1/notifications${suffix ? `?${suffix}` : ''}`);
  },

  markRead(id: string) {
    return apiFetch<SuccessResponse>(`/api/v1/notifications/${id}/read`, { method: 'PATCH' });
  },

  markAllRead() {
    return apiFetch<{ updated: number }>('/api/v1/notifications/read-all', { method: 'POST' });
  },

  // Phase 5 — preferences
  listPreferences() {
    return apiFetch<NotificationPreferencesResponse>('/api/v1/notifications/preferences');
  },

  updatePreferences(preferences: NotificationPreference[]) {
    return apiFetch<{ message: string; count: number }>('/api/v1/notifications/preferences', {
      method: 'PATCH',
      body: JSON.stringify({ preferences }),
    });
  },
};

// ─── Integrations API ─────────────────────────────────────
export const integrationsApi = {
  testConnection() {
    return apiFetch<{ connected: boolean; environment: string }>('/api/v1/integrations/test', { method: 'POST' });
  },

  classifyHTS(description: string) {
    return apiFetch<HtsClassifyResult>('/api/v1/integrations/hts-classify', {
      method: 'POST',
      body: JSON.stringify({ description }),
    });
  },

  getMIDList() {
    return apiFetch<{ data: Array<{ mid: string; name?: string; address?: string }> }>('/api/v1/integrations/mid-list');
  },

  testEmail() {
    return apiFetch<{ success: boolean; message?: string; error?: string }>('/api/v1/integrations/test-email', { method: 'POST' });
  },

  getEmailStatus() {
    return apiFetch<{ configured: boolean; connected: boolean; from: string; error?: string }>('/api/v1/integrations/email-status');
  },
};

// ─── Templates API ────────────────────────────────────────
export interface FilingTemplate {
  id: string;
  orgId: string;
  name: string;
  filingType: string;
  templateData: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export const templatesApi = {
  list(params?: { filingType?: string; search?: string }) {
    const query = new URLSearchParams();
    if (params) {
      Object.entries(params).forEach(([k, v]) => {
        if (v !== undefined) query.set(k, String(v));
      });
    }
    const qs = query.toString();
    return apiFetch<{ data: FilingTemplate[] }>(`/api/v1/templates${qs ? `?${qs}` : ''}`);
  },

  get(id: string) {
    return apiFetch<FilingTemplate>(`/api/v1/templates/${id}`);
  },

  create(data: { name: string; filingType: string; templateData?: Record<string, unknown> }) {
    return apiFetch<FilingTemplate>('/api/v1/templates', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  update(id: string, data: { name?: string; templateData?: Record<string, unknown> }) {
    return apiFetch<FilingTemplate>(`/api/v1/templates/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  },

  delete(id: string) {
    return apiFetch<SuccessResponse>(`/api/v1/templates/${id}`, { method: 'DELETE' });
  },

  apply(id: string) {
    return apiFetch<Filing>(`/api/v1/templates/${id}/apply`, { method: 'POST' });
  },
};

// ─── Settings API ─────────────────────────────────────────
export interface OrgAddress {
  street?: string;
  city?: string;
  state?: string;
  zip?: string;
  country?: string;
}

export interface SettingsProfile {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  role: string;
  createdAt: string;
  lastLoginAt: string | null;
  organization: {
    id: string;
    name: string;
    iorNumber: string | null;
    einNumber: string | null;
    ccEnvironment: string;
    address: OrgAddress | null;
  };
}

export interface SettingsOrganization {
  id: string;
  name: string;
  iorNumber: string | null;
  einNumber: string | null;
  ccEnvironment: string;
  address: OrgAddress | null;
  phone: string | null;
  createdAt: string;
  _count: { users: number; filings: number; filingTemplates: number };
}

export const settingsApi = {
  getProfile() {
    return apiFetch<SettingsProfile>('/api/v1/settings/profile');
  },

  updateProfile(data: { firstName?: string; lastName?: string; email?: string }) {
    return apiFetch<SettingsProfile>('/api/v1/settings/profile', {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  },

  changePassword(currentPassword: string, newPassword: string) {
    return apiFetch<SuccessResponse>('/api/v1/settings/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    });
  },

  getOrganization() {
    return apiFetch<SettingsOrganization>('/api/v1/settings/organization');
  },

  updateOrganization(data: { name?: string; iorNumber?: string; einNumber?: string; address?: OrgAddress; phone?: string; website?: string }) {
    return apiFetch<SettingsOrganization>('/api/v1/settings/organization', {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  },

  // ── Two-factor authentication (authed; re-auth via password) ──
  /** Begin enrollment: re-auth with password, get a pending TOTP secret + QR URI. */
  mfaSetup(password: string) {
    return apiFetch<{ otpauthUri: string; secretBase32: string }>('/api/v1/auth/mfa/setup', {
      method: 'POST',
      body: JSON.stringify({ password }),
    });
  },

  /** Activate MFA by confirming a live code against the pending secret; returns recovery codes. */
  mfaEnable(code: string) {
    return apiFetch<{ recoveryCodes: string[] }>('/api/v1/auth/mfa/enable', {
      method: 'POST',
      body: JSON.stringify({ code }),
    });
  },

  /** Turn MFA off — requires password + a current TOTP or recovery code. */
  mfaDisable(password: string, code: string) {
    return apiFetch<{ ok: true }>('/api/v1/auth/mfa/disable', {
      method: 'POST',
      body: JSON.stringify({ password, code }),
    });
  },

  /** Regenerate the recovery-code set (invalidates the old one). */
  mfaRecoveryCodes(password: string) {
    return apiFetch<{ recoveryCodes: string[] }>('/api/v1/auth/mfa/recovery-codes', {
      method: 'POST',
      body: JSON.stringify({ password }),
    });
  },

  // ── Entry number blocks (filer-assigned ranges) ──
  listEntryBlocks() {
    return apiFetch<{ data: EntryNumberBlock[] }>('/api/v1/settings/entry-blocks');
  },

  createEntryBlock(data: { rangeStart: number; rangeEnd: number; label?: string }) {
    return apiFetch<{ data: EntryNumberBlock }>('/api/v1/settings/entry-blocks', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  updateEntryBlock(id: string, data: { active?: boolean; label?: string | null; rangeEnd?: number }) {
    return apiFetch<{ data: EntryNumberBlock }>(`/api/v1/settings/entry-blocks/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  },
};

/** A filer's pre-issued entry-number range (settings/entry-blocks). */
export interface EntryNumberBlock {
  id: string;
  filerCode: string;
  rangeStart: number;
  rangeEnd: number;
  nextSequence: number;
  active: boolean;
  label: string | null;
  createdAt: string;
  used: number;
  remaining: number;
  exhausted: boolean;
}

// ─── Bulk Operations API ──────────────────────────────────
export const bulkApi = {
  /**
   * As the list shows them: one that was changed since is not sent. With
   * `askWhereNeeded`, approval is asked for those that need one; `asked` counts them.
   */
  async submit(filings: Array<{ id: string; version?: number }>, askWhereNeeded = false) {
    const opened = new Map(filings.map((f) => [f.id, shownAs(f)]));
    const all = (some: typeof filings, sendAs: SendAs) => apiFetch<{
      submitted: number; failed: number; skipped: number;
      results: Array<{
        filingId: string; bol: string; success: boolean; error?: string; issues?: Array<{ field: string; message: string }>; newStatus?: string; code?: string;
        /** Approval was asked for; nothing went out. */
        asked?: boolean;
        sameBill?: { matches: SameBillMatch[]; total: number; earlier?: boolean }; warnings?: SendWarning[];
      }>;
      skippedIds: string[];
    }>('/api/v1/filings/bulk-submit', {
      method: 'POST',
      body: JSON.stringify({
        ...sendAs,
        filingIds: some.map((f) => f.id),
        versions: Object.fromEntries(some.flatMap((f) => (f.version === undefined ? [] : [[f.id, f.version]]))),
        editor: shownAs({ version: 0 }).editor,
      }),
    });
    const answer = await all(filings, {});
    const asking = new Set(askWhereNeeded ? answer.results?.filter((r) => needsApproval(r.code)).map((r) => r.filingId) : []);
    if (asking.size > 0) {
      try {
        const more = new Map((await all(filings.filter((f) => asking.has(f.id)), { askApproval: true })).results.map((r) => [r.filingId, r]));
        answer.results = answer.results.map((r) => more.get(r.filingId) ?? r);
      } catch {
        // The others were sent: these stay listed as needing approval.
      }
    }
    for (const r of answer.results ?? []) {
      // `several`: still one of many, so it never counts as an approver's own approval.
      const post = (body: object) => apiFetch(`/api/v1/filings/${r.filingId}/submit`, { method: 'POST', body: JSON.stringify({ ...opened.get(r.filingId), ...body, several: true }) });
      // The question said that approval is asked for, so nothing goes out on that answer, also not what is approved already.
      const send = (more: object) => post(askWhereNeeded ? { ...more, askApproval: true } : more);
      const duplicateReason = r.sameBill && await askSameBill('isf', r.sameBill, askWhereNeeded);
      const about = `Bill ${r.bol}`;
      const seen = !!r.warnings && await askWarnings(r.warnings, about, askWhereNeeded);
      if (!duplicateReason && !seen) continue;
      try {
        // The bill is only looked at once the warnings are out of the way.
        await (seen ? withWarningsSeen((yes) => withSameBillReason('isf', (reason) => send({ ...yes, ...(reason && { duplicateReason: reason }) }), askWhereNeeded), about, r.warnings, askWhereNeeded) : send({ duplicateReason }));
        Object.assign(r, { success: true, error: undefined, newStatus: 'submitted' });
        answer.submitted += 1;
        answer.failed -= 1;
      } catch (err) {
        const body = (err as { body?: { error?: string; code?: string } }).body;
        Object.assign(r, { error: body?.error ?? (err as Error).message, code: body?.code });
      }
    }
    for (const r of answer.results ?? []) if (r.code === 'APPROVAL_REQUESTED') r.asked = true;
    const asked = (answer.results ?? []).filter((r) => r.asked).length;
    return { ...answer, asked, failed: answer.failed - asked };
  },

  delete(filingIds: string[]) {
    return apiFetch<{ deleted: number; wereSent?: number; requested: number }>('/api/v1/filings/bulk-delete', {
      method: 'POST',
      body: JSON.stringify({ filingIds }),
    });
  },
};

// ─── File Upload Helper (FormData, no JSON content-type) ──
async function apiUpload<T = any>(path: string, formData: FormData): Promise<T> {
  const url = `${API_BASE}${path}`;
  const headers: Record<string, string> = {};
  if (accessToken) {
    headers['Authorization'] = `Bearer ${accessToken}`;
  }
  // Do NOT set Content-Type — browser sets multipart boundary automatically

  let response = await fetch(url, { method: 'POST', headers, body: formData });

  if (response.status === 401) {
    const refreshed = await tryRefreshToken();
    if (refreshed) {
      headers['Authorization'] = `Bearer ${accessToken}`;
      response = await fetch(url, { method: 'POST', headers, body: formData });
    } else {
      clearTokens();
      window.location.href = '/login';
      throw Object.assign(new Error('Session expired'), { status: 401 });
    }
  }

  if (!response.ok) {
    const errorBody = await response.json().catch(() => ({ error: response.statusText }));
    const error = new Error(errorBody.error || `HTTP ${response.status}`);
    (error as any).status = response.status;
    (error as any).body = errorBody;
    throw error;
  }

  return response.json();
}

// ─── File Download Helper ─────────────────────────────────
async function apiDownload(path: string): Promise<{ blob: Blob; filename: string }> {
  const url = `${API_BASE}${path}`;
  const headers: Record<string, string> = {};
  if (accessToken) {
    headers['Authorization'] = `Bearer ${accessToken}`;
  }

  let response = await fetch(url, { headers });

  if (response.status === 401) {
    const refreshed = await tryRefreshToken();
    if (refreshed) {
      headers['Authorization'] = `Bearer ${accessToken}`;
      response = await fetch(url, { headers });
    }
  }

  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw Object.assign(new Error(`Download failed: ${response.status}`), { status: response.status, body });
  }

  const disposition = response.headers.get('Content-Disposition') || '';
  const filenameMatch = disposition.match(/filename="(.+?)"/);
  const filename = filenameMatch?.[1] || 'download';

  return { blob: await response.blob(), filename };
}

// ─── Documents API ────────────────────────────────────────
const documentsAt = (kind: HistoryKind, id: string) => `/api/v1/records/${kind}/${id}/documents`;
const auditPacksAt = '/api/v1/audit-packs';
export const auditPacksApi = {
  size: (query: PackQuery) => apiFetch<PackSize>(`${auditPacksAt}/size${buildQuery({ ...query })}`),
  /** Of one filing, or of what was sent for a client or in a period. */
  async download(what: { kind: HistoryKind; id: string } | PackQuery) {
    const file = await apiDownload('kind' in what ? `${auditPacksAt}/${what.kind}/${what.id}` : `${auditPacksAt}${buildQuery({ ...what })}`);
    // One that broke off can look finished to the browser. A whole zip ends with this record.
    const end = new Uint8Array(await file.blob.slice(-22).arrayBuffer());
    if ([0x50, 0x4b, 0x05, 0x06].some((b, i) => end[i] !== b)) throw new Error('The download broke off');
    return file;
  },
};

export const documentsApi = {
  list: (kind: HistoryKind, id: string) => apiFetch<FilingDocuments>(documentsAt(kind, id)),
  /** `type`: one for each file, in the same order. */
  add(kind: HistoryKind, id: string, files: Array<{ file: File; type: string }>) {
    const form = new FormData();
    // Before the files: the server reads a form in order.
    form.append('documentType', files.map((f) => f.type).join(','));
    for (const { file } of files) form.append('files', file);
    return apiUpload<{ count: number }>(documentsAt(kind, id), form);
  },
  file: (kind: HistoryKind, id: string, documentId: string) => apiDownload(`${documentsAt(kind, id)}/${documentId}/file`),
  remove: (kind: HistoryKind, id: string, documentId: string) => apiFetch<SuccessResponse>(`${documentsAt(kind, id)}/${documentId}`, { method: 'DELETE' }),
  replaced: (kind: HistoryKind, id: string, documentId: string, reason: string) =>
    apiFetch<SuccessResponse>(`${documentsAt(kind, id)}/${documentId}/replaced`, { method: 'POST', body: JSON.stringify({ reason }) }),
};

/** Documents of an entry, to CBP (docs/specs/dis.md). */
export const entryDocumentsApi = {
  list: (entryId: string) => apiFetch<EntryDocumentsToCbp>(`/api/v1/dis/entries/${entryId}`),
  preview: (entryId: string, body: DocumentToCbp) => apiFetch<DocumentPreview>(`/api/v1/dis/entries/${entryId}/preview`, { method: 'POST', body: JSON.stringify(body) }),
  send: (entryId: string, body: DocumentToCbp & SendAs) => apiFetch<{ submissionId: string; status: 'SENT' | 'UNKNOWN' }>(`/api/v1/dis/entries/${entryId}/send`, { method: 'POST', body: JSON.stringify(body) }),
};

// ─── Document extraction (prefill an ISF from shipping documents) ──
export const extractionsApi = {
  /** Uploads the documents and starts reading them. Poll `get` for the result. */
  start(files: File[], filingType: ExtractionFilingType, filingId?: string) {
    const formData = new FormData();
    formData.set('filingType', filingType);
    if (filingId) formData.set('filingId', filingId);
    files.forEach((f) => formData.append('files', f));
    return apiUpload<{ id: string; status: ExtractionStatus }>('/api/v1/extractions', formData);
  },
  get(id: string) {
    return apiFetch<Extraction>(`/api/v1/extractions/${id}`);
  },
  /** Reviews that can be opened again: a filing's, or the caller's own that were never applied. */
  list(filingId?: string) {
    return apiFetch<{ extractions: ExtractionSummary[] }>(`/api/v1/extractions${filingId ? `?filingId=${encodeURIComponent(filingId)}` : ''}`);
  },
  /** A page as an image. Fetched with the session, so it cannot be an <img src>. */
  async pageImage(id: string, documentId: string, page: number): Promise<Blob> {
    return (await apiDownload(`/api/v1/extractions/${id}/documents/${documentId}/pages/${page}`)).blob;
  },
  /** Records what the user accepted. Never sends field values: those reach the filing when the wizard is saved. */
  decide(id: string, decisions: ExtractionDecision[], filingId?: string) {
    return apiFetch<Extraction>(`/api/v1/extractions/${id}/decisions`, {
      method: 'POST', body: JSON.stringify({ decisions, ...(filingId ? { filingId } : {}) }),
    });
  },
  discard(id: string) {
    return apiFetch<SuccessResponse>(`/api/v1/extractions/${id}`, { method: 'DELETE' });
  },
};

// ─── Export API ───────────────────────────────────────────
export const exportApi = {
  csvUrl(params?: { status?: string; filingType?: string }) {
    const query = new URLSearchParams();
    if (params?.status) query.set('status', params.status);
    if (params?.filingType) query.set('filingType', params.filingType);
    const qs = query.toString();
    return `${API_BASE}/api/v1/export/csv${qs ? `?${qs}` : ''}`;
  },

  pdfUrl(filingId: string) {
    return `${API_BASE}/api/v1/export/pdf/${filingId}`;
  },

  summaryPdfUrl(params?: { status?: string; filingType?: string }) {
    const query = new URLSearchParams();
    if (params?.status) query.set('status', params.status);
    if (params?.filingType) query.set('filingType', params.filingType);
    const qs = query.toString();
    return `${API_BASE}/api/v1/export/pdf-summary${qs ? `?${qs}` : ''}`;
  },

  async downloadCsv(params?: { status?: string; filingType?: string }) {
    return apiDownload(`/api/v1/export/csv${buildQuery(params)}`);
  },

  async downloadPdf(filingId: string) {
    return apiDownload(`/api/v1/export/pdf/${filingId}`);
  },

  async downloadSummaryPdf(params?: { status?: string; filingType?: string }) {
    return apiDownload(`/api/v1/export/pdf-summary${buildQuery(params)}`);
  },
};

// ─── Billing API (card-on-file, immediate per-shipment charge) ─────────────
export type { IsfBand, OrgPricing };
export type BillingCard = { brand: string | null; last4: string | null; expMonth: number | null; expYear: number | null };
export type BillingBankAccount = { bankName: string | null; last4: string | null };

/** One line of a monthly invoice (or of the month-to-date estimate). */
export interface InvoiceLine {
  code: 'minimum' | 'isf_overage' | 'isf_band' | 'entry_linked' | 'entry';
  description: string;
  quantity: number;
  unitCents: number | null;
  amountCents: number;
}

export const billingApi = {
  subscription() {
    return apiFetch<{
      plan: {
        id: string;
        name: string;
        description: string | null;
        /** This org's price of one accepted ISF (cents). Owners and admins only. */
        perFilingCents: number | null;
        /** Self-serve plan (false = set up by MyCargoLens). */
        isPublic: boolean;
        capabilities: string[];
        features: string[];
      } | null;
      capabilities: string[];
      /** This org's prices by what was filed; entry prices null = entries not offered. */
      pricing: OrgPricing | null;
      /** Nothing this org files costs money: show no card, charge or price text. */
      noCharge?: boolean;
      /** May submit/file: a card is on file (or a $0 tier) and no unpaid charge. */
      canFile: boolean;
      status: string | null;
      delinquent: boolean;
      /** A card is on file. Every role sees this. */
      cardOnFile: boolean;
      /** Saved card summary. Owners and admins only; null otherwise or when none on file. */
      card: BillingCard | null;
      /** "card" = charged per filing; "invoiced" = monthly invoice by ACH. */
      billingMode: 'card' | 'invoiced';
      /** New submissions are on hold (e.g. an overdue invoice). */
      billingHold: boolean;
      /** Invoiced accounts only: terms, ACH account and this month so far. Owners and admins only. */
      invoicing: {
        monthlyMinimumCents: number;
        includedIsfs: number;
        /** Lower rates by monthly volume, in order (pilot ladder: $4 from the 251st). */
        isfBands: IsfBand[];
        bankAccount: BillingBankAccount | null;
        monthToDate: { isfs: number; shipments: number; estimatedCents: number; lines: InvoiceLine[] };
      } | null;
      // This calendar month's charged shipments + running total.
      usage: {
        periodStart: string | null;
        periodEnd: string | null;
        filingsBilled: number;
        /** Owners and admins only. */
        amountCents: number | null;
      };
    }>('/api/v1/billing/subscription');
  },

  /** Publishable key for mounting Stripe Elements. */
  config() {
    return apiFetch<{ publishableKey: string; configured: boolean }>('/api/v1/billing/config');
  },

  /** Choose or change the plan tier (no charge, no card re-entry). */
  selectTier(body: { planId: string }) {
    return apiFetch<{ planId: string; canFile: boolean; cardOnFile: boolean }>('/api/v1/billing/select-tier', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  /** Start saving a card — returns a SetupIntent client secret for Elements. */
  /** `us_bank_account` = ACH Direct Debit for invoiced accounts. */
  createSetupIntent(method: 'card' | 'us_bank_account' = 'card') {
    return apiFetch<{ clientSecret: string }>('/api/v1/billing/setup-intent', { method: 'POST', body: JSON.stringify({ method }) });
  },

  /** Confirm the saved card after Elements confirms the SetupIntent. */
  saveCard(body: { setupIntentId: string }) {
    return apiFetch<{
      card: BillingCard | null;
      bankAccount: BillingBankAccount | null;
      canFile?: boolean;
      /** A bank account awaiting micro-deposit verification. */
      pending?: boolean;
      message?: string;
    }>('/api/v1/billing/card', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  createPortalSession() {
    return apiFetch<{ url: string }>('/api/v1/billing/portal-session', {
      method: 'POST',
    });
  },
};

export type BillingSubscription = Awaited<ReturnType<typeof billingApi.subscription>>;

// ─── API Keys API (public API credentials) ────────────────
// Customer-managed credentials for the public API. Create/revoke are
// owner/admin only (server enforces). The full secret `key` is returned
// exactly once on create and never again — surface it to the user immediately.
export interface ApiKey {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

/** Create response: same shape as a list row plus the one-time secret. */
export interface ApiKeyCreated {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  key: string;
}

export const apiKeysApi = {
  list() {
    return apiFetch<{ apiKeys: ApiKey[] }>('/api/v1/api-keys');
  },

  create(body: { name: string; scopes: string[] }) {
    return apiFetch<ApiKeyCreated>('/api/v1/api-keys', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  revoke(id: string) {
    return apiFetch<{ success: true }>(`/api/v1/api-keys/${id}`, { method: 'DELETE' });
  },
};

// ─── Platform Admin API (client provisioning) ─────────────
// Only reachable by platform admins (server enforces requirePlatformAdmin).
export interface AdminOrganization {
  id: string;
  name: string;
  iorNumber: string | null;
  maxUsers: number;
  createdAt: string;
  plan: { id: string; name: string } | null;
  subscriptionStatus: string | null;
  /** The org's own prices (cents; null = default) and what they resolve to. */
  pricing: (AdminPriceOverrides & { effective: OrgPricing }) | null;
  billing: AdminBillingTerms & { bankAccount: BillingBankAccount | null } | null;
  cardOnFile: boolean;
  owner: { email: string; firstName: string | null; lastName: string | null; emailVerified: boolean } | null;
  userCount: number;
  filingCount: number;
  cbp: OrgCbpSetup | null;
}

/** A client's CBP identity, set by MyCargoLens (native go-live Phase 2). */
export interface OrgCbpSetup {
  gateway: 'NATIVE' | 'CC';
  filerCode: string | null;
  isfFilerModeDefault: 'SIGMA' | 'CLIENT';
  /** CBP-assigned ACE Air Manifest originator (7 letters/digits); null until CBP assigns it. */
  airAmsOriginator: string | null;
  serviceCenterApprovedAt: string | null;
  serviceCenterApprovedBy: string | null;
  /** CBP approves in-bond separately from entries and ISF. */
  inbondApprovedAt: string | null;
  notes: string | null;
}

/** What a member sees about their org's CBP identity. */
export interface OrgCbpIdentity {
  filerCode: string | null;
  gateway: 'NATIVE' | 'CC';
  isfFilerModeDefault: 'SIGMA' | 'CLIENT';
  serviceCenterApprovedAt: string | null;
  /** Left out while this user does not see in-bond sending. */
  inbondApprovedAt?: string | null;
  /** Ours, for the client's letter of intent to CBP. */
  sigmaFilerCode: string;
  sigmaPortCode: string;
  environment: 'NONE' | 'CERT' | 'PROD';
  /** The org's own CTPAT status as a filer (self-attested). */
  ctpatStatus: CtpatStatus;
  /** How the org pays its own statements; only while CBP_STATEMENTS shows them. */
  statements?: OrgStatementPayer;
}

export interface OrgStatementPayer {
  achMethod: 'DEBIT' | 'CREDIT' | 'NONE' | null;
  pmsEnrolled: boolean | null;
  statementBranch: string | null;
  achRefundSetUp: boolean | null;
  /** ••••12. Sent back as it came, it is kept; empty clears it. */
  payerUnitNumber: string | null;
}

export interface AdminPriceOverrides {
  isfCents: number | null;
  entryLinkedCents: number | null;
  entryOnlyCents: number | null;
}

export interface AdminBillingTerms {
  mode: 'card' | 'invoiced';
  monthlyMinimumCents: number | null;
  includedIsfs: number | null;
  isfBands: IsfBand[];
  /** YYYY-MM-DD; nothing before it is invoiced. */
  billingStartsOn: string | null;
  billingHold: boolean;
}

export interface AdminInvoice {
  id: string;
  period: string;
  kind: 'usage' | 'prepay';
  status: string;
  totalCents: number;
  lines: InvoiceLine[];
  lastError: string | null;
  dashboardUrl: string | null;
  createdAt: string;
}

export interface AdminUsagePreview {
  billingMode: 'card' | 'invoiced';
  period: { start: string; end: string };
  closed: boolean;
  lines: InvoiceLine[];
  totalCents: number;
  isfCount: number;
  accruedShipments: number;
}

export interface AdminPlan {
  id: string;
  name: string;
  description: string | null;
  perFilingCents: number;
  capabilities: string[];
  isPublic: boolean;
  sellsEntries: boolean;
}

export const adminApi = {
  plans() {
    return apiFetch<{ plans: AdminPlan[] }>('/api/v1/admin/plans');
  },

  organizations() {
    return apiFetch<{ organizations: AdminOrganization[] }>('/api/v1/admin/organizations');
  },

  provisionOrganization(body: {
    companyName: string;
    iorNumber?: string;
    ownerEmail: string;
    ownerFirstName: string;
    ownerLastName: string;
    planId: string;
    maxUsers?: number;
  }) {
    return apiFetch<{
      organization: { id: string; name: string; iorNumber: string | null };
      owner: { id: string; email: string };
      plan: { id: string; name: string };
      setupEmailSent?: boolean;
    }>('/api/v1/admin/organizations', { method: 'POST', body: JSON.stringify(body) });
  },

  setCbpSetup(orgId: string, body: Partial<OrgCbpSetup>) {
    return apiFetch<{ cbp: OrgCbpSetup }>(`/api/v1/admin/organizations/${orgId}/cbp`, {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  },

  listEntryBlocks(orgId: string) {
    return apiFetch<{ data: EntryNumberBlock[] }>(`/api/v1/admin/organizations/${orgId}/entry-blocks`);
  },

  createEntryBlock(orgId: string, body: { filerCode: string; rangeStart: number; rangeEnd: number; label?: string }) {
    return apiFetch<{ data: EntryNumberBlock }>(`/api/v1/admin/organizations/${orgId}/entry-blocks`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  changePlan(orgId: string, planId: string) {
    return apiFetch<{ orgId: string; plan: { id: string; name: string } }>(
      `/api/v1/admin/organizations/${orgId}/plan`,
      { method: 'PATCH', body: JSON.stringify({ planId }) },
    );
  },

  setPricing(orgId: string, body: AdminPriceOverrides & Partial<{
    billingMode: 'card' | 'invoiced';
    monthlyMinimumCents: number | null;
    includedIsfs: number | null;
    isfBands: IsfBand[] | null;
    billingStartsOn: string | null;
    billingHold: boolean;
  }>) {
    return apiFetch<{ orgId: string; pricing: AdminPriceOverrides & { effective: OrgPricing }; billing: AdminBillingTerms }>(
      `/api/v1/admin/organizations/${orgId}/pricing`,
      { method: 'PUT', body: JSON.stringify(body) },
    );
  },

  usage(orgId: string, period: string) {
    return apiFetch<AdminUsagePreview>(`/api/v1/admin/organizations/${orgId}/usage?period=${encodeURIComponent(period)}`);
  },

  usageCsv(orgId: string, period: string) {
    return apiDownload(`/api/v1/admin/organizations/${orgId}/usage?period=${encodeURIComponent(period)}&format=csv`);
  },

  invoices(orgId: string) {
    return apiFetch<{ invoices: AdminInvoice[] }>(`/api/v1/admin/organizations/${orgId}/invoices`);
  },

  createInvoice(orgId: string, body: { period: string; kind: 'usage' | 'prepay' }) {
    return apiFetch<{ invoice: { id: string; stripeInvoiceId: string; totalCents: number; dashboardUrl: string } }>(
      `/api/v1/admin/organizations/${orgId}/invoices`,
      { method: 'POST', body: JSON.stringify(body) },
    );
  },

  resendSetup(orgId: string) {
    return apiFetch<{ success: true; sentTo: string }>(
      `/api/v1/admin/organizations/${orgId}/resend-setup`,
      { method: 'POST' },
    );
  },

  lookupUser(email: string) {
    return apiFetch<{ user: AdminUserLookup | null }>(
      `/api/v1/admin/users?email=${encodeURIComponent(email)}`,
    );
  },

  setUserActive(userId: string, isActive: boolean) {
    return apiFetch<{ success: true; isActive: boolean }>(
      `/api/v1/admin/users/${userId}`,
      { method: 'PATCH', body: JSON.stringify({ isActive }) },
    );
  },

  deleteUser(userId: string) {
    return apiFetch<{ success: true; releasedEmail: string }>(
      `/api/v1/admin/users/${userId}`,
      { method: 'DELETE' },
    );
  },
};

export interface AdminUserLookup {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  role: string;
  isPlatformAdmin: boolean;
  isActive: boolean;
  emailVerified: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  organization: { id: string; name: string };
  activity: Record<string, number>;
}

// ─── ABI Certification Console API (platform admin) ───────
// Ops console for the CBP CERT test — scenario generation, transmission
// lifecycle tracking, and response parsing (server/src/routes/certConsole.ts).
export interface CertParamsRow {
  filerCode: string;
  importerOfRecordNumber: string;
  importerName: string;
  consigneeNumber: string;
  suretyCompanyCode: string;
  districtPortOfEntry: string;
  currentYear: string;
  applicabilityDate: string;
  senderSiteCode: string;
  senderIdCode: string;
  senderPassword: string;
  updatedAt: string;
}

export type CertParamsInput = Omit<CertParamsRow, 'updatedAt'>;

export type CertTransmissionStatus =
  | 'generated'
  | 'rejected_clientside'
  | 'transmitted'
  | 'accepted'
  | 'rejected'
  | 'conditional';

export interface CertScenario {
  id: string;
  title: string;
  application: string;
  kind: 'transmit' | 'reject';
  notes: string | null;
  encoded: boolean;
  latest: { id: string; status: CertTransmissionStatus; updatedAt: string } | null;
}

export interface CertTransmission {
  id: string;
  scenarioId: string;
  status: CertTransmissionStatus;
  wireText: string;
  evidenceText: string | null;
  responseText: string | null;
  responseParsed: unknown;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

// ─── CBP traffic console (platform admins) ──────────────────
export interface CbpConnectionInfo {
  environment: 'CERT' | 'PROD' | 'MOCK';
  transport: 'mock' | 'mqipt';
  health: { ok: boolean; detail?: string; qmgr?: string; expectedQmgr?: string | null };
  lastInboundAt: string | null;
  counts: { pendingDispatch: number; unmatched: number; unknownOutcome: number };
}
export interface CbpInboundRow {
  id: string;
  application: string | null;
  userDataTag: string | null;
  receivedAt: string;
  dispatchedAt: string | null;
  matchedEntityType: string | null;
  matchedEntityId: string | null;
  transmissionId: string | null;
  parseError: string | null;
  reviewedAt: string | null;
}
export interface CbpTransmissionRow {
  id: string;
  orgId: string | null;
  application: string;
  action: string | null;
  entityType: string | null;
  entityId: string | null;
  filerCode: string;
  userDataTag: string;
  entryNumber: string | null;
  isfTransactionNumber: string | null;
  status: string;
  sentAt: string | null;
  respondedAt: string | null;
  lastError: string | null;
  createdAt: string;
  _count: { inbound: number };
}

export type ResolveOutcome = 'RECEIVED' | 'NOT_RECEIVED';
export interface CbpResolution { status: string; reason: string; checkedWhere: string; at: string; by: string | null }
/** The body of a refused resolve: REVIEW_MESSAGES and CBP_ANSWERED name the messages. */
export interface ResolveRefusal { code?: string; error?: string; messages?: { id: string; application: string | null; receivedAt: string; text?: string }[] }

export interface CbpUnreadableRow { id: string; mqMessageId: string; reasonCode: number | null; ccsid: number | null; firstSeenAt: string; size: number | null; text: string | null }

export const cbpTrafficApi = {
  /** Every CBP statement here, held ones first. */
  statements() {
    return apiFetch<{ statements: StaffStatementRow[] }>('/api/v1/admin/cbp/statements');
  },
  statement(id: string) {
    return apiFetch<{ statement: StatementRead }>(`/api/v1/admin/cbp/statements/${id}`);
  },
  connection() {
    return apiFetch<CbpConnectionInfo>('/api/v1/admin/cbp/connection');
  },
  inbound(filter: 'all' | 'unmatched' | 'pending' = 'all') {
    return apiFetch<{ messages: CbpInboundRow[] }>(`/api/v1/admin/cbp/inbound?filter=${filter}`);
  },
  inboundMessage(id: string) {
    return apiFetch<{ message: CbpInboundRow & { rawText: string; parsed: unknown; review: { reason: string; at: string; by: string | null } | null } }>(`/api/v1/admin/cbp/inbound/${encodeURIComponent(id)}`);
  },
  /** Messages MQ could not read, or that we could only store with a character replaced. */
  unreadable() {
    return apiFetch<{ messages: CbpUnreadableRow[] }>('/api/v1/admin/cbp/unreadable');
  },
  reviewUnreadable(id: string, reason: string) {
    return apiFetch<{ ok: true }>(`/api/v1/admin/cbp/unreadable/${encodeURIComponent(id)}/review`, { method: 'POST', body: JSON.stringify({ reason }) });
  },
  review(id: string, reason: string) {
    return apiFetch<{ ok: true }>(`/api/v1/admin/cbp/inbound/${encodeURIComponent(id)}/review`, { method: 'POST', body: JSON.stringify({ reason }) });
  },
  transmissions(status?: string) {
    return apiFetch<{ transmissions: CbpTransmissionRow[] }>(`/api/v1/admin/cbp/transmissions${status ? `?status=${encodeURIComponent(status)}` : ''}`);
  },
  transmission(id: string) {
    return apiFetch<{ transmission: CbpTransmissionRow & { wireText: string; mqMessageId: string | null; /** A waiting release that CBP may have rejected (resolveSend.ts). */ mayBeRejected?: boolean; resolution: CbpResolution | null; inbound: (CbpInboundRow & { rawText: string; parsed: unknown })[] } }>(
      `/api/v1/admin/cbp/transmissions/${encodeURIComponent(id)}`,
    );
  },
  resolve(id: string, body: { outcome: ResolveOutcome; reason: string; checkedWhere: string; reviewed: string[] }) {
    return apiFetch<{ status: string }>(`/api/v1/admin/cbp/transmissions/${encodeURIComponent(id)}/resolve`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
};

export const certApi = {
  params() {
    return apiFetch<{ params: CertParamsRow }>('/api/v1/admin/cert/params');
  },

  updateParams(body: CertParamsInput) {
    return apiFetch<{ params: CertParamsRow }>('/api/v1/admin/cert/params', {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  },

  scenarios() {
    return apiFetch<{ scenarios: CertScenario[] }>('/api/v1/admin/cert/scenarios');
  },

  generate(scenarioId: string) {
    return apiFetch<{ transmission: CertTransmission }>(
      `/api/v1/admin/cert/scenarios/${scenarioId}/generate`,
      { method: 'POST' },
    );
  },

  transmissions(scenarioId: string) {
    return apiFetch<{ transmissions: CertTransmission[] }>(
      `/api/v1/admin/cert/scenarios/${scenarioId}/transmissions`,
    );
  },

  updateTransmission(
    id: string,
    body: { status?: CertTransmissionStatus; responseText?: string; notes?: string },
  ) {
    return apiFetch<{ transmission: CertTransmission; parseError?: string }>(
      `/api/v1/admin/cert/transmissions/${id}`,
      { method: 'PATCH', body: JSON.stringify(body) },
    );
  },

  /** Send a generated transmission to CBP over the configured transport. */
  transmit(id: string) {
    return apiFetch<{ transmission: CertTransmission; transport: string; messageId: string }>(
      `/api/v1/admin/cert/transmissions/${id}/transmit`,
      { method: 'POST' },
    );
  },

  /**
   * Transport kind + health (mock, or mqipt → live CBP connection), the CBP
   * environment this server is declared for, the bridge's queue manager, and
   * whether certification traffic is allowed here (CERT only).
   */
  transport() {
    return apiFetch<{
      transport: 'mock' | 'mqipt';
      ok: boolean;
      detail?: string;
      environment?: 'NONE' | 'CERT' | 'PROD';
      qmgr?: string;
      expectedQmgr?: string | null;
      certTrafficAllowed?: boolean;
    }>('/api/v1/admin/cert/transport');
  },

  /** Drain waiting CBP response batches off the live queue (audit-logged server-side). */
  receiveResponses(timeoutMs = 5000) {
    return apiFetch<{ transport: string; batches: string[][] }>(
      '/api/v1/admin/cert/transport/receive',
      { method: 'POST', body: JSON.stringify({ timeoutMs }) },
    );
  },

  /** Background data: query ACE's own HTS table (HA/HY) — send + parse in one round-trip. */
  htsQuery(htsNumbers: string[], asOfDate?: string) {
    return apiFetch<{
      transport: string;
      messageId: string;
      raw: string[][];
      parsed: {
        batchRejected: boolean;
        envelopeConditions: Array<{ conditionCode: string; narrative: string }>;
        response: {
          queries: Array<{
            fromTariffNumber: string;
            narrativeMessage: string;
            tariffs: Array<{
              tariffNumber: string;
              beginEffectiveDate?: string;
              endEffectiveDate?: string;
              unitsOfMeasure: string[];
              commodityDescription?: string;
            }>;
          }>;
        };
      } | null;
      note?: string;
    }>('/api/v1/admin/cert/transport/hts-query', {
      method: 'POST',
      body: JSON.stringify({ htsNumbers, asOfDate }),
    });
  },
  adcvdQuery(caseNumbers: string[]) {
    return apiFetch<{ transport: string; messageId: string; raw: string[][]; note?: string }>(
      '/api/v1/admin/cert/transport/adcvd-query',
      { method: 'POST', body: JSON.stringify({ caseNumbers }) }
    );
  },

  /** Backfill: replay every audit-logged received batch through the response auto-attach. */
  attachLoggedResponses() {
    return apiFetch<{ replayed: number; attached: Array<{ scenarioId: string; transmissionId: string; status: string }> }>(
      '/api/v1/admin/cert/transport/attach-logged',
      { method: 'POST' },
    );
  },

  /** Background data: add ALL pending scenario manufacturers to CERT in chunked $I batches. */
  addAllManufacturers() {
    return apiFetch<{ transport: string; sent: number; batches?: number; messageIds?: string[]; note?: string }>(
      '/api/v1/admin/cert/transport/amf-bulk',
      { method: 'POST' },
    );
  },

  /** Background data: add a manufacturer (MID) to CERT via the $I application. */
  addManufacturer(body: {
    name: string;
    street?: string;
    city: string;
    countryCode: string;
    stateOrProvince?: string;
    zipOrPostalCode?: string;
    expectedMid?: string;
  }) {
    return apiFetch<{ mid: string; transport: string; messageId: string; lines: string[] }>(
      '/api/v1/admin/cert/transport/amf',
      { method: 'POST', body: JSON.stringify(body) },
    );
  },
};

// ─── Manifest Query API ───────────────────────────────────
// ─── Container Tracking (Terminal 49) ─────────────────────

export interface TrackedContainerSnapshot {
  id: string;
  number: string;
  equipmentType: string | null;
  equipmentLength: number | null;
  equipmentHeight: string | null;
  sealNumber: string | null;
  currentStatus: string | null;
  availableForPickup: boolean | null;
  pickupLfd: string | null;
  holdsAtPodTerminal: Array<{ name: string; status: string; description?: string }>;
  feesAtPodTerminal: Array<{ type: string; amount: number; currency_code?: string }>;
  locationAtPodTerminal: string | null;
}

export interface TrackedShipmentSnapshot {
  id: string;
  billOfLadingNumber: string | null;
  normalizedNumber: string | null;
  shippingLineScac: string | null;
  shippingLineName: string | null;
  shippingLineShortName: string | null;
  customerName: string | null;
  portOfLadingLocode: string | null;
  portOfLadingName: string | null;
  portOfDischargeLocode: string | null;
  portOfDischargeName: string | null;
  destinationLocode: string | null;
  destinationName: string | null;
  podVesselName: string | null;
  podVesselImo: string | null;
  podVoyageNumber: string | null;
  polEtdAt: string | null;
  polAtdAt: string | null;
  podEtaAt: string | null;
  podOriginalEtaAt: string | null;
  podAtaAt: string | null;
  destinationEtaAt: string | null;
  destinationAtaAt: string | null;
  polTimezone: string | null;
  podTimezone: string | null;
  destinationTimezone: string | null;
  lineTrackingLastSucceededAt: string | null;
  lineTrackingStoppedAt: string | null;
  lineTrackingStoppedReason: string | null;
  refNumbers: string[];
  tags: string[];
  containers: TrackedContainerSnapshot[];
}

export interface TrackedShipment {
  id: string;
  orgId: string;
  createdById: string;
  filingId: string | null;
  t49TrackingRequestId: string | null;
  t49ShipmentId: string | null;
  requestType: 'bill_of_lading' | 'booking_number' | 'container';
  requestNumber: string;
  scac: string;
  status: 'pending' | 'tracking' | 'failed' | 'stopped';
  failedReason: string | null;
  shippingLineName: string | null;
  portOfLadingName: string | null;
  portOfDischargeName: string | null;
  destinationName: string | null;
  podVesselName: string | null;
  polEtdAt: string | null;
  polAtdAt: string | null;
  podEtaAt: string | null;
  podAtaAt: string | null;
  destinationEtaAt: string | null;
  destinationAtaAt: string | null;
  hasHolds: boolean;
  earliestPickupLfd: string | null;
  shipmentSnapshot: TrackedShipmentSnapshot | null;
  lastSyncedAt: string | null;
  syncError: string | null;
  createdAt: string;
  updatedAt: string;
}

export const trackingApi = {
  status() {
    return apiFetch<{ enabled: boolean; baseUrl: string }>('/api/v1/tracking/status');
  },

  list(params?: { status?: TrackedShipment['status']; filingId?: string; q?: string; limit?: number }) {
    const qs = new URLSearchParams();
    if (params) {
      Object.entries(params).forEach(([k, v]) => {
        if (v !== undefined && v !== '') qs.set(k, String(v));
      });
    }
    const s = qs.toString();
    return apiFetch<{ trackedShipments: TrackedShipment[] }>(`/api/v1/tracking${s ? `?${s}` : ''}`);
  },

  create(data: {
    requestType: TrackedShipment['requestType'];
    requestNumber: string;
    scac: string;
    filingId?: string;
    refNumbers?: string[];
  }) {
    return apiFetch<{ trackedShipment: TrackedShipment }>('/api/v1/tracking', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  get(id: string) {
    return apiFetch<{ trackedShipment: TrackedShipment }>(`/api/v1/tracking/${id}`);
  },

  refresh(id: string) {
    return apiFetch<{ trackedShipment: TrackedShipment }>(`/api/v1/tracking/${id}/refresh`, {
      method: 'POST',
    });
  },

  remove(id: string) {
    return apiFetch<{ success: true }>(`/api/v1/tracking/${id}`, { method: 'DELETE' });
  },
};

export interface ManifestQueryRecord {
  id: string;
  orgId: string;
  filingId: string | null;
  ccRequestId: string;
  bolNumber: string;
  bolType: string;
  houseBOLNumber: string | null;
  status: 'pending' | 'polling' | 'completed' | 'failed' | 'timeout';
  /** The answer as it arrived; the manifest query page reads it. */
  response: unknown;
  errorMessage: string | null;
  createdAt: string;
  completedAt: string | null;
  updatedAt: string;
}

export const manifestQueryApi = {
  create(data: {
    bolNumber: string;
    bolType?: 'BOLNUMBER' | 'AWBNUMBER' | 'INBONDNUMBER';
    houseBOLNumber?: string | null;
    limitOutputOption?: '1' | '2' | '3';
    requestRelatedBOL?: boolean;
    requestBOLAndEntryInformation?: boolean;
    filingId?: string;
  }) {
    return apiFetch<{ data: { id: string; ccRequestId: string; status: string; bolNumber: string } }>('/api/v1/manifest-queries', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  get(id: string) {
    return apiFetch<{ data: ManifestQueryRecord }>(`/api/v1/manifest-queries/${id}`);
  },

  list(params?: { page?: number; limit?: number; bolNumber?: string; status?: string }) {
    const query = new URLSearchParams();
    if (params) {
      Object.entries(params).forEach(([k, v]) => {
        if (v !== undefined && v !== '') query.set(k, String(v));
      });
    }
    const qs = query.toString();
    return apiFetch<{ data: ManifestQueryRecord[]; pagination: { total: number; page: number; limit: number; totalPages: number } }>(`/api/v1/manifest-queries${qs ? `?${qs}` : ''}`);
  },

  poll(id: string) {
    return apiFetch<{ data: any }>(`/api/v1/manifest-queries/${id}/poll`, { method: 'POST' });
  },
};

// ─── Duty Calculation API ─────────────────────────────────
// Mirrors the SOURCE-OF-TRUTH types in
// server/src/services/customscity.ts (CCDutyCalc*). Two endpoints:
//   POST /api/v1/duty-calculation       — HTS deterministic
//   POST /api/v1/duty-calculation/ai    — description, AI classifies
// Both take the same request body; AI response adds `aiRecommendations`
// and may return `dutiesBreakdown: null`.

export interface DutyCalcItem {
  hts?: string;                          // required for /, optional for /ai
  description: string;
  totalValue: number;
  quantity1?: number | null;
  quantity2?: number | null;
  spi?: string;                          // e.g. "MX" for USMCA
  aluminumPercentage?: number;
  steelPercentage?: number;
  copperPercentage?: number;
  isCottonExempt?: boolean;
  isAutoPartExempt?: boolean;
  kitchenPartNotComplete?: boolean;
  isInformationalMaterialExempt?: boolean;
}

export interface DutyCalcRequest {
  items: DutyCalcItem[];
  entryType: 'formal' | 'informal';
  modeOfTransportation: 'air' | 'ocean' | 'truck' | 'rail';
  estimatedEntryDate: string;            // MM/DD/YYYY
  countryOfOrigin: string;               // ISO-3166 alpha-2
  currency: string;                      // ISO-4217
}

export interface DutyCalcSubheading {
  hts: string;
  name: string;
  duty: number;
  /** 'section301', 'section301ForcedLabor', 'auto-parts', 'steel', etc. */
  section?: string;
  /** The program in words, e.g. "Section 232 - Automobiles and Auto Parts". */
  program?: string;
  dutyPercentage?: number;
  /** 'DUTY', or 'EXCEPTION' for a tariff that was considered and does not apply. */
  kind?: string;
}

/** A note on how a line was priced. CLAIMABLE: setting `flag` on the line would lower the duty, if it is true of the goods. */
export interface DutyCalcAdjustment {
  type: string;
  flag?: string;
  saving?: number;
}

export interface DutyCalcItemResult {
  tariffAdjustments?: DutyCalcAdjustment[];
  classification: { name: string; hts: string };
  description: string;
  quantity1: number | null;
  quantity1UOM: string | null;
  quantity2: number | null;
  quantity2UOM: string | null;
  quantity3?: number | null;
  quantity3UOM?: string | null;
  specificDutyRate?: number;             // AI mode only
  adValoremDutyRate?: number;            // AI mode only
  otherDutyRate?: number;                // AI mode only
  totalDutiable: number;
  charges: number;
  duty: number;
  /** A plain amount, or the fees by class code with their total. */
  userFee: number | { total: number; [feeClass: string]: number };
  irTax: number;
  adcvdAmount: number;
  subheadingDuties: number;
  subheadings: DutyCalcSubheading[];
  pgaFlags?: unknown[];
  aluminumPercentage?: number;
  steelPercentage?: number;
  copperPercentage?: number;
  isCottonExempt?: boolean;
  isAutoPartExempt?: boolean;
  kitchenPartNotComplete?: boolean;
  isInformationalMaterialExempt?: boolean;
}

/** Both endpoint variants observed in the wild use overlapping but
 *  not-identical summary fields. All optional, calling code must
 *  fall back gracefully. */
export interface DutyCalcSummary {
  totalValue?: number;
  totalDutiableValue: number;
  ddp: number;
  totalDutiesTaxes?: number;          // standard endpoint
  totalDuties?: number;               // AI endpoint
  totalDutiesFees?: number;           // AI endpoint
  totalDutyPercentage?: number;       // AI endpoint (e.g. 77.8 = 77.8%)
  totalUserFee?: number;              // AI endpoint
}

export interface DutyCalcDutiesBreakdown {
  totalChargesAmount: number;
  totalDuties: number;
  processingFee: number;
  totalUserFee: number;
  totalIrTax: number;
  totaladcvdAmount: number;
}

export interface DutyCalcResponse {
  items: DutyCalcItemResult[];
  entryType: string;
  countryOfOrigin: string;
  countryOfOriginName: string;
  modeOfTransportation: string;
  estimatedEntryDate: string;
  currency: string;
  entryFee?: { entryProcessingFee: number; portProcessingFee: number };
  summary: DutyCalcSummary;
  /** AI endpoint sometimes returns null — UI must guard. */
  dutiesBreakdown?: DutyCalcDutiesBreakdown | null;
  ddpBreakdown: {
    ddpIncluded: boolean;
    ddp: number;
    shipping: number;
    insurance: number;
  };
}

export interface DutyCalcAIRecommendationOption {
  hts: string;
  description: string;
  type: number;
  score: number;
  naturalized_description: string;
  participating_agencies: unknown[];
  construction: {
    components: Array<{ type: string; number: string; description: string }>;
    indent_hierarchy: Array<{ level: number; htsno: string; description: string }>;
  };
}

export interface DutyCalcAIRecommendation {
  itemIndex: number;
  originalDescription: string;
  selectedHts: string;
  explanation: string;
  /** GRI reasoning */
  specializedExplanation: string;
  recommendations: DutyCalcAIRecommendationOption[];
}

export interface DutyCalcAIResponse extends DutyCalcResponse {
  aiRecommendations: DutyCalcAIRecommendation[];
}

export const dutyCalculationApi = {
  calculate(body: DutyCalcRequest) {
    return apiFetch<{ data: DutyCalcResponse }>('/api/v1/duty-calculation', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  calculateAI(body: DutyCalcRequest) {
    return apiFetch<{ data: DutyCalcAIResponse }>('/api/v1/duty-calculation/ai', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
};

function buildQuery(params?: Record<string, string | undefined>): string {
  if (!params) return '';
  const query = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => { if (v) query.set(k, v); });
  const qs = query.toString();
  return qs ? `?${qs}` : '';
}

// ─── Organization API ─────────────────────────────────────
export interface OrgMember {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  role: string;
  isActive: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  _count: { filings: number };
}

export interface OrgInvitation {
  id: string;
  email: string;
  role: string;
  status: string;
  expiresAt: string;
  createdAt: string;
  inviteLink?: string;
  invitedBy: { firstName: string | null; lastName: string | null; email: string };
}

export const organizationApi = {
  cbpIdentity() {
    return apiFetch<{ cbp: OrgCbpIdentity }>('/api/v1/organization/cbp');
  },

  setCtpatStatus(ctpatStatus: CtpatStatus) {
    return apiFetch<{ cbp: { ctpatStatus: CtpatStatus } }>('/api/v1/organization/cbp/ctpat', {
      method: 'PATCH',
      body: JSON.stringify({ ctpatStatus }),
    });
  },

  setStatementPayer(change: Partial<OrgStatementPayer>) {
    return apiFetch<{ statements: OrgStatementPayer }>('/api/v1/organization/cbp/statements', { method: 'PATCH', body: JSON.stringify(change) });
  },

  setIsfFilerDefault(isfFilerModeDefault: 'SIGMA' | 'CLIENT') {
    return apiFetch<{ cbp: { isfFilerModeDefault: 'SIGMA' | 'CLIENT' } }>('/api/v1/organization/cbp', {
      method: 'PATCH',
      body: JSON.stringify({ isfFilerModeDefault }),
    });
  },

  getOverview() {
    return apiFetch<{
      id: string; name: string; slug: string | null; iorNumber: string | null;
      ccEnvironment: string; maxUsers: number; onboardingCompleted: boolean;
      createdAt: string;
      _count: { users: number; filings: number; filingTemplates: number };
    }>('/api/v1/organization/overview');
  },

  getMembers() {
    return apiFetch<{ data: OrgMember[] }>('/api/v1/organization/members');
  },

  changeRole(memberId: string, role: string) {
    return apiFetch<OrgMember>(`/api/v1/organization/members/${memberId}/role`, {
      method: 'PATCH',
      body: JSON.stringify({ role }),
    });
  },

  removeMember(memberId: string) {
    return apiFetch<SuccessResponse>(`/api/v1/organization/members/${memberId}`, { method: 'DELETE' });
  },

  getInvitations() {
    return apiFetch<{ data: OrgInvitation[] }>('/api/v1/organization/invitations');
  },

  sendInvitation(email: string, role: string) {
    return apiFetch<OrgInvitation>('/api/v1/organization/invitations', {
      method: 'POST',
      body: JSON.stringify({ email, role }),
    });
  },

  /** Owner/admin: the link of an open invitation, to share by hand. */
  invitationLink(invitationId: string) {
    return apiFetch<{ inviteLink: string }>(`/api/v1/organization/invitations/${invitationId}/link`, { method: 'POST' });
  },

  revokeInvitation(invitationId: string) {
    return apiFetch<SuccessResponse>(`/api/v1/organization/invitations/${invitationId}`, { method: 'DELETE' });
  },

  completeOnboarding() {
    return apiFetch<SuccessResponse>('/api/v1/organization/onboarding', { method: 'PATCH' });
  },
};

// ─── ABI Documents (Entry Summary 7501) API ───────────────
// Shape is the source-of-truth contract mirroring the server Zod schema
// at server/src/schemas/abiDocument.ts and the Prisma `AbiDocument` model.
export type AbiDocumentStatus =
  | 'DRAFT'
  | 'SENDING'
  | 'SENT'
  | 'ACCEPTED'
  | 'REJECTED'
  | 'CANCELLED';

export interface ABIDates {
  entryDate: string;   // YYYYMMDD
  importDate: string;
  arrivalDate: string;
}

export interface ABILocation {
  portOfEntry: string;
  destinationStateUS: string;
}

export type CtpatStatus = 'VALIDATED' | 'CERTIFIED' | 'NONE' | 'UNKNOWN';

/** What the org last declared for an importer of record. */
export interface ImporterProfile {
  iorNumber: string;
  name: string | null;
  usIorStatus: 'US' | 'FOREIGN';
  ctpatStatus: CtpatStatus;
  declaredByEmail: string | null;
  declaredAt: string | null;
}

export interface ABIIOR {
  number: string;
  name: string;
  /** 19 CFR 141.22 declaration (7501 15-Record). Never defaulted. */
  usImporterOfRecord?: boolean;
  /** The filing broker is the IOR, acting for a principal. */
  brokerActingAsIor?: boolean;
  /** The principal's EIN, SSN or CBP-assigned number (power of attorney). */
  principalOnPoa?: string;
  /** Attestation box next to a U.S. declaration. */
  usIorAttested?: boolean;
  /** The importer's (or principal's) CTPAT status as the user states it. Warnings only; never sent to CBP. */
  ctpatStatus?: CtpatStatus;
  /** Server-stamped when the box is ticked; read-only. */
  usIorAttestedById?: string;
  usIorAttestedByEmail?: string;
  usIorAttestedAt?: string;
}

export interface ABIBond {
  type: '8' | '9';   // "8" continuous, "9" single-transaction
  suretyCode: string; // CBP-issued surety company code (3 chars)
  taxId: string;
  /** Single transaction bond (type 9) amount, whole dollars. */
  stbAmount?: number;
}

export interface ABIPayment {
  typeCode: number;
  /** Statement payments (types 2-8) only. */
  preliminaryStatementDate?: string;
  /** MM; periodic monthly statements (types 6-8) only. */
  periodicStatementMonth?: string;
  /** The statement client branch CBP approved at the port; statement types only. */
  statementBranch?: string;
}

export interface ABIConsignee {
  name: string;
  taxId: string;
  address: string;
  city: string;
  state: string;
  postalCode: string;
  country: string;
}

export interface ABIBill {
  type: string;   // "M" | "H"
  mBOL: string;
  hBOL: string;   // required by CC; auto-set to mBOL for master-only
  groupBOL: 'Y' | 'N';
  /** SCAC of the company that issued the master bill, when it is not the carrier. */
  issuerCode?: string;
  /** SCAC of the company that issued the house bill. */
  houseIssuerCode?: string;
}

export interface ABIParty {
  type: 'manufacturer' | 'seller' | 'buyer' | 'shipTo';
  loadFrom?: string;
  taxId?: string;
  name?: string;
  address?: string;
  city?: string;
  state?: string;
  postalCode?: string;
  country?: string;
  telephone?: string;
  email?: string;
  pointOfContact?: string;
}

/** An antidumping (A-) or countervailing (C-) duty case on a line. */
export interface ABIAdCvdCase {
  caseNumber: string;
  bondOrCash: 'B' | 'C';
  /** A = ad valorem percent; S = specific dollars per unit. */
  rateType: 'A' | 'S';
  rate: number;
  /** Specific rates only. */
  quantity?: number;
}

export interface ABIItem {
  sku: string;
  htsNumber: string;
  /** Trade agreement / special program claim (AE Table 8), e.g. 'S' for USMCA. */
  spiClaimCode?: string;
  /** AD/CVD cases on this line (entry type 03), at most two. */
  adCvdCases?: ABIAdCvdCase[];
  /** Chapter 99 numbers (8 digits) claimed with the base classification. */
  additionalHtsNumbers?: string[];
  description: string;
  origin: { country: string };
  values: {
    currency: string;
    /** Unused: CBP's certified rate applies. May be on older entries. */
    exchangeRate?: number;
    totalValueOfGoods: number;
  };
  /** In the tariff's first reporting unit; a unit code may follow ("500 KG"). */
  quantity1: string;
  /** For a tariff with two reporting units. */
  quantity2?: string;
  weight: { gross: string; uom: string };
  /** Freight, insurance and other costs without duty, whole U.S. dollars. */
  chargesUsd?: number;
  aluminumPercentage?: number;
  steelPercentage?: number;
  copperPercentage?: number;
  cottonFeeExemption?: 'Y' | 'N';
  autoPartsExemption?: 'Y' | 'N';
  otherThanCompletedKitchenParts?: 'Y' | 'N';
  informationalMaterialsExemption?: 'Y' | 'N';
  religiousPurposes?: 'Y' | 'N';
  agriculturalExemption?: 'Y' | 'N';
  semiConductorExemption?: number;
  parties: ABIParty[];
  /** Agency (PGA) data or disclaimers, one per product the agency sees on the line. */
  pga?: PgaDeclaration[];
}

export interface ABIInvoice {
  purchaseOrder: string;
  invoiceNumber: string;
  exportDate: string;    // YYYYMMDD
  /** 19 CFR 152.102(g) — 'Y' when buyer and seller are related. */
  relatedParties: 'Y' | 'N';
  countryOfExport: string;
  currency: string;
  exchangeRate?: number;
  items: ABIItem[];
}

export interface ABIManifest {
  bill: ABIBill;
  carrier: { code: string; /** Vessel entries. */ vesselName?: string };
  /** Foreign port of lading: 5-digit Schedule K, required for vessel entries. */
  ports: { portOfUnlading: string; foreignPortOfLading?: string };
  quantity: string;
  quantityUOM: string;
  invoices: ABIInvoice[];
}

/**
 * Full ABI document body — the object stored as `payload` on an AbiDocument.
 * This is the "complete" shape required at transmit time; the wizard works
 * with `Partial<ABIDocumentBody>` / DeepPartial while editing drafts.
 */
export interface ABIDocumentBody {
  entryType: '01' | '03' | '11' | '86'; // 03 = with AD/CVD; 86 = de minimis, suspended by CBP
  modeOfTransport: string;   // CATAIR AE Table 3, e.g. "11" vessel containerized, "40" air
  entryNumber: string;       // filer-assigned (not CBP-assigned)
  dates: ABIDates;
  location: ABILocation;
  ior: ABIIOR;
  bond: ABIBond;
  payment: ABIPayment;
  firms: string;
  entryConsignee: ABIConsignee;
  manifest: ABIManifest[];
}

/** Recursive DeepPartial — every level becomes optional, including
 *  array element fields. Used for draft state in the wizard so any
 *  nested setter (e.g. `manifest[0].bill.type`) can land partial values. */
type _DeepPartial<T> =
  T extends (infer U)[]
    ? _DeepPartial<U>[]
    : T extends object
      ? { [K in keyof T]?: _DeepPartial<T[K]> }
      : T;

/** With the chosen client while it is being edited (src/lib/entryDraft). */
export type ABIDocumentDraft = _DeepPartial<ABIDocumentBody> & { clientId?: string | null };

/**
 * AbiDocument — the row returned by the server for an ABI filing.
 * Mirrors the Prisma `AbiDocument` model scalars; `payload` contains the
 * full (possibly partial) ABIDocumentBody the wizard is editing.
 */
/** A cargo release sent before the entry summary (server: cbp/releaseView.ts). */
export interface CargoReleaseView {
  id: string;
  /** RELEASED: CBP named a release date. ACCEPTED only says it took the message. */
  status: 'NOT_SENT' | 'SENT' | 'ACCEPTED' | 'RELEASED' | 'REJECTED' | 'CANCELLED';
  cbpState: 'NOT_ON_FILE' | 'ON_FILE' | 'CANCELLED';
  pendingAction: 'ADD' | null;
  /** The number CBP knows it by. */
  entryNumber: string;
  lastError: string | null;
  acceptedAt: string | null;
  givenUpAt: string | null;
  /** YYYYMMDD, as CBP names it. */
  releaseDate: string | null;
  summaryDue: string | null;
  /** Working days; negative once late. */
  summaryDaysLeft: number | null;
  live: boolean;
  locksEntry: boolean;
  /** Only the number cannot change: CBP may have a send under it that we count as not received. */
  numberLocked?: boolean;
  /** What CBP accepted it with; null before that. */
  entryType: string | null;
  portOfEntry: string | null;
  canGiveUp: boolean;
}

export interface AbiDocument {
  id: string;
  /** Goes up with every change of what a person entered (src/lib/openRecord). */
  version?: number;
  orgId: string;
  userId: string;

  status: AbiDocumentStatus;
  entrySummaryStatus: string | null;
  cargoReleaseStatus: string | null;
  /** Native lifecycle: what CBP holds, and what is waiting for its answer. */
  cbpState?: 'NOT_ON_FILE' | 'ON_FILE' | 'DELETED';
  /** ON_FILE, but CBP rejected a replacement since and may have deleted it. */
  onFileUncertain?: boolean;
  pendingAction?: 'ADD' | 'REPLACE' | 'DELETE' | null;
  /** Set once the entry went through the native engine. */
  lastTransmissionId?: string | null;
  releaseRequested?: boolean;
  /** Null when the entry is filed together with its release. */
  cargoRelease?: CargoReleaseView | null;
  /** The payload of the last replace CBP rejected, kept to fix and resend. */
  rejectedPayload?: Record<string, unknown> | null;
  /** FDA (or another agency) status CBP passed on, rolled up; null until one arrives. */
  pgaSummary?: PgaSummary | null;

  entryType: string;
  modeOfTransport: string;
  entryNumber: string | null;
  ccDocumentId: string | null;

  mbolNumber: string | null;
  hbolNumber: string | null;

  iorNumber: string | null;
  iorName: string | null;
  consigneeName: string | null;

  portOfEntry: string | null;
  destinationStateUS: string | null;
  entryDate: string | null;
  importDate: string | null;
  arrivalDate: string | null;

  payload: ABIDocumentDraft;

  sentAt: string | null;
  respondedAt: string | null;
  lastError: string | null;
  pollAttempts: number;

  /** The client a person chose for it. */
  clientId?: string | null;
  filingId: string | null;
  manifestQueryId: string | null;

  createdAt: string;
  updatedAt: string;
}

export interface AbiDocumentListParams {
  /** One status, or several joined with commas. */
  status?: AbiDocumentStatus | string;
  mbolNumber?: string;
  entryNumber?: string;
  /** The ISF the entry was made from. */
  filingId?: string;
  skip?: number;
  take?: number;
}

/**
 * List response shape returned by `GET /api/v1/abi-documents`.
 * Uses skip/take pagination (not page/limit) to match the server route.
 */
export interface AbiDocumentListResponse {
  data: AbiDocument[];
  pagination: {
    total: number;
    skip: number;
    take: number;
    totalPages: number;
  };
}

/** Single-doc envelope returned by create/get/update/send/poll. */
export interface AbiDocumentEnvelope {
  data: AbiDocument;
  note?: string;
}

// ─── Duty estimate (POST /:id/estimate-duty) ──────────────
// Mirrors server/src/services/dutyEstimate.ts. The server prices the
// CURRENT saved payload on the native engine; incomplete drafts come back
// as `{ estimable: false, issues }` with HTTP 200.

export interface DutyEstimateIssue {
  field: string;
  message: string;
}

export interface DutyEstimateFee {
  classCode: string;
  label: string;
  amountCents: number;
}

export interface DutyEstimateLine {
  lineNumber: number;
  htsNumbers: string[];
  /** Each tariff in wire order (ch.99 first) with its own duty. */
  tariffs: Array<{ htsNumber: string; valueDollars: number; dutyCents: number }>;
  valueDollars: number;
  dutyCents: number;
  mpfCents: number;
  hmfCents: number;
  adCvdCents: number;
}

export interface DutyEstimateTotals {
  /** Entered value in whole dollars, as CBP receives it. */
  valueDollars: number;
  dutyCents: number;
  mpfCents: number;
  hmfCents: number;
  fees: DutyEstimateFee[];
  adCvdCents: number;
  totalCents: number;
}

/** A foreign amount turned into dollars at CBP's certified rate. */
export interface CbpRateConversion { currency: string; amount: number; usd: number; rate: number; rateDate: string }

export type DutyEstimateResult =
  | {
      estimable: true;
      applicabilityDate: string;
      totals: DutyEstimateTotals;
      lines: DutyEstimateLine[];
      conversions: CbpRateConversion[];
    }
  | { estimable: false; issues: DutyEstimateIssue[] };

/** A reporting unit the tariff asks for, e.g. { code: 'KG', name: 'kilograms' }. */
export interface HtsUnit {
  code: string;
  name: string;
}
/** By 10-digit HTS number; null when the tariff's units are not known. */
export type HtsUnitsByNumber = Record<string, HtsUnit[] | null>;

/** Result of the native preflight: what CBP would make of this entry. */
export interface EntryPreflight {
  ready: boolean;
  error?: string;
  code?: string;
  issues?: Array<{ field?: string; record?: string; message: string }>;
  filerCode?: string;
  releaseRequested?: boolean;
  conversions?: CbpRateConversion[];
  /** Ready to send, but CBP will warn or reject; sending needs "send anyway". */
  warnings?: SendWarning[];
}

export const clientsApi = {
  sendRules() {
    return apiFetch<{ stops: SendStop[] }>('/api/v1/clients/send-rules');
  },
  setSendRules(stops: SendStop[]) {
    return apiFetch<{ stops: SendStop[] }>('/api/v1/clients/send-rules', { method: 'PUT', body: JSON.stringify({ stops }) });
  },
  /** A POST: the search can be an importer number, which does not belong in an address. */
  search(input: ClientSearch) {
    return apiFetch<ClientPage>('/api/v1/clients/search', { method: 'POST', body: JSON.stringify(input) });
  },
  get(id: string) {
    return apiFetch<{ client: Client }>(`/api/v1/clients/${id}`);
  },
  /** The screen names the new client: when the answer gets lost, saving again does not add a second one. */
  create(id: string, opened: Opened, client: ClientInput) {
    return apiFetch<{ client: Client }>('/api/v1/clients', { method: 'POST', body: JSON.stringify({ id, editor: opened.editor, client }) });
  },
  update(id: string, opened: Opened, client: ClientInput) {
    return apiFetch<{ client: Client }>(`/api/v1/clients/${id}`, { method: 'PUT', body: JSON.stringify({ ...opened, client }) });
  },
  pastImporters() {
    return apiFetch<PastImporters>('/api/v1/clients/from-filings');
  },
  addPastImporters(picks: PastPick[]) {
    return apiFetch<{ added: number; skipped: number }>('/api/v1/clients/from-filings', { method: 'POST', body: JSON.stringify({ picks }) });
  },
  filings(id: string, page: number, kind?: FilingKind) {
    return apiFetch<ClientFilings>(`/api/v1/clients/${id}/filings?page=${page}${kind ? `&kind=${kind}` : ''}`);
  },
  documents(id: string, page: number) {
    return apiFetch<PageOf<ClientDocument>>(`/api/v1/clients/${id}/documents?page=${page}`);
  },
  changes(id: string, page: number) {
    return apiFetch<PageOf<ClientChange>>(`/api/v1/clients/${id}/changes?page=${page}`);
  },
  archive(id: string) {
    return apiFetch<{ client: Client }>(`/api/v1/clients/${id}/archive`, { method: 'POST' });
  },
  restore(id: string) {
    return apiFetch<{ client: Client }>(`/api/v1/clients/${id}/restore`, { method: 'POST' });
  },
};

/** Records kept on a client, with their files. `name` is also where they are in the cache. */
function clientRecordsApi<R, I>(name: string, one: string) {
  const all = (clientId: string) => `/api/v1/clients/${clientId}/${name}`;
  const answer = async (request: Promise<unknown>) => ((await request) as Record<string, R>)[one];
  return {
    name,
    async list(clientId: string) {
      return ((await apiFetch<unknown>(all(clientId))) as Record<string, R[]>)[name];
    },
    /** The screen names it, as with a client: saving again after a lost answer does not add a second one. */
    add(clientId: string, id: string, opened: Opened, input: I) {
      return answer(apiFetch(all(clientId), { method: 'POST', body: JSON.stringify({ id, editor: opened.editor, [one]: input }) }));
    },
    update(clientId: string, id: string, opened: Opened, input: I) {
      return answer(apiFetch(`${all(clientId)}/${id}`, { method: 'PUT', body: JSON.stringify({ ...opened, [one]: input }) }));
    },
    remove(clientId: string, id: string) {
      return apiFetch<{ removed: true }>(`${all(clientId)}/${id}`, { method: 'DELETE' });
    },
    /** `revocation`: it is the letter that ended a power of attorney. */
    addFile(clientId: string, id: string, file: File, revocation = false) {
      const form = new FormData();
      if (revocation) form.append('revocation', 'yes');
      form.append('file', file);
      return answer(apiUpload(`${all(clientId)}/${id}/files`, form));
    },
    file(clientId: string, id: string, fileId: string) {
      return apiDownload(`${all(clientId)}/${id}/files/${fileId}`);
    },
    removeFile(clientId: string, id: string, fileId: string) {
      return answer(apiFetch(`${all(clientId)}/${id}/files/${fileId}`, { method: 'DELETE' }));
    },
  };
}
export type ClientRecordsApi<R, I> = ReturnType<typeof clientRecordsApi<R, I>>;

export const powersApi = {
  ...clientRecordsApi<PowerOfAttorney, PowerInput>('powers', 'power'),
  revoke(clientId: string, id: string, input: { version: number; revokedOn: string; note: string }) {
    return apiFetch<{ power: PowerOfAttorney }>(`/api/v1/clients/${clientId}/powers/${id}/revoke`, { method: 'POST', body: JSON.stringify(input) });
  },
};

export const bondsApi = clientRecordsApi<Bond, BondInput>('bonds', 'bond');
export const suppliersApi = {
  ...clientRecordsApi<Supplier, SupplierInput>('suppliers', 'supplier'),
  seen(clientId: string) {
    return apiFetch<SeenSuppliers>(`/api/v1/clients/${clientId}/suppliers-seen`);
  },
  async suggest(party: Omit<SupplierInput, 'mid' | 'postalCode'>) {
    return (await apiFetch<{ suggested: SuggestedMid | null }>('/api/v1/clients/suggest-mid', { method: 'POST', body: JSON.stringify(party) })).suggested;
  },
};
export const importerChecksApi = clientRecordsApi<ImporterCheck, ImporterCheckInput>('checks', 'check');

export const importerProfilesApi = {
  lookup(number: string) {
    return apiFetch<{ data: ImporterProfile | null }>(`/api/v1/importer-profiles/lookup?number=${encodeURIComponent(number)}`);
  },
};

/** One FDA product code we know (FDA's refusal and Import Alert data) or this org used. */
export interface FdaProductCodeHit {
  code: string;
  description: string | null;
  industry: string;
  /** fda-refusals, fda-import-alert, filings; empty when only this org used it. */
  sources: string[];
}

export interface FdaProductCodeSearch {
  /** Industries FDA allows for the program and processing (SG Table 4-1); null when not limited. */
  industries: string[] | null;
  usedBefore: Array<FdaProductCodeHit & { lastUsedAt: string }>;
  known: FdaProductCodeHit[];
  /** Products in FDA's own list. The code has "--" for the two middle letters still to choose, unless `complete`. */
  products: Array<{ code: string; complete: boolean; names: string[]; className: string; industryName: string }>;
  /** The query itself, when it is a whole 7-character code; `listed` when FDA's list has it. */
  typed?: { code: string; valid: boolean; industryFits: boolean; listed: boolean; description: string | null };
}

/** One product code in FDA's words, and what its two middle letters may be. */
export interface FdaProductCodeDetail {
  listed: boolean;
  names: string[];
  className: string;
  industryName: string;
  subclassName: string | null;
  processName: string | null;
  subclassLabel: string;
  processLabel: string;
  subclasses: Array<{ code: string; name: string }>;
  processes: Array<{ code: string; name: string }>;
}

/** One AI product suggestion: its code ("-" for the two middle letters unless `complete`), FDA's name, and the user's words it was read from. */
export interface FdaSuggestionChip {
  code: string;
  complete: boolean;
  description: string;
  evidence: string[];
  /** high: a blind second pass agreed on industry and class. */
  confidence: 'high' | 'check';
}

export interface FdaSuggestion {
  status: 'suggested' | 'needs_detail' | 'no_match';
  chips: FdaSuggestionChip[];
  questions: Array<{ code: string; text: string }>;
  intendedUse: { code: string; description: string; evidence: string[] } | null;
  model: string;
  verifyModel: string;
  version: string;
}

export const fdaApi = {
  /** AI product code suggestions for one line (staff only until the evaluation gate passes). */
  suggestProductCode(body: { description: string; program: string; processing?: string; hts?: string }) {
    return apiFetch<FdaSuggestion>('/api/v1/fda/product-code-suggestions', { method: 'POST', body: JSON.stringify(body) });
  },
  /** Logs what the user did with the chips: the code picked (or null), the codes shown, and which model made them. */
  recordSuggestionChoice(body: { chosen: string | null; shown: string[]; model: string; version: string }) {
    return apiFetch<{ ok: true }>('/api/v1/fda/product-code-suggestions/choice', { method: 'POST', body: JSON.stringify(body) });
  },
  /** One code in FDA's words; `detail` is null when FDA's list has no such product. */
  productCode(code: string) {
    return apiFetch<{ code: string; readAt: string; detail: FdaProductCodeDetail | null }>(`/api/v1/fda/product-codes/${encodeURIComponent(code)}`);
  },
  /** FDA product codes for the picker: this org's own past codes, then FDA's product list. */
  productCodes(params: { q?: string; program?: string; processing?: string }) {
    const qs = new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => !!e[1]));
    return apiFetch<FdaProductCodeSearch>(`/api/v1/fda/product-codes?${qs}`);
  },
};

interface PgaSearch { search?: string; htsNumber?: string }
/** What an organization reuses on agency data: the firms it names and the products it described before. */
function pgaBookApi<R, I>(path: string, one: string) {
  const all = `/api/v1/pga/${path}`;
  return {
    async search(input: PgaSearch) {
      return ((await apiFetch<unknown>(`${all}/search`, { method: 'POST', body: JSON.stringify(input) })) as Record<string, R[]>)[path];
    },
    async get(id: string) {
      return ((await apiFetch<unknown>(`${all}/${id}`)) as Record<string, R>)[one];
    },
    /** The screen names it: saving again after a lost answer does not add a second one. */
    add(id: string, opened: Opened, input: I) {
      return apiFetch<Record<string, R> & { sameNumber?: { id: string; name: string }[] }>(all, { method: 'POST', body: JSON.stringify({ id, editor: opened.editor, [one]: input }) });
    },
    update(id: string, opened: Opened, input: I) {
      return apiFetch<Record<string, R> & { sameNumber?: { id: string; name: string }[] }>(`${all}/${id}`, { method: 'PUT', body: JSON.stringify({ ...opened, [one]: input }) });
    },
  };
}
export const pgaApi = {
  firms: pgaBookApi<Firm, FirmInput>('parties', 'party'),
  products: pgaBookApi<FdaProduct, FdaProductInput>('products', 'product'),
  fdaChoices() {
    return apiFetch<{ choices: FdaChoice[] }>('/api/v1/pga/fda/choices');
  },
  /** Of these tariff numbers, the ones our table connects with FDA. A hint, not CBP's flag. */
  fdaHints(hts: string[]) {
    return apiFetch<{ hinted: string[] }>('/api/v1/pga/fda/hints', { method: 'POST', body: JSON.stringify({ hts }) });
  },
  /** What FDA refused of these firms before, in the order asked. */
  pastRefusals(firms: FirmToCheck[]) {
    return apiFetch<PastRefusalsAnswer>('/api/v1/pga/fda/refusals', { method: 'POST', body: JSON.stringify({ firms }) });
  },
  /** A saved firm is not the one FDA knows by these numbers. */
  notSameFirm(partyId: string, feis: string[]) {
    return apiFetch<{ ok: true }>(`/api/v1/pga/parties/${partyId}/not-same`, { method: 'POST', body: JSON.stringify({ feis }) });
  },
  undoNotSameFirm(partyId: string) {
    return apiFetch<{ ok: true }>(`/api/v1/pga/parties/${partyId}/not-same`, { method: 'DELETE' });
  },
  /** What the agency data on a draft still needs. Nothing is saved. */
  check(entry: object) {
    return apiFetch<{ issues: PgaDraftIssue[] }>('/api/v1/pga/check', { method: 'POST', body: JSON.stringify({ entry }) });
  },
};

/** Agency (PGA) status roll-up: any line needing the filer, else any in review, else all may proceed. */
export interface PgaSummary {
  state: 'ACTION' | 'REVIEW' | 'PROCEED';
  agencies: string[];
}

/** One status an agency set on an entry line, labelled from CBP's code table. */
export interface PgaEventView {
  id: string;
  source: string;
  actionAt: string;
  receivedAt: string;
  label: string;
  category: 'action' | 'review' | 'proceed';
  note?: string;
  /** False for a code outside CBP's table: the label is CBP's code and words, verbatim. */
  known: boolean;
  lineStatusCode: string | null;
  reasonCode: string | null;
  entryStatusCode: string | null;
  entryStatusText: string | null;
  comments: string[];
  answerAt?: { label: string; url: string };
}

export interface PgaLineTimeline {
  key: string;
  agencyCode: string;
  agencyName: string;
  programCode: string | null;
  cbpLineStart: number | null;
  cbpLineEnd: number | null;
  pgaLineStart: number | null;
  pgaLineEnd: number | null;
  pnConfirmation: string | null;
  current: PgaEventView;
  history: PgaEventView[];
}

export interface EntryPgaStatus {
  summary: PgaSummary | null;
  lines: PgaLineTimeline[];
}

export const historyApi = {
  company(filter: HistoryFilter & { size?: number; before?: number }) {
    const query = new URLSearchParams(Object.entries(filter).flatMap(([k, v]) => (v === undefined || v === '' ? [] : [[k, String(v)]])));
    return apiFetch<CompanyHistory>(`/api/v1/history?${query}`);
  },
  people() {
    return apiFetch<{ data: Array<{ id: string; name: string }> }>('/api/v1/history/people');
  },
  filing(kind: HistoryKind, id: string, page: number) {
    return apiFetch<FilingHistory>(`/api/v1/history/${kind}/${id}?page=${page}`);
  },
};

export const approvalsApi = {
  team() {
    return apiFetch<ApprovalTeam>('/api/v1/approvals/team');
  },
  change(c: ApproversChange) {
    if (c.what === 'remove') return apiFetch<ApprovalTeam>(`/api/v1/approvals/approvers/${c.id}`, { method: 'DELETE' });
    return apiFetch<ApprovalTeam>(`/api/v1/approvals/${c.what === 'settings' ? 'settings' : 'approvers'}`, { method: c.what === 'settings' ? 'PATCH' : 'POST', ...bodyOf(c.body) });
  },
  queue() {
    return apiFetch<{ data: QueuedApproval[]; more: boolean }>('/api/v1/approvals/queue');
  },
  /** By the id of the filing. */
  history(recordId: string) {
    return apiFetch<{ data: ApprovalPast[] }>(`/api/v1/approvals/history/${recordId}`);
  },
  /** `opened`: what the page shows, so that nobody approves what they have not seen. */
  decide(id: string, what: 'approve' | 'send-back' | 'withdraw' | 'review', note?: string, opened: Opened = {}) {
    return apiFetch<unknown>(`/api/v1/approvals/requests/${id}/${what}`, { method: 'POST', ...bodyOf({ ...(what === 'approve' && opened), ...(note && { note }) }) });
  },
};

export const abiDocumentsApi = {
  /** FDA (and other agency) statuses CBP passed on for this entry, per line. */
  pgaStatus(id: string) {
    return apiFetch<EntryPgaStatus>(`/api/v1/abi-documents/${id}/pga-status`);
  },

  /** Full native build + CBP-rule validation, without sending anything. */
  /** CBP's reporting units for 10-digit HTS numbers. */
  htsUnits(htsNumbers: string[]) {
    return apiFetch<{ data: HtsUnitsByNumber }>(`/api/v1/abi-documents/hts-units?hts=${htsNumbers.join(',')}`);
  },

  preflight(id: string) {
    return apiFetch<EntryPreflight>(`/api/v1/abi-documents/${id}/preflight`, { method: 'POST' });
  },

  /** The same for a cargo release that goes before the summary. */
  releasePreflight(id: string) {
    return apiFetch<EntryPreflight>(`/api/v1/abi-documents/${id}/release/preflight`, { method: 'POST' });
  },

  /** The cargo release alone; the summary stays with us. UNKNOWN: we could not confirm that CBP got it. */
  sendRelease(id: string, acknowledgeWarnings?: string[], opened: Opened = {}, sendAs: SendAs = {}) {
    return withSameBillReason('entry', (duplicateReason) => apiFetch<{ transmissionId: string; outcome: string }>(`/api/v1/abi-documents/${id}/release`, {
      method: 'POST',
      ...bodyOf({ ...opened, ...sendAs, ...(acknowledgeWarnings && { acknowledgeWarnings }), ...(duplicateReason && { duplicateReason }) }),
    }), !!sendAs.askApproval);
  },

  /** File the entry together with its release after all, once CBP rejected the release. */
  giveUpRelease(id: string) {
    return apiFetch<unknown>(`/api/v1/abi-documents/${id}/release/give-up`, { method: 'POST' });
  },

  /** Every transmission to CBP for this entry and CBP's answers. */
  cbpActivity(id: string) {
    return apiFetch<EntryCbpActivity>(`/api/v1/abi-documents/${id}/cbp`);
  },

  /** Put the edits from a rejected replace back on the entry, to fix and resend. */
  reopenRejected(id: string) {
    return apiFetch<{ message: string }>(`/api/v1/abi-documents/${id}/reopen-rejected`, { method: 'POST' });
  },

  /** Replace or delete the entry summary CBP holds (native entries). */
  cbpAction(id: string, action: 'REPLACE' | 'DELETE', acknowledgeWarnings?: string[], opened: Opened = {}, sendAs: SendAs = {}) {
    return withSameBillReason('entry', (duplicateReason) => apiFetch<{ transmissionId: string; outcome: string }>(`/api/v1/abi-documents/${id}/cbp-action`, {
      method: 'POST',
      body: JSON.stringify({ action, ...opened, ...sendAs, ...(acknowledgeWarnings && { acknowledgeWarnings }), ...(duplicateReason && { duplicateReason }) }),
    }), !!sendAs.askApproval);
  },

  list(params?: AbiDocumentListParams) {
    const query = new URLSearchParams();
    if (params) {
      Object.entries(params).forEach(([k, v]) => {
        if (v !== undefined && v !== '') query.set(k, String(v));
      });
    }
    const qs = query.toString();
    return apiFetch<AbiDocumentListResponse>(
      `/api/v1/abi-documents${qs ? `?${qs}` : ''}`,
    );
  },

  /** Status counts for the list's tabs, under the same search. */
  facets(params?: Pick<AbiDocumentListParams, 'mbolNumber' | 'entryNumber'>) {
    const query = new URLSearchParams();
    Object.entries(params ?? {}).forEach(([k, v]) => {
      if (v !== undefined && v !== '') query.set(k, String(v));
    });
    const qs = query.toString();
    return apiFetch<{ status: Record<string, number> }>(`/api/v1/abi-documents/facets${qs ? `?${qs}` : ''}`);
  },

  get(id: string) {
    return apiFetch<AbiDocumentEnvelope>(`/api/v1/abi-documents/${id}`);
  },

  create(body: {
    payload: ABIDocumentDraft;
    manifestQueryId?: string;
    filingId?: string;
  }) {
    return apiFetch<AbiDocumentEnvelope>('/api/v1/abi-documents', {
      method: 'POST',
      body: JSON.stringify(besideThePayload(body)),
    });
  },

  update(id: string, body: { payload: ABIDocumentDraft; version?: number; editor?: string }) {
    return apiFetch<AbiDocumentEnvelope>(`/api/v1/abi-documents/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(besideThePayload(body)),
    });
  },

  remove(id: string) {
    return apiFetch<void>(`/api/v1/abi-documents/${id}`, { method: 'DELETE' });
  },

  send(id: string, acknowledgeWarnings?: string[], opened: Opened = {}, sendAs: SendAs = {}) {
    return withSameBillReason('entry', (duplicateReason) => apiFetch<AbiDocumentEnvelope>(`/api/v1/abi-documents/${id}/send`, {
      method: 'POST',
      ...bodyOf({ ...opened, ...sendAs, ...(acknowledgeWarnings && { acknowledgeWarnings }), ...(duplicateReason && { duplicateReason }) }),
    }), !!sendAs.askApproval);
  },

  poll(id: string) {
    return apiFetch<AbiDocumentEnvelope>(`/api/v1/abi-documents/${id}/poll`, {
      method: 'POST',
    });
  },

  estimateDuty(id: string) {
    return apiFetch<{ data: DutyEstimateResult }>(
      `/api/v1/abi-documents/${id}/estimate-duty`,
      { method: 'POST' },
    );
  },

  /** Atomically draw the next entry number from the org's active block. */
  drawEntryNumber() {
    return apiFetch<{ data: DrawnEntryNumber }>(
      '/api/v1/abi-documents/draw-entry-number',
      { method: 'POST' },
    );
  },

  /** Download the CBP Form 7501-format PDF (watermarked unless ACCEPTED). */
  downloadPdf(id: string) {
    return apiDownload(`/api/v1/abi-documents/${id}/pdf`);
  },

  /** CSV template for bulk line import. */
  downloadLineImportTemplate() {
    return apiDownload('/api/v1/abi-documents/line-import-template');
  },

  /** Search ingested chapter-99 overlay subheadings by code or description. */
  searchOverlayHts(q: string) {
    return apiFetch<{ data: OverlayHts[] }>(
      `/api/v1/abi-documents/overlay-hts?q=${encodeURIComponent(q)}`,
    );
  },

  /**
   * Validate a bulk line-import CSV (dryRun) or append server-side.
   * The wizard always uses dryRun and applies items via local state —
   * its autosave replaces arrays wholesale, which would clobber a
   * server-side append.
   */
  importLines(id: string, body: { csv: string; invoiceIndex?: number; dryRun?: boolean }) {
    return apiFetch<{ data: LineImportResponse }>(
      `/api/v1/abi-documents/${id}/import-lines`,
      { method: 'POST', body: JSON.stringify(body) },
    );
  },
};

/** A chapter-99 overlay subheading from the ingested USITC table. */
export interface OverlayHts {
  htsNumber: string;
  /** General-column rate expression, e.g. "The duty provided in the applicable subheading + 25%". */
  rate: string;
  /** How the heading relates to column 1: adds to it, replaces it, adds nothing, or cannot be priced. */
  semantics: 'additional' | 'replacement' | 'none' | 'unknown';
  description: string;
}

export interface LineImportError {
  /** Spreadsheet row (header = 1). */
  row: number;
  field: string;
  message: string;
}

export interface LineImportResponse {
  dryRun: boolean;
  validRows?: number;
  imported?: number;
  totalRows: number;
  errors: LineImportError[];
  /** Present on dryRun: the full validated items, wizard-shaped. */
  items?: ABIItem[];
}

/** Result of POST /abi-documents/draw-entry-number. */
export interface DrawnEntryNumber {
  /** Canonical hyphenated form, e.g. 'S7P-0000001-4'. */
  entryNumber: string;
  filerCode: string;
  sequence: string;
  checkDigit: number;
  blockId: string;
  /** Numbers left in the block after this draw. */
  remaining: number;
}

// ─── In-Bond (7512) API ───────────────────────────────────
//
// Server contract: server/src/routes/inbond.ts. The stored `payload` is the
// abi-engine's InbondAddInput WITHOUT `kind` (the route adds kind:'add' at
// build time) and WITH `entryType` merged in by the route on every write.
// POST /:id/build and POST /:id/events return structured 422s of shape
// { error, issues: [{ field, message }] } when the engine rejects the data.

/** 61 IT (arrive only) | 62 T&E (arrive then export) | 63 IE (export only). */
export type InbondEntryType = '61' | '62' | '63';

export type InbondStatus =
  | 'DRAFT'
  | 'READY'
  | 'TRANSMITTED'
  | 'AUTHORIZED'
  | 'ARRIVED'
  | 'EXPORTED'
  | 'REJECTED'
  | 'CANCELLED';

/** WP action: 1/2/3 arrive, 5/6/7 export, A transfer of liability, Z diversion. */
export type InbondEventAction = '1' | '2' | '3' | '5' | '6' | '7' | 'A' | 'Z';

export type InbondWeightUnit = 'LB' | 'KG' | 'LT' | 'ST' | 'ET' | 'MT';

/** Engine validation issue returned in 422 bodies. */
export interface InbondIssue {
  field: string;
  message: string;
}

export interface InbondPartyDraft {
  name?: string;
  addressLine1?: string;
  addressLine2?: string;
  addressLine3?: string;
  telephoneOrTelex?: string;
}

export interface InbondCommodityDraft {
  /** 6-10 digits. */
  htsNumber?: string;
  /** Whole USD, > 0. */
  valueDollars?: number;
  /** Net weight, whole number > 0. */
  weight?: number;
  weightUnit?: InbondWeightUnit;
}

export interface InbondCargoLineDraft {
  pieceCount?: number;
  description?: string;
  manifestUnitCode?: string;
}

export interface InbondCargoGroupDraft {
  commodities?: InbondCommodityDraft[];
  descriptions?: InbondCargoLineDraft[];
  marksAndNumbers?: string[];
}

export interface InbondContainerDraft {
  containerNumber?: string;
  sealNumber1?: string;
  sealNumber2?: string;
  cargo?: InbondCargoGroupDraft[];
}

export interface InbondBillDetailsDraft {
  /** 5-digit Schedule K ('99999' only for FTZ withdrawals). */
  foreignPortOfLading?: string;
  /** Must equal the sum of all container piece counts. */
  manifestQuantity?: number;
  manifestUnits?: string;
  weight?: number;
  weightUnit?: InbondWeightUnit;
  foreignShipper?: InbondPartyDraft;
  consignee?: InbondPartyDraft;
  containers?: InbondContainerDraft[];
}

/** One QP33 reference identifier (INB-30..31). */
export interface InbondReferenceDraft {
  /** QP33 Note 1 qualifier code, e.g. 'CR' or 'FEN'. */
  qualifier?: string;
  /** Up to 30 characters; a FEN pedimento is 15 digits, no hyphens. */
  value?: string;
}

export interface InbondBillDraft {
  /** SCAC or 3-char AWB prefix. */
  issuerCode?: string;
  billNumber?: string;
  /** Air only. */
  houseBillNumber?: string;
  /** Conventional 9-digit number or a 'V' paperless number (up to 12 chars). */
  previousInBondNumber?: string;
  /** Partial quantity — only valid against a bill already on file (short form). */
  inBondQuantity?: number;
  /** 0-999 QP33 references; allowed on both short and long form. */
  references?: InbondReferenceDraft[];
  /** Present = full bill details (QP-Long); absent = bill already on file (QP-Short). */
  details?: InbondBillDetailsDraft;
}

export interface InbondConveyanceDraft {
  /** SCAC / ICAO / IATA — or the FTZ FIRMS code for withdrawals. */
  importingCarrierCode?: string;
  /** 30 truck / 40 air / 70 pipeline. */
  importMotCode?: string;
  /** Schedule D port of unlading. */
  portOfArrival?: string;
  /** MMDDYY. */
  estimatedDateOfArrival?: string;
  /** FIRMS of the FTZ/warehouse — required when the FTZ flag is set. */
  ftzFirmsCode?: string;
}

/**
 * The filing payload — maps 1:1 onto the engine's InbondAddInput minus `kind`.
 * `inBondCarrierCode` duplicates `carrierCode`: the engine reads `carrierCode`,
 * while the server's list denormalizer reads `inBondCarrierCode`; the client
 * writes both so search/list columns populate.
 */
export interface InbondPayloadDraft {
  entryType?: InbondEntryType;
  /** Conventional 9-digit number with a MOD-7 check digit (validated at build). */
  inBondNumber?: string;
  /** QP10 in-bond carrier SCAC (or FTZ FIRMS code). */
  carrierCode?: string;
  /** Denormalization mirror of carrierCode — keep in sync. */
  inBondCarrierCode?: string;
  /** Schedule D: termination (61), export (62) or arrival (63) port. */
  usPortOfDestination?: string;
  /** Schedule K — required for 62/63, forbidden for 61. */
  portOfForeignDestination?: string;
  /** Whole USD, > 0. */
  valueDollars?: number;
  /** IRS / CBP-assigned / SSN number of the bonded carrier. */
  bondedCarrierId?: string;
  /** FTZ or bonded-warehouse withdrawal. */
  ftzWithdrawal?: boolean;
  /** 63 and FTZ moves must be 'N'. */
  btaIndicator?: 'Y' | 'N';
  conveyance?: InbondConveyanceDraft;
  bills?: InbondBillDraft[];
}

/** The next deadline (docs/specs/native-inbond.md, P2-1). `due` is the last day on time, YYYYMMDD. */
export interface InbondDeadline {
  kind: 'REPORT' | 'TRANSIT' | 'EXPORT' | 'ENTRY';
  due: string;
  /** Days left, negative once late: working days for REPORT, else calendar days. */
  left: number;
}

/** Row returned by GET /api/v1/inbond (list). */
export interface InbondListItem {
  id: string;
  status: InbondStatus;
  entryType: InbondEntryType;
  inbondNumber: string | null;
  carrierCode: string | null;
  portOfDestination: string | null;
  primaryBill: string | null;
  createdAt: string;
  updatedAt: string;
  _count: { events: number };
  deadline?: InbondDeadline | null;
}

/** RECORDED (saved only) -> SENT -> ACCEPTED | REJECTED, on CBP's verdict. */
export type InbondEventStatus = 'RECORDED' | 'SENT' | 'ACCEPTED' | 'REJECTED';

/** What CBP holds for this in-bond (native transport only). */
export type InbondCbpState = 'NOT_ON_FILE' | 'ON_FILE' | 'DELETED';

/** The CBP transaction in flight; one at a time. */
export type InbondPendingAction = 'ADD' | 'DELETE' | 'EVENT';

export interface InbondEvent {
  id: string;
  filingId: string;
  action: InbondEventAction;
  payload: Record<string, unknown>;
  wireText: string | null;
  /** InbondEventStatus; typed loosely so a new server value does not break the page. */
  status: InbondEventStatus | string;
  occurredAt: string;
  createdAt: string;
  /** JSON text {summary, errors:[{code, narrative, explanation, blocking}]}, CBP's words. */
  rejectionReason?: string | null;
  respondedAt?: string | null;
}

/** One row of the filing's status history (newest first). */
export interface InbondHistoryEntry {
  id: string;
  status: string;
  message: string | null;
  createdAt: string;
}

/** Full filing returned by GET /:id (events included) and mutations. */
export interface InbondFiling {
  id: string;
  /** Goes up with every change of what a person entered (src/lib/openRecord). */
  version?: number;
  orgId: string;
  createdById: string;
  status: InbondStatus;
  entryType: InbondEntryType;
  inbondNumber: string | null;
  carrierCode: string | null;
  portOfDestination: string | null;
  primaryBill: string | null;
  payload: InbondPayloadDraft;
  /** The client a person chose for it. */
  clientId?: string | null;
  wireText: string | null;
  createdAt: string;
  updatedAt: string;
  events?: InbondEvent[];
  // Native CBP lifecycle (docs/specs/native-inbond.md). Optional so older
  // responses and mutation results without them still type-check.
  cbpState?: InbondCbpState;
  pendingAction?: InbondPendingAction | null;
  filerCode?: string | null;
  /** JSON text {summary, errors:[{code, narrative, explanation, blocking}]}, CBP's words. */
  rejectionReason?: string | null;
  submittedAt?: string | null;
  acceptedAt?: string | null;
  rejectedAt?: string | null;
  cancelledAt?: string | null;
  arrivedAt?: string | null;
  exportedAt?: string | null;
  lastDispositionCode?: string | null;
  lastDispositionAt?: string | null;
  /** Newest first. */
  history?: InbondHistoryEntry[];
}

/** Permission to use the bonded carrier's bond; every in-bond with that carrier shows the same one. */
export interface BondPermission {
  id: string;
  version: number;
  status: 'own' | 'valid' | 'expired';
  own: boolean;
  givenBy: string | null;
  givenOn: string | null;
  expiresOn: string | null;
  files: RecordFile[];
}
export interface BondPermissionInput {
  own: boolean;
  givenBy: string;
  givenOn: string;
  expiresOn: string;
  /** The bonded carrier on the screen, so it is never saved for another one. */
  carrierId: string;
}

/** GET /api/v1/inbond/:id */
export interface InbondDetailResponse {
  filing: InbondFiling;
  deadline?: InbondDeadline | null;
  /** Null while it names no bonded carrier. */
  bondPermission?: BondPermission | { status: 'none' } | null;
  /** Whether this user may send in-bonds to CBP (INBOND_NATIVE rollout switch). */
  nativeEnabled?: boolean;
}

/** 202 from transmit, cancel and event transmit. */
export interface InbondTransmitResult {
  transmissionId: string;
  outcome: 'SENT' | 'UNKNOWN';
  filerCode: string;
  status: InbondStatus;
  pendingAction: InbondPendingAction | null;
}

export interface InbondListParams {
  search?: string;
  status?: InbondStatus;
}

export interface InbondRecordEventBody {
  action: InbondEventAction;
  /** ISO datetime — the server derives the wire YYMMDD/HHMMSS from it (UTC). */
  occurredAt: string;
  /** Action-specific InbondEventInput fields (firmsCode, port, bill, …). */
  payload: Record<string, unknown>;
}

const permissionAt = (filingId: string, rest = '') => `/api/v1/inbond/${filingId}/permission${rest}`;
const permissionOf = async (request: Promise<unknown>) => ((await request) as { permission: BondPermission }).permission;
const savePermission = (filingId: string, opened: Opened & { permissionId?: string }, { carrierId, ...permission }: BondPermissionInput) =>
  permissionOf(apiFetch(permissionAt(filingId), { method: 'PUT', body: JSON.stringify({ ...opened, carrierId, permission }) }));
/** Shaped like a record kept on a client, so the same dialogs work on it. It is read with its in-bond. */
export const bondPermissionApi = {
  name: 'permission',
  /** Every in-bond with the same carrier shows it, so all of them are read again. */
  cacheKey: () => ['inbond'],
  /** Without an id: the screen showed none. */
  add: (filingId: string, _id: string, { editor }: Opened, input: BondPermissionInput) => savePermission(filingId, { version: 0, editor }, input),
  update: (filingId: string, permissionId: string, opened: Opened, input: BondPermissionInput) => savePermission(filingId, { ...opened, permissionId }, input),
  remove: (filingId: string, id: string) => apiFetch<{ removed: true }>(permissionAt(filingId, `/${id}`), { method: 'DELETE' }),
  addFile(filingId: string, id: string, file: File) {
    const form = new FormData();
    form.append('file', file);
    return permissionOf(apiUpload(permissionAt(filingId, `/${id}/files`), form));
  },
  file: (filingId: string, id: string, fileId: string) => apiDownload(permissionAt(filingId, `/${id}/files/${fileId}`)),
  removeFile: (filingId: string, id: string, fileId: string) => permissionOf(apiFetch(permissionAt(filingId, `/${id}/files/${fileId}`), { method: 'DELETE' })),
};

export const inbondApi = {
  list(params?: InbondListParams) {
    const query = new URLSearchParams();
    if (params?.search) query.set('search', params.search);
    if (params?.status) query.set('status', params.status);
    const qs = query.toString();
    return apiFetch<{ filings: InbondListItem[] }>(`/api/v1/inbond${qs ? `?${qs}` : ''}`);
  },

  /** CBP Form 7512. */
  downloadPdf(id: string) {
    return apiDownload(`/api/v1/inbond/${id}/pdf`);
  },

  create(body: { entryType: InbondEntryType; payload?: InbondPayloadDraft; clientId?: string | null }) {
    return apiFetch<{ filing: InbondFiling }>('/api/v1/inbond', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  get(id: string) {
    return apiFetch<InbondDetailResponse>(`/api/v1/inbond/${id}`);
  },

  update(id: string, body: { entryType?: InbondEntryType; payload?: InbondPayloadDraft; clientId?: string | null; version?: number; editor?: string }) {
    return apiFetch<{ filing: InbondFiling }>(`/api/v1/inbond/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },

  /** Also once it is sent. */
  setClient(id: string, clientId: string | null, opened: Opened) {
    return apiFetch<{ filing: InbondFiling }>(`/api/v1/inbond/${id}/client`, { method: 'PUT', body: JSON.stringify({ clientId, editor: opened.editor }) });
  },

  remove(id: string) {
    return apiFetch<{ success: true }>(`/api/v1/inbond/${id}`, { method: 'DELETE' });
  },

  /** Validate the payload through the abi-engine; 422 carries InbondIssue[]. */
  build(id: string) {
    return apiFetch<{ filing: InbondFiling; wireLines: string[] }>(
      `/api/v1/inbond/${id}/build`,
      { method: 'POST' },
    );
  },

  /** Records the event locally (status RECORDED); sending it is a separate call. */
  recordEvent(id: string, body: InbondRecordEventBody) {
    return apiFetch<{ event: InbondEvent; wireLines: string[] }>(
      `/api/v1/inbond/${id}/events`,
      { method: 'POST', body: JSON.stringify(body) },
    );
  },

  /** Send the in-bond add to CBP. Errors: 403 INBOND_NATIVE_OFF, 409, 422 issues, 502, 503. */
  transmit(id: string, opened: Opened = {}, sendAs: SendAs = {}) {
    return apiFetch<InbondTransmitResult>(`/api/v1/inbond/${id}/transmit`, { method: 'POST', ...bodyOf({ ...opened, ...sendAs }) });
  },

  /** Send a CBP delete; the filing becomes CANCELLED only when CBP accepts. */
  cancel(id: string, sendAs: SendAs = {}) {
    return apiFetch<InbondTransmitResult>(`/api/v1/inbond/${id}/cancel`, { method: 'POST', ...bodyOf(sendAs) });
  },

  /** CANCELLED or REJECTED back to DRAFT under the same in-bond number. */
  reopen(id: string) {
    return apiFetch<{ filing: InbondFiling }>(`/api/v1/inbond/${id}/reopen`, { method: 'POST' });
  },

  /** Send one recorded (or rejected) event to CBP. */
  transmitEvent(id: string, eventId: string, sendAs: SendAs = {}) {
    return apiFetch<InbondTransmitResult>(
      `/api/v1/inbond/${id}/events/${eventId}/transmit`,
      { method: 'POST', ...bodyOf(sendAs) },
    );
  },
};

// ─── Compliance Center API ────────────────────────────────

export interface AiStatusResponse {
  enabled: boolean;
  provider?: 'openai';
  model?: string;
  dailyLimit?: number;
  callsToday?: number;
  reason?: string;
}

export interface HealthSummary {
  score: number | null;
  totals: { all: number; accepted: number; rejected: number };
  weeklyTrend: Array<{ weekStart: string; total: number; rejected: number }>;
  topReasons: Array<{ reason: string; count: number }>;
  deadlineAdherence: { rate: number | null; onTime: number; trackable: number };
  recentRejectedFilings: Array<{ id: string; rejectedAt: string | null }>;
}

export interface ScoreHistoryPoint {
  at:           string;
  status:       string;
  score:        number;
  message:      string | null;
  /** Present when source === 'snapshots' — explains why the score changed. */
  triggerEvent?: string;
  /** Validation breakdown — only included on snapshot points. */
  breakdown?:    { critical: number; warning: number; info: number };
}

export interface ScoreHistoryResponse {
  filingId:      string;
  currentScore:  number;
  currentStatus: string;
  points:        ScoreHistoryPoint[];
  /** 'snapshots' = validation-driven; 'status-bands' = legacy derivation. */
  source?:       'snapshots' | 'status-bands';
  note:          string;
}

export interface HealthNarrativeResponse {
  narrative: string;
  model: string | null;
  signals: {
    drafts:          number;
    rejected:        number;
    uflpaHigh:       number;
    uflpaElevated:   number;
    pscClosingSoon:  number;
    liquidatingSoon: number;
    awaitingCbp:     number;
    entriesRejected: number;
  };
  generatedAt: string;
  cached: boolean;
}

export interface UflpaScanResponse {
  scanned: number;
  /** China-origin filings with nothing else to flag. */
  chinaOrigin: number;
  counts: { high: number; elevated: number; low: number };
  flagged: Array<{
    filingId: string;
    bol: string;
    status: string;
    createdAt: string;
    risk: {
      severity: 'high' | 'elevated' | 'low';
      reasons: string[];
      origin?: { city?: string; state?: string; country?: string };
      htsMatches: string[];
      recommendation: string;
    };
  }>;
}

export interface PgaLookupResponse {
  hts: string;
  matched: boolean;
  flags: Array<{ agency: string; name: string; action: string }>;
  source: { source: string; lastUpdated: string; note: string };
}

export interface ActionItem {
  id: string;
  kind: 'deadline' | 'rejection' | 'uflpa' | 'psc' | 'liquidation' | 'bulk-fix' | 'draft_review';
  severity: 'critical' | 'high' | 'medium' | 'low';
  title: string;
  context: string;
  filingId?: string;
  bol?: string;
  timestamp: number;
  isNew: boolean;
  /** Per-filing compliance score 0–100. null for bulk-fix items. */
  score: number | null;
  /** Current filing status (draft / submitted / rejected / accepted / etc.).
   *  Surfaced as a status badge on the card. undefined for bulk-fix. */
  status?: string;
  /** Manufacturer / seller name. null when unknown. */
  originCompany: string | null;
  /** ISO-2 country (e.g. "CN", "IN"). null when unknown. */
  originCountry: string | null;
  actions: Array<{
    label: string;
    href?: string;
    kind?: 'open' | 'submit' | 'coach' | 'edit' | 'snooze';
  }>;
}

export interface ActionQueueResponse {
  score: number | null;
  /** `sent`: filings CBP has been asked about, which the score is worked out from. */
  stats: { sent: number; awaitingCbp: number; rejected: number; highRisk: number };
  actionQueue: ActionItem[];
  counts: { total: number; critical: number; high: number; medium: number };
}

export interface AddCvdOrder {
  case: string;
  type: 'AD' | 'CVD' | 'ADCVD';
  country: string;
  product: string;
  htsPrefixes: string[];
  note: string;
}

export interface AddCvdLookupResponse {
  query: string;
  matched: boolean;
  orders: AddCvdOrder[];
  source: { source: string; lastUpdated: string; note: string; termsKey: Record<string, string> };
}

export interface FtaProgramMatch {
  key: string;
  fullName: string;
  covers: string;
  claimCode: string;
  link: string;
}

export interface FtaPreferenceResponse {
  country: string;
  matched: boolean;
  programs: FtaProgramMatch[];
  source: { source: string; lastUpdated: string; note: string };
}

export interface LiquidationTracked {
  /** Accepted entry (abiDocument) id: liquidation applies to entries, not ISF filings. */
  id: string;
  linkUrl: string;
  bol: string;
  filingType: string;
  entryDate: string;
  estimatedLiquidationAt: string;
  pscDeadline: string;
  daysUntilLiquidation: number;
  daysUntilPscDeadline: number;
  status: 'pending' | 'psc-window-open' | 'awaiting-liquidation' | 'liquidated';
}

export const dashboardApi = {
  get() {
    return apiFetch<DashboardResponse>('/api/v1/dashboard');
  },
  actions(q: { filter?: ActionFilter; group?: string; page?: number; limit?: number }) {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v !== undefined) params.set(k, String(v));
    return apiFetch<ActionsPage>(`/api/v1/dashboard/actions?${params}`);
  },
};

export const complianceApi = {
  aiStatus() {
    return apiFetch<AiStatusResponse>('/api/v1/compliance/ai-status');
  },
  healthNarrative() {
    return apiFetch<HealthNarrativeResponse>('/api/v1/compliance/health-narrative');
  },
  scoreHistory(filingId: string) {
    return apiFetch<ScoreHistoryResponse>(`/api/v1/compliance/filings/${encodeURIComponent(filingId)}/score-history`);
  },
  healthSummary() {
    return apiFetch<HealthSummary>('/api/v1/compliance/health-summary');
  },
  uflpaScan() {
    return apiFetch<UflpaScanResponse>('/api/v1/compliance/risk/uflpa');
  },
  pgaLookup(hts: string) {
    return apiFetch<PgaLookupResponse>(`/api/v1/compliance/pga-lookup?hts=${encodeURIComponent(hts)}`);
  },
  liquidationTracker() {
    return apiFetch<{ total: number; tracked: LiquidationTracked[] }>(
      '/api/v1/compliance/liquidation-tracker',
    );
  },
  actionQueue() {
    return apiFetch<ActionQueueResponse>('/api/v1/compliance/action-queue');
  },
  classifyHts(description: string) {
    return apiFetch<HtsClassifyResult>('/api/v1/compliance/classify-hts', {
      method: 'POST',
      body: JSON.stringify({ description }),
    });
  },
  addCvdLookup(q: string) {
    return apiFetch<AddCvdLookupResponse>(
      `/api/v1/compliance/add-cvd-lookup?q=${encodeURIComponent(q)}`,
    );
  },
  ftaPreference(country: string) {
    return apiFetch<FtaPreferenceResponse>(
      `/api/v1/compliance/fta-preference?country=${encodeURIComponent(country)}`,
    );
  },
  /**
   * Stream a rejection-coach response. Returns an async iterable of text
   * deltas. Caller renders each chunk as it arrives. The stream is SSE
   * with `data: {"delta":"..."}` chunks ending in `event: done`.
   */
  rejectionCoach(filingId: string): AsyncGenerator<string, void, void> {
    return streamCoach('/api/v1/compliance/rejection-coach', filingId);
  },
  /**
   * Pre-flight AI review for a draft / submitted / on-hold filing.
   * Same SSE protocol as rejectionCoach — the drawer is shared.
   */
  draftReview(filingId: string): AsyncGenerator<string, void, void> {
    return streamCoach('/api/v1/compliance/draft-review', filingId);
  },
};

async function* streamCoach(path: string, filingId: string): AsyncGenerator<string, void, void> {
    const res = await fetch(`${API_BASE}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      },
      body: JSON.stringify({ filingId }),
    });
    if (!res.ok || !res.body) {
      const errBody = await res.json().catch(() => ({ error: 'AI request failed' }));
      const e = new Error(errBody.error || `HTTP ${res.status}`);
      (e as any).status = res.status;
      (e as any).body = errBody;
      throw e;
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const events = buffer.split('\n\n');
      buffer = events.pop() ?? '';
      for (const ev of events) {
        const lines = ev.split('\n');
        let eventName = 'message';
        let dataLine = '';
        for (const l of lines) {
          if (l.startsWith('event: ')) eventName = l.slice(7).trim();
          else if (l.startsWith('data: ')) dataLine += l.slice(6);
        }
        if (eventName === 'done') return;
        if (eventName === 'error') {
          let parsed: { error?: string; code?: string } = {};
          try { parsed = JSON.parse(dataLine); } catch { /* ignore */ }
          throw Object.assign(new Error(parsed.error || 'AI stream error'), { code: parsed.code });
        }
        if (dataLine) {
          try {
            const parsed = JSON.parse(dataLine);
            if (typeof parsed.delta === 'string') yield parsed.delta;
          } catch {
            // ignore malformed line
          }
        }
      }
    }
}

// ─── In-app Chat (AI assistant + live human handoff) ──────────
//
// Two surfaces share one backend at /api/v1/chat:
//   • The signed-in widget (this `chatApi`) — surface 'app'.
//   • The platform-admin live agent console (`chatAdminApi`).
//
// Sends are a streaming POST (NOT EventSource) modelled on streamCoach;
// the persistent EventSource (live agent / system messages, mode changes,
// typing) is opened separately by useChatEventStream.

/** Conversation lifecycle mode. Drives the composer + mode badge. */
export type ChatMode = 'ai' | 'pending_human' | 'human' | 'resolved';

/** Author of a message. 'agent' is a live MyCargoLens specialist. */
export type ChatRole = 'user' | 'assistant' | 'system' | 'agent';

/** Clickable deep-link the AI may attach to an assistant message. */
export interface ChatDeeplink {
  url: string;
  label: string;
}

export interface ChatMessage {
  id: string;
  role: ChatRole;
  content: string;
  metadata?: { deeplinks?: ChatDeeplink[] } | null;
  agentId?: string | null;
  createdAt: string;
}

export interface ChatConversation {
  id: string;
  surface: 'app' | 'marketing';
  mode: ChatMode;
  status: string;
  visitorName?: string | null;
  visitorEmail?: string | null;
  assignedAgentId?: string | null;
  escalationReason?: string | null;
  createdAt: string;
}

export interface ChatConversationResponse {
  conversation: ChatConversation;
  messages: ChatMessage[];
}

export interface ChatConfig {
  enabled: boolean;
  aiEnabled: boolean;
}

/** A single typed event yielded while streaming an assistant turn. */
export type ChatStreamEvent =
  | { type: 'delta'; text: string }
  | { type: 'deeplink'; url: string; label: string }
  | { type: 'escalated' }
  | { type: 'error'; code?: string; message: string };

/** A row in the live agent console queue. */
export interface ChatQueueItem {
  id: string;
  surface: 'app' | 'marketing';
  mode: ChatMode;
  visitorName?: string | null;
  visitorEmail?: string | null;
  escalationReason?: string | null;
  lastMessageAt?: string | null;
  escalatedAt?: string | null;
  assignedAgentId?: string | null;
  user: { firstName: string; lastName: string; email: string } | null;
  assignedAgent: { firstName: string; lastName: string } | null;
}

const CHAT_BASE = '/api/v1/chat';

export const chatApi = {
  /** Graceful-degradation flags — call once when the widget opens. */
  getConfig() {
    return apiFetch<ChatConfig>(`${CHAT_BASE}/config`);
  },
  /** Lazily create the signed-in conversation (surface is always 'app'). */
  createConversation() {
    return apiFetch<{ conversationId: string; mode: ChatMode; surface: 'app' }>(
      `${CHAT_BASE}/conversations`,
      { method: 'POST', body: JSON.stringify({ surface: 'app' }) },
    );
  },
  /** Restore a transcript (e.g. a conversation id kept in localStorage). */
  getConversation(id: string) {
    return apiFetch<ChatConversationResponse>(
      `${CHAT_BASE}/conversations/${encodeURIComponent(id)}`,
    );
  },
  /** Ask to hand off to a human; flips mode to pending_human server-side. */
  escalate(id: string, reason?: string) {
    return apiFetch<{ mode: ChatMode }>(
      `${CHAT_BASE}/conversations/${encodeURIComponent(id)}/escalate`,
      { method: 'POST', body: JSON.stringify(reason ? { reason } : {}) },
    );
  },
  /**
   * Send a user message and stream the assistant turn. Modelled on
   * streamCoach but yields typed ChatStreamEvents. When the conversation
   * is in a human/pending_human mode the backend returns 204 (the message
   * was handed to the live agent) — we detect that and return with no
   * events; the agent's reply arrives over the EventSource instead.
   */
  sendMessage(conversationId: string, content: string): AsyncGenerator<ChatStreamEvent, void, void> {
    return streamChatMessage(conversationId, content);
  },
};

async function* streamChatMessage(
  conversationId: string,
  content: string,
): AsyncGenerator<ChatStreamEvent, void, void> {
  const res = await fetch(
    `${API_BASE}${CHAT_BASE}/conversations/${encodeURIComponent(conversationId)}/messages`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      },
      body: JSON.stringify({ content }),
    },
  );

  // Human / pending_human mode: 204 No Content — the message went to the
  // live agent and there is no stream to consume. Also bail if the server
  // (e.g. a proxy) didn't hand back an event-stream for any reason.
  const contentType = res.headers.get('content-type') ?? '';
  if (res.status === 204 || !contentType.includes('text/event-stream')) {
    if (!res.ok && res.status !== 204) {
      const errBody = await res.json().catch(() => ({ error: 'Chat request failed' }));
      yield { type: 'error', code: errBody.code, message: errBody.error || `HTTP ${res.status}` };
    }
    return;
  }
  if (!res.body) return;

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const events = buffer.split('\n\n');
    buffer = events.pop() ?? '';
    for (const ev of events) {
      const lines = ev.split('\n');
      let eventName = 'message';
      let dataLine = '';
      for (const l of lines) {
        if (l.startsWith('event: ')) eventName = l.slice(7).trim();
        else if (l.startsWith('data: ')) dataLine += l.slice(6);
      }
      if (eventName === 'done') return;
      if (eventName === 'escalated') {
        yield { type: 'escalated' };
        continue;
      }
      if (eventName === 'deeplink') {
        try {
          const parsed = JSON.parse(dataLine) as { url?: string; label?: string };
          if (parsed.url) {
            yield { type: 'deeplink', url: parsed.url, label: parsed.label || parsed.url };
          }
        } catch {
          /* ignore malformed deeplink */
        }
        continue;
      }
      if (eventName === 'error') {
        let parsed: { error?: string; code?: string } = {};
        try { parsed = JSON.parse(dataLine); } catch { /* ignore */ }
        yield { type: 'error', code: parsed.code, message: parsed.error || 'Chat error' };
        return;
      }
      if (dataLine) {
        try {
          const parsed = JSON.parse(dataLine);
          if (typeof parsed.delta === 'string') yield { type: 'delta', text: parsed.delta };
        } catch {
          // ignore malformed line
        }
      }
    }
  }
}

// ─── Live agent console (platform admins) ─────────────────────
const CHAT_ADMIN_BASE = '/api/v1/chat/admin';

export const chatAdminApi = {
  /** pending = waiting for a human; active = pending + human (in progress). */
  queue(status: 'pending' | 'active') {
    return apiFetch<{ data: ChatQueueItem[] }>(
      `${CHAT_ADMIN_BASE}/queue?status=${status}`,
    );
  },
  getConversation(id: string) {
    return apiFetch<ChatConversationResponse>(
      `${CHAT_ADMIN_BASE}/conversations/${encodeURIComponent(id)}`,
    );
  },
  /** Claim a conversation. Throws with status 409 / code 'already_claimed'. */
  assign(id: string) {
    return apiFetch<{ assigned: boolean }>(
      `${CHAT_ADMIN_BASE}/conversations/${encodeURIComponent(id)}/assign`,
      { method: 'POST' },
    );
  },
  reply(id: string, content: string, clientId?: string) {
    return apiFetch<{ id: string }>(
      `${CHAT_ADMIN_BASE}/conversations/${encodeURIComponent(id)}/messages`,
      { method: 'POST', body: JSON.stringify({ content, clientId }) },
    );
  },
  /** Fire-and-forget typing ping (204). Call on a debounce while typing. */
  typing(id: string) {
    return apiFetch<void>(
      `${CHAT_ADMIN_BASE}/conversations/${encodeURIComponent(id)}/typing`,
      { method: 'POST' },
    );
  },
  resolve(id: string) {
    return apiFetch<{ mode: ChatMode }>(
      `${CHAT_ADMIN_BASE}/conversations/${encodeURIComponent(id)}/resolve`,
      { method: 'POST' },
    );
  },
  /** Hand the conversation back to the AI assistant. */
  handback(id: string) {
    return apiFetch<{ mode: ChatMode }>(
      `${CHAT_ADMIN_BASE}/conversations/${encodeURIComponent(id)}/handback`,
      { method: 'POST' },
    );
  },
};

// ─── ACE Air Manifest: house air waybills (staff-only while AIR_AMS_NATIVE=staff) ───
// Server contract: server/src/routes/airManifest.ts. The stored `payload` is the
// engine's HouseWaybillInput without the AWB keys; the engine is the source of
// validation truth, so a bill's detail carries the wire preview or its issues.

export type AirHouseStatus = 'DRAFT' | 'SENDING' | 'SENT' | 'WARNINGS' | 'ON_FILE' | 'REJECTED' | 'CANCEL_SENT' | 'CANCELLED';
export type AirHouseAction = 'FRI' | 'FRC' | 'FRX' | 'FSQ';

export interface AirPartyDraft {
  name: string;
  street?: string;
  city: string;
  state?: string;
  country: string;
  postal?: string;
  phone?: string;
}

export interface AirHousePayload {
  trackingId?: string;
  originAirport: string;
  pieces: number;
  weightCode: 'K' | 'L';
  weight: string;
  description: string;
  shipper?: AirPartyDraft;
  consignee?: AirPartyDraft;
  transfer?: { destination: string; type: 'D' | 'I' | 'R'; onwardCarrier?: string; inbondNumber?: string };
  shipmentDescription?: { originCountry?: string; value?: string; currency?: string; hts?: string[] };
  fda?: boolean;
}

export interface AirIssue { field: string; message: string; cbpError?: string }

export interface AirHouseListItem {
  id: string;
  mawbPrefix: string;
  mawbSerial: string;
  hawbNumber: string;
  status: AirHouseStatus;
  aceRecord: boolean;
  lastAction: AirHouseAction | null;
  lastDisposition: string | null;
  sentAt: string | null;
  updatedAt: string;
}

export interface AirWaybillEvent {
  id: string;
  kind: string;
  code: string | null;
  description: string | null;
  pieces: number | null;
  cbpTime: string | null;
  entryType: string | null;
  entryNumber: string | null;
  remarks: string | null;
  createdAt: string;
}

export interface AirHouseWaybill extends AirHouseListItem {
  /** Goes up with every change of what a person entered (src/lib/openRecord). */
  version?: number;
  payload: AirHousePayload;
  carrierDetail: { ccl?: { airport: string; carrier: string } | null; arrival?: { carrier: string; flight: string; date: string } | null } | null;
  lastErrors: Array<{ code: string; text?: string }> | null;
  events?: AirWaybillEvent[];
}

export interface AirHouseDetail {
  data: AirHouseWaybill;
  allowedActions: AirHouseAction[];
  preview: { action: AirHouseAction; lines: string[] | null; issues: AirIssue[]; warnings: AirIssue[] };
}

export interface AirHouseKeys { mawbPrefix: string; mawbSerial: string; hawbNumber: string }

export interface AirSendResult {
  transmissionId?: string;
  transmissionStatus?: 'SENT' | 'FAILED' | 'UNKNOWN';
  action?: AirHouseAction;
  warnings?: AirIssue[];
  error?: string;
}

/** Air AMS CERT console (platform admins, CERT only): any Air manifest message, no bill behind it. */
export type AirCertSmi = 'FRI' | 'FRC' | 'FRX' | 'FXI' | 'FXC' | 'FXX' | 'FDM' | 'FSN' | 'FSQ';
export interface AirCertRequest {
  smi: AirCertSmi;
  input: Record<string, unknown>;
  amendment?: { code: string; explanation?: string };
}
export interface AirCertBuilt {
  smi: AirCertSmi;
  awbKey: string;
  lines: string[];
  warnings: AirIssue[];
}
export interface AirCertTransmission {
  id: string;
  environment: string;
  application: string;
  awbKey: string | null;
  status: string;
  wireText: string;
  lastError: string | null;
  createdAt: string;
  respondedAt: string | null;
  inbound: Array<{ id: string; receivedAt: string; rawText: string; parsed: unknown }>;
}

export const airCertApi = {
  list() {
    return apiFetch<{ data: AirCertTransmission[] }>('/api/v1/air-manifest/cert');
  },
  preview(body: AirCertRequest) {
    return apiFetch<AirCertBuilt>('/api/v1/air-manifest/cert/preview', { method: 'POST', body: JSON.stringify(body) });
  },
  send(body: AirCertRequest) {
    return apiFetch<AirCertBuilt & { transmissionId: string; transmissionStatus: string }>('/api/v1/air-manifest/cert/send', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
};

/** Certification tests for documents to CBP (DIS). Platform admins, CBP's test system only (docs/specs/dis.md). */
export type DisCertNeed = 'entry' | 'bill' | 'request' | 'reference' | 'earlier';
export interface DisCertTest { id: string; title: string; expected: string; needs: DisCertNeed[] }
export interface DisCertRequest {
  test: string;
  entryNumber?: string;
  scac?: string;
  billNumber?: string;
  requestId?: string;
  reference?: string;
  earlierId?: string;
}
export interface DisCertPreview { xml: string; fileName: string; file: { bytes: number; sha256: string } | null; messageBytes: number }
export interface DisCertSent {
  id: string;
  test: string;
  fileName: string;
  label: string;
  action: 'ADD' | 'REPLACE' | 'DELETE';
  state: 'WAITING' | 'RECEIVED' | 'REFUSED' | 'UNDER_REVIEW' | 'ACCEPTED' | 'REJECTED';
  cbpTexts: string[];
  createdAt: string;
  /** The entry or bill. */
  about: string | null;
  sendStatus: string;
  lastError: string | null;
  xml: string | null;
  answers: Array<{ id: string; receivedAt: string; rawText: string }>;
}
export const disCertApi = {
  list() {
    return apiFetch<{ tests: DisCertTest[]; /** Why nothing can be sent now. */ cannotSend: string | null; sent: DisCertSent[] }>('/api/v1/dis/cert');
  },
  preview(body: DisCertRequest) {
    return apiFetch<DisCertPreview>('/api/v1/dis/cert/preview', { method: 'POST', body: JSON.stringify(body) });
  },
  send(body: DisCertRequest) {
    return apiFetch<{ submissionId: string; status: 'SENT' | 'UNKNOWN'; error?: string }>('/api/v1/dis/cert/send', { method: 'POST', body: JSON.stringify(body) });
  },
};

export const airManifestApi = {
  list(params?: { search?: string; status?: AirHouseStatus }) {
    const query = new URLSearchParams();
    if (params?.search) query.set('search', params.search);
    if (params?.status) query.set('status', params.status);
    const qs = query.toString();
    return apiFetch<{ data: AirHouseListItem[] }>(`/api/v1/air-manifest${qs ? `?${qs}` : ''}`);
  },
  get(id: string) {
    return apiFetch<AirHouseDetail>(`/api/v1/air-manifest/${encodeURIComponent(id)}`);
  },
  create(body: AirHouseKeys & { payload: AirHousePayload }) {
    return apiFetch<{ data: AirHouseWaybill }>('/api/v1/air-manifest', { method: 'POST', body: JSON.stringify(body) });
  },
  update(id: string, body: Partial<AirHouseKeys> & { payload?: AirHousePayload; version?: number; editor?: string }) {
    return apiFetch<AirHouseDetail>(`/api/v1/air-manifest/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) });
  },
  remove(id: string) {
    return apiFetch<{ deleted: true }>(`/api/v1/air-manifest/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },
  send(id: string, body: { action: AirHouseAction; amendment?: { code: string; explanation?: string }; fsqCode?: string } & SendAs & Opened) {
    return apiFetch<AirSendResult>(`/api/v1/air-manifest/${encodeURIComponent(id)}/send`, { method: 'POST', body: JSON.stringify(body) });
  },
};

/** CBP statements, read only (docs/specs/cbp-ach.md). 404 while CBP_STATEMENTS is off for this user. */
export const statementsApi = {
  list() {
    return apiFetch<{ statements: StatementSummary[] }>('/api/v1/statements');
  },
  get(id: string) {
    return apiFetch<{ statement: StatementRead }>(`/api/v1/statements/${id}`);
  },
  ofEntry(abiDocumentId: string) {
    return apiFetch<{ lines: EntryStatementLine[] }>(`/api/v1/statements/entry/${abiDocumentId}`);
  },
};
