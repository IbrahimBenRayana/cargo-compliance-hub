/**
 * Compliance Center routes.
 *
 *   GET  /ai-status                  → is AI configured + per-user usage?
 *   GET  /health-summary             → aggregate score, trends, top issues
 *   GET  /risk/uflpa                 → UFLPA exposure across recent filings
 *   GET  /pga-lookup?hts=...         → PGA agencies that flag this HTS
 *   GET  /liquidation-tracker        → entries with days-until-liquidation
 *   POST /rejection-coach (SSE)      → AI-explained rejection + fix steps
 *
 * Every endpoint goes through authMiddleware (org-scoped) — verifyEmailed
 * is NOT required for these because they're read-mostly and supportive.
 * The AI rejection coach uses aiReviewLimiter, independent
 * of the per-user daily AI cap.
 */

import { canonicaliseEntryNumber } from '../services/abiDocumentMapper.js';
import { isfFilingDeadline } from '../services/isfDeadline.js';
import { classifyHandler } from '../services/htsClassifier/http.js';
import { Router, Response } from 'express';
import { z } from 'zod';
import { prisma } from '../config/database.js';
import { actorOf, record, recordDone } from '../services/history/record.js';
import { authMiddleware, AuthRequest, requirePlatformAdmin } from '../middleware/auth.js';
import { requireCapability } from '../middleware/requireCapability.js';
import { CAPABILITIES } from '../config/plans.js';
import { aiReviewLimiter, classifyLimiter } from '../middleware/rateLimiter.js';
import * as ai from '../services/ai.js';
import { lookupPgaFlags, lookupMetadata as pgaMeta } from '../services/compliance/pgaFlags.js';
import { assessUflpaRisk } from '../services/compliance/uflpa.js';
import { renderRuleCheckSection, renderPgaSection, buildDraftReviewPrompt, createLineHumanizer, ruleCheckLabels } from '../services/compliance/draftReview.js';
import { REJECTED_MAX, filingScore } from '../services/compliance/scoreSnapshot.js';
import { safeRejectionSummary } from '../services/dashboard/present.js';
import { computeLiquidation, liquidationSources } from '../services/compliance/liquidation.js';

/** Accepted entry summaries: what PSC windows and liquidation apply to (never ISF filings). */
function loadAcceptedEntries(orgId: string) {
  return prisma.abiDocument.findMany({
    where: { orgId, status: 'ACCEPTED' },
    select: { id: true, entryNumber: true, mbolNumber: true, entryType: true, payload: true, respondedAt: true, sentAt: true },
    orderBy: { respondedAt: 'desc' },
    take: 200,
  });
}

/** Entries CBP rejected, summary, release or replacement: still owed however old they are. */
function loadRejectedEntries(orgId: string) {
  return prisma.abiDocument.findMany({
    where: { orgId, pendingAction: null, OR: [{ status: 'REJECTED' }, { status: 'ACCEPTED', onFileUncertain: true }] },
    select: { id: true, entryNumber: true, mbolNumber: true, iorName: true, onFileUncertain: true, cbpState: true, entrySummaryStatus: true, cargoReleaseStatus: true, respondedAt: true, updatedAt: true },
    orderBy: { updatedAt: 'desc' },
  });
}

const REF_NONE = 'No bill yet';
const refOf = (f: { houseBol: string | null; masterBol: string | null }) => f.houseBol || f.masterBol || REF_NONE;

/** The last 180 days, plus every filing CBP rejected: that one is still owed however old it is. */
const recentOrRejected = (orgId: string) => ({
  orgId, OR: [{ createdAt: { gte: new Date(Date.now() - 180 * 86_400_000) } }, { status: 'rejected' }],
});

/** One count of each status for the whole page, so the tiles and the brief agree. */
function countStatuses(filings: Array<{ status: string }>) {
  const count = (...statuses: string[]) => filings.filter((f) => statuses.includes(f.status)).length;
  return {
    drafts: count('draft'),
    rejected: count('rejected'),
    awaitingCbp: count('submitted', 'pending_cbp'),
    sent: filings.length - count('draft', 'cancelled'),
  };
}
import { lookupAddCvd, getAddCvdMeta, invalidateAddCvdCache } from '../services/compliance/addCvd.js';
import { syncFromFederalRegister } from '../services/compliance/addCvdSync.js';
import { lookupFtaForCountry, getFtaMeta } from '../services/compliance/fta.js';
import { abiGateway } from '../services/abi/gateway.js';
import { parseRejectionReason } from '../services/errorTranslator.js';
import { validateFiling } from '../services/validation.js';
import logger from '../config/logger.js';

/** Party name(s): manufacturers are stored as a list (an ISF can name several). */
function partyNames(p: unknown): string {
  if (!p) return '';
  if (typeof p === 'string') return p;
  if (Array.isArray(p)) return p.map(partyNames).filter(Boolean).join(', ');
  return String((p as { name?: unknown }).name ?? '');
}

/** What a coach stream tells the drawer when the AI part could not finish. */
function aiErrorEvent(err: any): Record<string, unknown> {
  if (err?.code === 'ai_rate_limited') {
    return { error: err.message, code: err.code, callsToday: err.callsToday, dailyLimit: err.dailyLimit };
  }
  if (err?.code === 'ai_unavailable') return { error: 'AI is unavailable right now.', code: err.code };
  return { error: 'AI request failed. Please try again in a moment.', code: 'ai_error' };
}

const router = Router();
router.use(authMiddleware);

// ─── GET /ai-status ──────────────────────────────────────────────────
router.get('/ai-status', (req: AuthRequest, res: Response): void => {
  res.json(ai.getStatus(req.user!.id));
});

// ─── GET /health-summary ─────────────────────────────────────────────
// Aggregates the org's filings into the numbers the Health tab shows:
//  - score (mean of recent validation scores; we estimate from rejection rate
//    when fresh validation isn't run)
//  - rejection trend bucketed by week for the last 90 days
//  - top 5 rejection-reason summaries (extracted via parseRejectionReason)
//  - deadline adherence rate (filings submitted before estimatedDeparture)

router.get('/health-summary', async (req: AuthRequest, res: Response): Promise<void> => {
  const orgId = req.user!.orgId;
  const NINETY_DAYS = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);

  const [recent, accepted, rejected, allCount] = await Promise.all([
    prisma.filing.findMany({
      where: { orgId, createdAt: { gte: NINETY_DAYS } },
      select: {
        id: true,
        status: true,
        rejectionReason: true,
        createdAt: true,
        submittedAt: true,
        rejectedAt: true,
        estimatedDeparture: true,
        estimatedLading: true,
      },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.filing.count({ where: { orgId, status: 'accepted' } }),
    prisma.filing.count({ where: { orgId, status: 'rejected' } }),
    prisma.filing.count({ where: { orgId } }),
  ]);

  // Weekly buckets for the trend chart — 13 weeks back, label by week-start date.
  const weeks: Array<{ weekStart: string; total: number; rejected: number }> = [];
  const now = new Date();
  for (let i = 12; i >= 0; i--) {
    const weekStart = new Date(now.getTime() - (i * 7 + (now.getUTCDay())) * 24 * 60 * 60 * 1000);
    weekStart.setUTCHours(0, 0, 0, 0);
    weeks.push({
      weekStart: weekStart.toISOString().slice(0, 10),
      total: 0,
      rejected: 0,
    });
  }
  for (const f of recent) {
    const wIdx = weeks.findIndex(
      (w, i) =>
        f.createdAt.getTime() >= new Date(w.weekStart).getTime() &&
        (i === weeks.length - 1 || f.createdAt.getTime() < new Date(weeks[i + 1]!.weekStart).getTime()),
    );
    if (wIdx >= 0) {
      weeks[wIdx]!.total++;
      if (f.status === 'rejected' || f.rejectedAt) weeks[wIdx]!.rejected++;
    }
  }

  // Top 5 rejection reason "buckets" — parse each rejectionReason and pull
  // the canonical summary or first error message. Group by exact string.
  const reasonCounts = new Map<string, number>();
  for (const f of recent) {
    if (!f.rejectionReason) continue;
    const key = safeRejectionSummary(f.rejectionReason) ?? 'No reason recorded';
    const truncated = key.length > 80 ? key.slice(0, 77) + '…' : key;
    reasonCounts.set(truncated, (reasonCounts.get(truncated) ?? 0) + 1);
  }
  const topReasons = Array.from(reasonCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([reason, count]) => ({ reason, count }));

  // Deadline adherence: of filings that have both submittedAt and
  // estimatedDeparture set, how many were submitted before the 24h mark.
  let onTime = 0;
  let trackable = 0;
  for (const f of recent) {
    if (!f.submittedAt || !f.estimatedDeparture) continue;
    trackable++;
    const cutoff = isfFilingDeadline(f.estimatedDeparture, f.estimatedLading);
    if (f.submittedAt.getTime() <= cutoff.getTime()) onTime++;
  }
  const deadlineAdherence = trackable > 0 ? Math.round((onTime / trackable) * 100) : null;

  // Score: simple proxy — % of recent filings NOT rejected.
  const rejectedRecent = recent.filter((f) => f.status === 'rejected').length;
  const score =
    recent.length > 0 ? Math.round(((recent.length - rejectedRecent) / recent.length) * 100) : null;

  res.json({
    score,
    totals: { all: allCount, accepted, rejected },
    weeklyTrend: weeks,
    topReasons,
    deadlineAdherence: { rate: deadlineAdherence, onTime, trackable },
    recentRejectedFilings: recent
      .filter((f) => f.status === 'rejected')
      .slice(0, 5)
      .map((f) => ({ id: f.id, rejectedAt: f.rejectedAt })),
  });
});

// ─── GET /risk/uflpa ─────────────────────────────────────────────────
// Scans the org's last 90 days of filings, runs UFLPA assessor, returns
// a sorted list by severity. The UI groups by severity and renders.

router.get('/risk/uflpa', async (req: AuthRequest, res: Response): Promise<void> => {
  const orgId = req.user!.orgId;
  const NINETY_DAYS = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);

  const filings = await prisma.filing.findMany({
    where: { orgId, createdAt: { gte: NINETY_DAYS } },
    select: {
      id: true,
      masterBol: true,
      houseBol: true,
      status: true,
      createdAt: true,
      manufacturer: true,
      seller: true,
      shipToParty: true,
      buyer: true,
      consigneeAddress: true,
      commodities: true,
    },
    orderBy: { createdAt: 'desc' },
  });

  const results = filings.map((f) => {
    const risk = assessUflpaRisk(f as any);
    return {
      filingId: f.id,
      bol: refOf(f),
      status: f.status,
      createdAt: f.createdAt,
      risk,
    };
  });

  const counts = {
    high: results.filter((r) => r.risk.severity === 'high').length,
    elevated: results.filter((r) => r.risk.severity === 'elevated').length,
    low: results.filter((r) => r.risk.severity === 'low').length,
  };

  res.json({
    scanned: results.length,
    chinaOrigin: results.filter((r) => r.risk.severity === 'low' && r.risk.reasons.length > 0).length,
    counts,
    flagged: results.filter((r) => r.risk.severity !== 'low').sort((a, b) =>
      a.risk.severity === 'high' && b.risk.severity !== 'high' ? -1
      : b.risk.severity === 'high' && a.risk.severity !== 'high' ? 1
      : 0,
    ),
  });
});

// ─── GET /pga-lookup?hts=... ─────────────────────────────────────────
const pgaQuerySchema = z.object({ hts: z.string().min(2).max(20) });

router.get('/pga-lookup', (req: AuthRequest, res: Response): void => {
  const parsed = pgaQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid HTS code', details: parsed.error.flatten() });
    return;
  }
  const flags = lookupPgaFlags(parsed.data.hts);
  res.json({
    hts: parsed.data.hts,
    flags,
    matched: flags.length > 0,
    source: pgaMeta(),
  });
});

// ─── GET /liquidation-tracker ────────────────────────────────────────
// All accepted filings + their liquidation/PSC dates. Frontend turns into
// a calendar / countdown table.

router.get('/liquidation-tracker', async (req: AuthRequest, res: Response): Promise<void> => {
  const sources = liquidationSources(await loadAcceptedEntries(req.user!.orgId));
  const tracked = sources.map((e) => ({
    id: e.id,
    bol: e.ref,
    filingType: `Entry ${e.entryType}`,
    linkUrl: e.linkUrl,
    ...computeLiquidation(e.entryDate),
  }));
  res.json({ total: tracked.length, tracked });
});

// ─── GET /action-queue ───────────────────────────────────────────────
// The Compliance Center "Overview" hero is an inbox of actionable items
// ranked by urgency. This endpoint aggregates ALL sources of action a US
// importer should know about RIGHT NOW:
//
//   1. ISF deadline           — draft or rejected, due within 72h or overdue
//   2. CBP rejection           — every currently-rejected filing
//   3. UFLPA high/elevated     — supply-chain risk to triage
//   4. PSC window closing      — accepted filings within 14d of PSC deadline
//   5. Liquidation soon        — accepted filings within 14d of liquidation
//   6. Bulk-fix opportunity    — N≥3 recent rejections sharing a root cause
//
// Each item has a stable `id` so the frontend can persist snooze/dismiss
// state in localStorage without server-side tables (kept lean for v1).

router.get('/action-queue', async (req: AuthRequest, res: Response): Promise<void> => {
  const orgId = req.user!.orgId;
  const now = Date.now();
  const DAY = 24 * 60 * 60 * 1000;

  const filings = await prisma.filing.findMany({
    where: recentOrRejected(orgId),
    select: {
      id: true,
      filingType: true,
      status: true,
      masterBol: true,
      houseBol: true,
      createdAt: true,
      submittedAt: true,
      acceptedAt: true,
      rejectedAt: true,
      rejectionReason: true,
      estimatedDeparture: true,
        estimatedLading: true,
      manufacturer: true,
      seller: true,
      buyer: true,
      shipToParty: true,
      consigneeAddress: true,
      commodities: true,
    },
    orderBy: { createdAt: 'desc' },
  });

  // Above-the-fold stats — these power the 3 quick stats next to the score.
  const { rejected, awaitingCbp, sent } = countStatuses(filings);

  // High-risk: every filing whose UFLPA assessment is 'high'. (Elevated is
  // surfaced inside Risk tab but not counted as headline urgency.)
  const highRiskFilings = filings.filter((f) => assessUflpaRisk(f as any).severity === 'high');
  const highRisk = highRiskFilings.length;

  // ── Build action items ────────────────────────────────────────────

  type ActionItem = {
    id: string;
    kind: 'deadline' | 'rejection' | 'uflpa' | 'psc' | 'liquidation' | 'bulk-fix' | 'draft_review';
    /** Current filing status — surfaced as a badge on the card. */
    status?: string;
    severity: 'critical' | 'high' | 'medium' | 'low';
    title: string;
    context: string;
    filingId?: string;
    bol?: string;
    /** ms-since-epoch — used to sort newest-first within severity bucket. */
    timestamp: number;
    /** When true the frontend pulses the dot to signal "new". */
    isNew: boolean;
    /** Per-filing compliance score 0-100 (see filingScore). null when the item isn't tied to a filing. */
    score: number | null;
    /** Best-effort origin info — used to enrich the row visually. */
    originCompany: string | null;
    originCountry: string | null;
    /** Suggested next-steps the UI can render as buttons. */
    actions: Array<{
      label: string;
      href?: string;
      kind?: 'open' | 'submit' | 'coach' | 'edit' | 'snooze';
    }>;
  };

  const items: ActionItem[] = [];
  const FIVE_MIN = 5 * 60 * 1000;

  // ── Per-filing enrichment helpers ─────────────────────────────────
  // Compute these once per filing so every action item referencing the
  // same filing gets the same metadata without redundant work.

  function scoreFiling(f: typeof filings[number]): number {
    if (f.status === 'accepted' || f.status === 'amended') return 100;
    const r = validateFiling(f as any);
    return filingScore(f.status, r.criticalCount, r.warningCount, r.infoCount);
  }

  /** Pull the manufacturer name + country. Fallback to seller / first
   *  commodity origin so we always have *something* to show. */
  function originOf(f: typeof filings[number]): { company: string | null; country: string | null } {
    const partyName = (p: unknown): string | null => {
      if (!p || typeof p !== 'object') return null;
      const name = (p as Record<string, unknown>).name;
      return typeof name === 'string' && name.trim() ? name.trim() : null;
    };
    const partyCountry = (p: unknown): string | null => {
      if (!p || typeof p !== 'object') return null;
      const c = (p as Record<string, unknown>).country;
      return typeof c === 'string' && c.trim() ? c.trim().toUpperCase().slice(0, 2) : null;
    };
    const company = partyName(f.manufacturer) ?? partyName(f.seller);
    let country = partyCountry(f.manufacturer) ?? partyCountry(f.seller);
    if (!country && Array.isArray(f.commodities) && f.commodities.length > 0) {
      const co = (f.commodities[0] as Record<string, unknown>)?.countryOfOrigin;
      if (typeof co === 'string' && co.trim()) country = co.trim().toUpperCase().slice(0, 2);
    }
    return { company, country };
  }

  /** Per-filing cache so the same filing isn't enriched 3x when it has
   *  multiple action items pointing at it (e.g. UFLPA + deadline). */
  const enrichmentCache = new Map<string, { score: number; company: string | null; country: string | null }>();
  function enrich(f: typeof filings[number]) {
    const cached = enrichmentCache.get(f.id);
    if (cached) return cached;
    const { company, country } = originOf(f);
    const next = { score: scoreFiling(f), company, country };
    enrichmentCache.set(f.id, next);
    return next;
  }

  // 1. ISF deadlines. Within 72h of the cutoff is an action item, and it stays
  //    one once overdue: the filing is still owed. The clock runs for a rejected
  //    filing too, and its own card below says so.
  for (const f of filings) {
    if (f.status !== 'draft') continue;
    const deadline = isfFilingDeadline(f.estimatedDeparture, f.estimatedLading);
    if (!deadline) continue;
    const cutoff = deadline.getTime();
    const hoursToCutoff = (cutoff - now) / (60 * 60 * 1000);
    if (hoursToCutoff > 72) continue;
    const bol = refOf(f);
    const severity: ActionItem['severity'] =
      hoursToCutoff <= 24 ? 'critical' : hoursToCutoff <= 48 ? 'high' : 'medium';
    const en = enrich(f);
    const shortDate = (d: Date) => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    const sailing = f.estimatedDeparture
      ? `Vessel departs ${shortDate(f.estimatedDeparture)}.`
      : `Cargo lades ${shortDate(f.estimatedLading!)}.`;
    items.push({
      id: `deadline:${f.id}`,
      kind: 'deadline',
      severity,
      title:
        hoursToCutoff <= 0
          ? `ISF cutoff passed: ${bol}`
          : `ISF cutoff in ${Math.round(hoursToCutoff)}h: ${bol}`,
      context: hoursToCutoff <= 0
        ? `${sailing} The cutoff has passed. File as soon as you can to limit CBP penalty exposure.`
        : `${sailing} Submit before cutoff to avoid CBP penalty.`,
      filingId: f.id,
      bol,
      timestamp: f.createdAt.getTime(),
      isNew: now - f.createdAt.getTime() < FIVE_MIN,
      score: en.score,
      status: f.status,
      originCompany: en.company,
      originCountry: en.country,
      actions: [
        { label: 'Open',     kind: 'open',  href: `/shipments/${f.id}` },
        { label: 'AI coach', kind: 'coach' },
      ],
    });
  }

  // 2. Currently-rejected filings — each is an action item.
  for (const f of filings) {
    if (f.status !== 'rejected') continue;
    const bol = refOf(f);
    const ts = f.rejectedAt?.getTime() ?? f.createdAt.getTime();
    const en = enrich(f);
    const reason = safeRejectionSummary(f.rejectionReason);
    const deadline = isfFilingDeadline(f.estimatedDeparture, f.estimatedLading);
    const hoursLeft = deadline ? (deadline.getTime() - now) / 3_600_000 : null;
    const cutoff = hoursLeft === null || hoursLeft > 72 ? null
      : hoursLeft <= 0 ? 'The ISF cutoff has passed.' : `The ISF cutoff is in ${Math.max(1, Math.round(hoursLeft))}h.`;
    items.push({
      id: `rejection:${f.id}`,
      kind: 'rejection',
      severity: 'critical',
      title: `Rejected by CBP: ${bol}`,
      context: [reason && `${reason}.`, cutoff, 'Fix it and send it again.'].filter(Boolean).join(' '),
      filingId: f.id,
      bol,
      timestamp: ts,
      isNew: now - ts < FIVE_MIN,
      score: en.score,
      status: f.status,
      originCompany: en.company,
      originCountry: en.country,
      actions: [
        { label: 'Open',     kind: 'open',  href: `/shipments/${f.id}` },
        { label: 'AI coach', kind: 'coach' },
      ],
    });
  }

  // 2b. Rejected entries. The entry page explains each CBP error, so the card links there.
  for (const e of await loadRejectedEntries(orgId)) {
    const replacement = e.cbpState === 'ON_FILE' && e.onFileUncertain;
    const afterAcceptance = !replacement && e.cbpState === 'ON_FILE' && e.entrySummaryStatus === 'REJECTED';
    const releaseOnly = !replacement && !afterAcceptance && e.cbpState === 'ON_FILE' && e.cargoReleaseStatus === 'REJECTED';
    const ref = canonicaliseEntryNumber(e.entryNumber ?? '') || e.mbolNumber || REF_NONE;
    const ts = (e.respondedAt ?? e.updatedAt).getTime();
    items.push({
      id: `entry-rejection:${e.id}`,
      kind: 'rejection',
      severity: 'critical',
      title: replacement ? `Entry replacement rejected: ${ref}` : releaseOnly ? `Cargo release rejected: ${ref}` : `Entry rejected by CBP: ${ref}`,
      context: replacement
        ? 'CBP may have deleted the version it accepted before. Fix the entry and send it again now, or check it in ACE.'
        : afterAcceptance
        ? "CBP accepted this entry and rejected it since. You have 2 working days to respond. Open the entry for CBP's message, then send a replacement."
        : releaseOnly
        ? 'CBP has the entry summary but rejected the cargo release. Open the entry to see why, then replace it.'
        : "Open the entry to see CBP's reasons, then fix it and send it again.",
      bol: ref,
      timestamp: ts,
      isNew: now - ts < FIVE_MIN,
      score: null,
      status: 'rejected',
      originCompany: e.iorName,
      originCountry: null,
      actions: [{ label: 'Open', kind: 'open', href: `/abi-documents/${e.id}` }],
    });
  }

  // 3. UFLPA risk — surface high-severity inflight filings.
  for (const f of highRiskFilings) {
    if (!['draft', 'submitted', 'pending_cbp', 'on_hold'].includes(f.status)) continue;
    const bol = refOf(f);
    const risk = assessUflpaRisk(f as any);
    const en = enrich(f);
    items.push({
      id: `uflpa:${f.id}`,
      kind: 'uflpa',
      severity: 'high',
      title: `High UFLPA risk: ${bol}`,
      context: risk.reasons[0] ?? 'Supply-chain documentation required before clearance.',
      filingId: f.id,
      bol,
      timestamp: f.createdAt.getTime(),
      isNew: false,
      score: en.score,
      status: f.status,
      originCompany: en.company,
      originCountry: en.country,
      actions: [
        { label: 'Open',     kind: 'open',  href: `/shipments/${f.id}` },
        { label: 'AI coach', kind: 'coach' },
      ],
    });
  }

  // 4 + 5. PSC windows closing and liquidation imminent: accepted entries only.
  for (const e of liquidationSources(await loadAcceptedEntries(orgId))) {
    const liq = computeLiquidation(e.entryDate);
    const psc = liq.status === 'psc-window-open' && liq.daysUntilPscDeadline <= 14;
    const liquidating = liq.status === 'awaiting-liquidation' && liq.daysUntilLiquidation >= 0 && liq.daysUntilLiquidation <= 14;
    if (!psc && !liquidating) continue;
    items.push({
      id: `${psc ? 'psc' : 'liquidation'}:${e.id}`,
      kind: psc ? 'psc' : 'liquidation',
      severity: psc ? (liq.daysUntilPscDeadline <= 7 ? 'high' : 'medium') : 'medium',
      title: psc ? `PSC window closes in ${liq.daysUntilPscDeadline}d: ${e.ref}` : `Liquidation in ${liq.daysUntilLiquidation}d: ${e.ref}`,
      context: psc
        ? 'PSC window open. File corrections in ACE for now.'
        : 'After liquidation you have 180 days to file a protest if the duty assessment is contested.',
      bol: e.ref,
      timestamp: e.entryDate.getTime(),
      isNew: false,
      score: null,
      status: 'accepted',
      originCompany: null,
      originCountry: null,
      actions: [{ label: 'Open', kind: 'open', href: e.linkUrl }],
    });
  }


  // 6. Bulk-fix detector — 3+ recent rejections sharing the same parsed
  //    rejection-summary string indicates the importer is making one
  //    repeating mistake. Surface as a single grouped item.
  const reasonGroups = new Map<string, string[]>();
  for (const f of filings) {
    if (f.status !== 'rejected' || !f.rejectionReason) continue;
    const reason = safeRejectionSummary(f.rejectionReason);
    if (!reason) continue;
    if (!reasonGroups.has(reason)) reasonGroups.set(reason, []);
    reasonGroups.get(reason)!.push(f.id);
  }
  for (const [reason, filingIds] of reasonGroups.entries()) {
    if (filingIds.length < 3) continue;
    items.push({
      id: `bulk-fix:${Buffer.from(reason).toString('base64').slice(0, 16)}`,
      kind: 'bulk-fix',
      severity: 'high',
      title: `${filingIds.length} filings share the same rejection`,
      context: `${reason}. The same fix may work for all ${filingIds.length}.`,
      timestamp: now,
      isNew: false,
      score: null,            // bulk-fix isn't a single filing
      status: undefined,
      originCompany: null,
      originCountry: null,
      actions: [
        { label: 'View affected', kind: 'open', href: `/shipments?status=rejected` },
      ],
    });
  }

  // 7. Draft review — surface EVERY draft that doesn't already appear in
  //    the queue via a higher-priority kind (deadline / uflpa / etc.).
  //    Severity ladder: critical if data-quality score <50, high if <75,
  //    medium otherwise — so the user sees high-issue drafts near the
  //    top and tidy-ish drafts further down.
  const alreadyQueued = new Set(items.filter((i) => i.filingId).map((i) => i.filingId!));
  for (const f of filings) {
    if (f.status !== 'draft') continue;
    if (alreadyQueued.has(f.id)) continue;
    const en = enrich(f);
    const bol = refOf(f);
    const severity: ActionItem['severity'] =
      en.score < 50 ? 'critical' : en.score < 75 ? 'high' : 'medium';
    items.push({
      id: `draft:${f.id}`,
      kind: 'draft_review',
      severity,
      title: `Draft: ${bol}`,
      context:
        en.score < 50
          ? 'Many required fields are missing. Open to continue editing.'
          : en.score < 75
          ? 'In progress. A few fields still need attention before it can be sent.'
          : 'Our checks found little to fix. Look it over before you send it.',
      filingId: f.id,
      bol,
      timestamp: f.createdAt.getTime(),
      isNew: now - f.createdAt.getTime() < FIVE_MIN,
      score: en.score,
      status: f.status,
      originCompany: en.company,
      originCountry: en.country,
      actions: [
        { label: 'Open',     kind: 'open',  href: `/shipments/${f.id}` },
        { label: 'AI coach', kind: 'coach' },
      ],
    });
  }

  // Sort: critical → high → medium → low; within bucket, newest first.
  const SEV_ORDER: Record<ActionItem['severity'], number> = { critical: 0, high: 1, medium: 2, low: 3 };
  items.sort((a, b) => {
    const c = SEV_ORDER[a.severity] - SEV_ORDER[b.severity];
    if (c !== 0) return c;
    return b.timestamp - a.timestamp;
  });

  // ── Score ─────────────────────────────────────────────────────────
  // The share of sent filings that are not rejected. Drafts say nothing about CBP's answers.
  const score = sent > 0 ? Math.round(((sent - rejected) / sent) * 100) : null;

  res.json({
    score,
    stats: {
      sent,
      awaitingCbp,
      rejected,
      highRisk,
    },
    actionQueue: items,
    counts: {
      total: items.length,
      critical: items.filter((i) => i.severity === 'critical').length,
      high:     items.filter((i) => i.severity === 'high').length,
      medium:   items.filter((i) => i.severity === 'medium').length,
    },
  });
});

// ─── POST /rejection-coach (SSE) ─────────────────────────────────────
// Streams an AI explanation + numbered fix steps for a rejected filing.
// On the wire: `data: <chunk>\n\n` per token, ending with `event: done\n\n`.

const coachSchema = z.object({ filingId: z.string().uuid() });

router.post('/rejection-coach', aiReviewLimiter, async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = coachSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'filingId required' });
    return;
  }

  // Verify ownership + load the filing.
  const filing = await prisma.filing.findFirst({
    where: { id: parsed.data.filingId, orgId: req.user!.orgId },
    select: {
      id: true,
      filingType: true,
      status: true,
      masterBol: true,
      houseBol: true,
      rejectionReason: true,
      commodities: true,
      consigneeName: true,
      manufacturer: true,
      seller: true,
    },
  });
  if (!filing) {
    res.status(404).json({ error: 'Filing not found' });
    return;
  }
  if (!filing.rejectionReason) {
    res.status(400).json({ error: 'This filing has no rejection on record.' });
    return;
  }

  if (!ai.isConfigured()) {
    res.status(503).json({ error: 'AI is unavailable right now.', code: 'ai_unavailable' });
    return;
  }

  // Build the prompts. We pass the structured rejection (not the raw JSON)
  // so the model gets clean context.
  const parsedRejection = parseRejectionReason(filing.rejectionReason);
  const rejectionBlock =
    parsedRejection.errors.length > 0
      ? parsedRejection.errors
          .map((e, i) => `${i + 1}. [${e.severity}] ${e.fieldLabel}: ${e.message}${e.fix ? ` — Fix hint: ${e.fix}` : ''}`)
          .join('\n')
      : parsedRejection.fallbackRaw ?? filing.rejectionReason;

  const commoditiesSummary = (filing.commodities as any[] | null | undefined)
    ?.slice(0, 5)
    ?.map((c: any) => `${c.htsCode ?? '—'} ${c.description ?? '—'} (origin: ${c.countryOfOrigin ?? '—'})`)
    ?.join('; ');

  const userPrompt = `
A US customs filing was rejected by CBP. Help the importer understand why and what to do.

Filing context:
  • Type: ${filing.filingType}
  • Master BOL: ${filing.masterBol ?? '—'}
  • House BOL:  ${filing.houseBol ?? '—'}
  • Consignee:  ${filing.consigneeName ?? '—'}
  • Manufacturer: ${partyNames(filing.manufacturer) || '—'}
  • Commodities: ${commoditiesSummary ?? '—'}

Rejection details from CBP:
${rejectionBlock}

Your job:
1. Explain in plain English (no jargon unless you define it inline) what went wrong. Be specific about the root cause, not just the symptom.
2. Give 2-4 numbered, immediately-actionable fix steps. Be concrete: "Change X from A to B" beats "verify the value."
3. If a specific CBP regulation, 19 CFR section, or HTS rule is relevant, cite it briefly.
4. Total response: 200 words max.

Do NOT include any preamble ("Sure, I can help!"), AI disclaimer, or fluff. Start directly with the explanation.
  `.trim();

  // Set up SSE.
  res.set({
    'Content-Type':      'text/event-stream',
    'Cache-Control':     'no-cache, no-transform',
    'Connection':        'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();

  try {
    const chunks = ai.stream({
      userId: req.user!.id,
      systemPrompt:
        'You are a senior US customs compliance specialist who has spent 20 years filing ISFs and ABI entries. You write tight, no-fluff guidance that a non-expert importer can act on immediately.',
      userPrompt,
    });
    for await (const chunk of chunks) {
      // SSE: encode newlines as `data: ` continuations.
      res.write(`data: ${JSON.stringify({ delta: chunk })}\n\n`);
    }
    res.write('event: done\ndata: {}\n\n');
  } catch (err: any) {
    logger.error({ err: err.message }, '[Compliance] rejection-coach stream failed');
    res.write(`event: error\ndata: ${JSON.stringify(aiErrorEvent(err))}\n\n`);
  } finally {
    res.end();
  }
});

// ─── POST /draft-review (SSE) ────────────────────────────────────────
// AI pre-flight review for in-flight filings (draft / submitted / on_hold).
// Streams the rule-based validator's findings first, then the model's
// advisory notes, then PGA hints. Output is the same SSE shape as
// /rejection-coach so the frontend reuses one drawer.

const draftReviewSchema = z.object({ filingId: z.string().uuid() });

router.post('/draft-review', aiReviewLimiter, async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = draftReviewSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'filingId required' });
    return;
  }

  const filing = await prisma.filing.findFirst({
    where: { id: parsed.data.filingId, orgId: req.user!.orgId },
  });
  if (!filing) {
    res.status(404).json({ error: 'Filing not found' });
    return;
  }
  // Only meaningful for in-flight filings. Accepted/rejected/cancelled go
  // through the rejection-coach (or have no review value).
  const inFlight: ReadonlySet<string> = new Set(['draft', 'submitted', 'pending_cbp', 'on_hold']);
  if (!inFlight.has(filing.status)) {
    res.status(400).json({
      error: 'AI pre-flight review is only available for draft, submitted, or on-hold filings.',
    });
    return;
  }

  if (!ai.isConfigured()) {
    res.status(503).json({ error: 'AI is unavailable right now.', code: 'ai_unavailable' });
    return;
  }

  // The will-reject, warning and PGA sections are rendered from the
  // validator and the PGA hint table (see services/compliance/draftReview),
  // so the review can't contradict "Check filing". The model only writes
  // the advisory sections in between.
  const ruleResult = validateFiling(filing as any);
  const uflpaRisk = assessUflpaRisk(filing as any);
  const commodities = (filing.commodities as any[] | null | undefined) ?? [];
  const ruleSection = renderRuleCheckSection(ruleResult);
  const pgaSection = renderPgaSection(
    commodities.slice(0, 8).map((c: any) => ({ hts: c?.htsCode ?? null, description: c?.description ?? null })),
  );
  const userPrompt = buildDraftReviewPrompt(filing, ruleResult, uflpaRisk);

  res.set({
    'Content-Type':      'text/event-stream',
    'Cache-Control':     'no-cache, no-transform',
    'Connection':        'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();

  try {
    const chunks = ai.stream({
      userId: req.user!.id,
      systemPrompt:
        'You are a senior US customs compliance specialist who has spent 20 years filing ISFs and ABI entries. You read draft filings like a CBP officer would — looking for the patterns that get filings rejected or delayed. Your guidance is tight, no-fluff, and immediately actionable.',
      userPrompt,
      maxTokens: 3000,  // bump above default — pre-flight reviews are longer
    });
    const send = (delta: string) => { if (delta) res.write(`data: ${JSON.stringify({ delta })}\n\n`); };
    send(ruleSection);
    const humanizer = createLineHumanizer({ skipLabels: ruleCheckLabels(ruleResult) });
    for await (const chunk of chunks) send(humanizer.push(chunk));
    send(humanizer.flush());
    if (pgaSection) send(`\n\n${pgaSection}`);
    res.write('event: done\ndata: {}\n\n');
  } catch (err: any) {
    logger.error({ err: err.message, filingId: filing.id }, '[Compliance] draft-review stream failed');
    res.write(`event: error\ndata: ${JSON.stringify(aiErrorEvent(err))}\n\n`);
  } finally {
    res.end();
  }
});

// ─── Classification tab endpoints ────────────────────────────────────

// POST /classify-hts — HTS suggestions from a product description, from the
// native classifier (services/htsClassifier); every plan, for now (2026-10-21).
router.post('/classify-hts', classifyLimiter, classifyHandler);

// GET /add-cvd-lookup?q=...  — seed-data lookup of active Commerce orders.
const addCvdQuery = z.object({ q: z.string().min(1).max(100) });

router.get('/add-cvd-lookup', async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = addCvdQuery.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: 'Query parameter `q` required (HTS, country, or text)' });
    return;
  }
  const orders = await lookupAddCvd(parsed.data.q);
  res.json({
    query: parsed.data.q,
    matched: orders.length > 0,
    orders,
    source: getAddCvdMeta(),
  });
});

// GET /fta-preference?country=XX — programs that include the country
// (step 1 of eligibility; rules-of-origin is on the importer).
const ftaQuery = z.object({ country: z.string().min(2).max(2) });

router.get('/fta-preference', (req: AuthRequest, res: Response): void => {
  const parsed = ftaQuery.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: 'Query parameter `country` required (ISO-2 code)' });
    return;
  }
  const programs = lookupFtaForCountry(parsed.data.country);
  res.json({
    country: parsed.data.country.toUpperCase(),
    matched: programs.length > 0,
    programs,
    source: getFtaMeta(),
  });
});

// ─── GET /filings/:id/score-history ──────────────────────────────────
// Score trajectory for a single filing, derived from FilingStatusHistory.
// We map each status transition to a status-band score so the user can
// see how the filing went draft → rejected → amended over time. The
// validation-driven nuance ("100 - 8·critical − 2·warning") isn't captured
// historically because we don't store snapshots of the filing data at
// each status; that's a future enhancement.

function statusBandScore(status: string): number {
  switch (status) {
    case 'draft':      return 70;
    case 'submitted':  return 85;
    case 'on_hold':    return 70;
    case 'rejected':   return REJECTED_MAX;
    case 'accepted':   return 100;
    case 'amended':    return 95;
    case 'cancelled':  return 50;
    default:           return 60;
  }
}

router.get('/filings/:id/score-history', async (req: AuthRequest, res: Response): Promise<void> => {
  const rawId = req.params.id;
  const filingId = typeof rawId === 'string' ? rawId : '';
  if (!filingId || !/^[0-9a-f-]{36}$/i.test(filingId)) {
    res.status(400).json({ error: 'Invalid filing id' });
    return;
  }

  // Org scope: confirm the filing belongs to the requesting user's org.
  const filing = await prisma.filing.findFirst({
    where: { id: filingId, orgId: req.user!.orgId },
    select: { id: true, status: true, createdAt: true },
  });
  if (!filing) {
    res.status(404).json({ error: 'Filing not found' });
    return;
  }

  // Prefer true score snapshots (validation-driven) when present.
  // Fall back to status-band derivation for filings that pre-date the
  // snapshot feature so legacy filings still render a useful trajectory.
  // Rejected snapshots stored before the cap could read 100.
  const snapshots = await prisma.filingScoreSnapshot.findMany({
    where: { filingId },
    orderBy: { createdAt: 'asc' },
    select: {
      score: true, status: true, triggerEvent: true,
      criticalCount: true, warningCount: true, infoCount: true,
      createdAt: true,
    },
  });

  if (snapshots.length > 0) {
    const points = snapshots.map((s) => ({
      at:           s.createdAt.toISOString(),
      status:       s.status,
      score:        s.status === 'rejected' ? Math.min(REJECTED_MAX, s.score) : s.score,
      message:      null as string | null,
      triggerEvent: s.triggerEvent,
      breakdown:    { critical: s.criticalCount, warning: s.warningCount, info: s.infoCount },
    }));
    res.json({
      filingId,
      currentScore:   points[points.length - 1]!.score,
      currentStatus:  filing.status,
      points,
      source:         'snapshots',
      note:           'Each score is what our checks found at that point. A rejection by CBP caps it at 25.',
    });
    return;
  }

  // Legacy derivation path.
  const history = await prisma.filingStatusHistory.findMany({
    where: { filingId },
    orderBy: { createdAt: 'asc' },
    select: { status: true, message: true, createdAt: true },
  });

  // Always seed with the filing's creation as the first point so the line
  // starts at "draft" even if no status row was written on creation.
  const seeded = history.length > 0 && history[0]!.createdAt.getTime() <= filing.createdAt.getTime() + 1000
    ? history
    : [{ status: 'draft', message: null as string | null, createdAt: filing.createdAt }, ...history];

  const points = seeded.map((h) => ({
    at:      h.createdAt.toISOString(),
    status:  h.status,
    score:   statusBandScore(h.status),
    message: h.message,
  }));

  // Also append a "now" point at the current status so the line ends at
  // today's value (the action queue donut).
  const last = points[points.length - 1];
  const nowScore = statusBandScore(filing.status);
  if (!last || last.status !== filing.status || nowScore !== last.score) {
    points.push({
      at:      new Date().toISOString(),
      status:  filing.status,
      score:   nowScore,
      message: null,
    });
  }

  res.json({
    filingId,
    currentScore:   nowScore,
    currentStatus:  filing.status,
    points,
    source:         'status-bands',
    note: 'Older filings show a score based on status only.',
  });
});

// ─── GET /health-narrative ───────────────────────────────────────────
// One-sentence AI summary of the org's current compliance state. Used at
// the top of the Compliance Center as a "morning brief" — lead with the
// most urgent thing the user should know about. Cached per-org for 5min
// to keep AI spend bounded; falls back to a rule-based line when AI is
// disabled.

interface NarrativeSignals {
  drafts:           number;
  rejected:         number;
  uflpaHigh:        number;
  uflpaElevated:    number;
  pscClosingSoon:   number;
  liquidatingSoon:  number;
  awaitingCbp:      number;
  entriesRejected:  number;
}

const narrativeCache = new Map<string, { narrative: string; model: string | null; signals: NarrativeSignals; generatedAt: number }>();
const NARRATIVE_TTL_MS = 5 * 60_000;

function ruleBasedNarrative(s: NarrativeSignals): string {
  // Severity-ordered fallback so we still ship a useful line when AI is off.
  if (s.rejected + s.entriesRejected > 0) {
    const parts = [
      s.rejected > 0 && `${s.rejected} filing${s.rejected === 1 ? '' : 's'}`,
      s.entriesRejected > 0 && `${s.entriesRejected} entr${s.entriesRejected === 1 ? 'y' : 'ies'}`,
    ].filter(Boolean).join(' and ');
    return `${parts} rejected by CBP. They are listed below to correct.`;
  }
  if (s.uflpaHigh > 0) {
    return `${s.uflpaHigh} high-risk UFLPA filing${s.uflpaHigh === 1 ? '' : 's'} needs evidence of origin before clearance.`;
  }
  if (s.pscClosingSoon > 0) {
    return `${s.pscClosingSoon} PSC deadline${s.pscClosingSoon === 1 ? '' : 's'} closing within 14 days. File corrections in ACE for now.`;
  }
  if (s.drafts > 0) {
    return `${s.drafts} draft${s.drafts === 1 ? '' : 's'} waiting on you. Check each one before you send it.`;
  }
  if (s.uflpaElevated > 0) {
    return `${s.uflpaElevated} filing${s.uflpaElevated === 1 ? '' : 's'} flagged as elevated UFLPA risk. Worth a review.`;
  }
  if (s.liquidatingSoon > 0) {
    return `${s.liquidatingSoon} entr${s.liquidatingSoon === 1 ? 'y is' : 'ies are'} liquidating within 14 days. Confirm duties are paid.`;
  }
  if (s.awaitingCbp > 0) {
    return `${s.awaitingCbp} filing${s.awaitingCbp === 1 ? '' : 's'} sent and awaiting an answer from CBP. Nothing else needs you right now.`;
  }
  return 'Nothing open: no rejections, no UFLPA flags, no deadlines closing this week.';
}

router.get('/health-narrative', async (req: AuthRequest, res: Response): Promise<void> => {
  const orgId = req.user!.orgId;
  const userId = req.user!.id;

  const now = Date.now();

  // The same filings the queue below reads, so the numbers match.
  const filings = await prisma.filing.findMany({
    where: recentOrRejected(orgId),
    select: {
      id: true,
      filingType: true,
      status: true,
      submittedAt: true,
      acceptedAt: true,
      masterBol: true,
      houseBol: true,
      manufacturer: true,
      seller: true,
      shipToParty: true,
      buyer: true,
      consigneeAddress: true,
      commodities: true,
    },
  });

  const { drafts, rejected, awaitingCbp } = countStatuses(filings);
  let uflpaHigh = 0, uflpaElevated = 0;
  let pscClosingSoon = 0, liquidatingSoon = 0;
  for (const f of filings) {
    const risk = assessUflpaRisk(f as any);
    if (risk.severity === 'high') uflpaHigh++;
    else if (risk.severity === 'elevated') uflpaElevated++;
  }
  for (const e of liquidationSources(await loadAcceptedEntries(orgId))) {
    const liq = computeLiquidation(e.entryDate);
    if (liq.daysUntilPscDeadline >= 0 && liq.daysUntilPscDeadline <= 14) pscClosingSoon++;
    if (liq.daysUntilLiquidation >= 0 && liq.daysUntilLiquidation <= 14) liquidatingSoon++;
  }

  const signals: NarrativeSignals = {
    drafts, rejected, uflpaHigh, uflpaElevated, pscClosingSoon, liquidatingSoon, awaitingCbp,
    entriesRejected: (await loadRejectedEntries(orgId)).length,
  };

  // Cached to bound AI spend, but never past a change in the numbers.
  const cached = narrativeCache.get(orgId);
  if (cached && now - cached.generatedAt < NARRATIVE_TTL_MS && JSON.stringify(cached.signals) === JSON.stringify(signals)) {
    res.json({ ...cached, generatedAt: new Date(cached.generatedAt).toISOString(), cached: true });
    return;
  }

  // Try AI; fall back to rule-based on any failure or when disabled.
  let narrative = ruleBasedNarrative(signals);
  let model: string | null = null;
  const aiStatus = ai.getStatus(userId);
  if (aiStatus.enabled) {
    try {
      const completion = await ai.complete({
        userId,
        systemPrompt:
          'You are a calm, senior US customs-broker assistant. Given today\'s compliance signals, write EXACTLY ONE sentence (≤ 140 characters) summarising the importer\'s state. Lead with the most urgent thing. Plain English, no jargon, no emojis, no markdown. If nothing is urgent, say so honestly. Never invent numbers — use only the signals provided.',
        userPrompt:
          `Signals (all integers):\n` +
          `- drafts awaiting submission: ${drafts}\n` +
          `- ISF filings rejected by CBP: ${rejected}\n` +
          `- entries rejected by CBP: ${signals.entriesRejected}\n` +
          `- UFLPA high-risk filings: ${uflpaHigh}\n` +
          `- UFLPA elevated filings: ${uflpaElevated}\n` +
          `- accepted entries with PSC window closing in ≤14 days (corrections are filed in ACE, not in this app): ${pscClosingSoon}\n` +
          `- accepted entries liquidating in ≤14 days: ${liquidatingSoon}\n` +
          `- submitted filings awaiting CBP response: ${awaitingCbp}\n\n` +
          `Write the one-sentence summary now.`,
        temperature: 0.3,
        maxTokens: 80,
      });
      const cleaned = completion.trim().replace(/^["']|["']$/g, '').replace(/\s+/g, ' ');
      // 14 is the day window the prompt itself names.
      const known = new Set([14, ...Object.values(signals)]);
      const honest = (cleaned.match(/\d+/g) ?? []).every((d) => known.has(Number(d)));
      if (cleaned && cleaned.length <= 200 && honest) {
        narrative = cleaned;
        model = aiStatus.model ?? null;
      }
    } catch (err) {
      logger.warn({ err, orgId }, '[health-narrative] AI generation failed, using rule-based fallback');
    }
  }

  narrativeCache.set(orgId, { narrative, model, signals, generatedAt: now });
  res.json({
    narrative,
    model,
    signals,
    generatedAt: new Date(now).toISOString(),
    cached: false,
  });
});

// ─── Admin: ADD/CVD candidate review ─────────────────────────────────
// The AD/CVD order table is shared by every org, so only platform admins
// may change it (testing week BUG-001). Federal Register sync writes
// pending candidates; admins inspect, fill
// in case # + HTS prefixes, then promote to active (or dismiss).

router.post('/admin/add-cvd/sync', requirePlatformAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  const result = await syncFromFederalRegister();
  await recordDone({ ...actorOf(req), via: 'STAFF' }, { action: 'add_cvd.synced', entityType: 'add_cvd_order', entityId: null });
  invalidateAddCvdCache();
  res.json(result);
});

router.get('/admin/add-cvd/pending', requirePlatformAdmin, async (_req: AuthRequest, res: Response): Promise<void> => {
  const rows = await prisma.addCvdOrder.findMany({
    where:   { status: 'pending' },
    orderBy: { sourceDate: 'desc' },
  });
  res.json({ count: rows.length, candidates: rows });
});

const promoteSchema = z.object({
  case:        z.string().min(1).max(50),
  htsPrefixes: z.array(z.string().min(1).max(20)).max(20).optional(),
  note:        z.string().max(500).optional(),
});

router.post('/admin/add-cvd/pending/:id/approve', requirePlatformAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  const id = typeof req.params.id === 'string' ? req.params.id : '';
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    res.status(400).json({ error: 'Invalid id' });
    return;
  }
  const parsed = promoteSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'case is required (string)', details: parsed.error.flatten() });
    return;
  }
  const updated = await prisma.$transaction(async (tx) => {
    const after = await tx.addCvdOrder.update({
      where: { id },
      data: {
        status:      'active',
        case:        parsed.data.case,
        htsPrefixes: parsed.data.htsPrefixes ?? [],
        ...(parsed.data.note !== undefined ? { note: parsed.data.note } : {}),
      },
    });
    await record(tx, { ...actorOf(req), via: 'STAFF' }, { action: 'add_cvd.approved', entityType: 'add_cvd_order', entityId: id, details: { case: after.case, htsPrefixes: after.htsPrefixes } });
    return after;
  });
  invalidateAddCvdCache();
  res.json(updated);
});

router.post('/admin/add-cvd/pending/:id/dismiss', requirePlatformAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  const id = typeof req.params.id === 'string' ? req.params.id : '';
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    res.status(400).json({ error: 'Invalid id' });
    return;
  }
  const updated = await prisma.$transaction(async (tx) => {
    const after = await tx.addCvdOrder.update({ where: { id }, data: { status: 'dismissed' } });
    await record(tx, { ...actorOf(req), via: 'STAFF' }, { action: 'add_cvd.dismissed', entityType: 'add_cvd_order', entityId: id });
    return after;
  });
  res.json(updated);
});

export default router;
