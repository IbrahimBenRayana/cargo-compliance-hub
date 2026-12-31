/**
 * Centralised cron schedules + polling thresholds for background jobs.
 *
 * Why this module exists: cadence values were previously scattered as inline
 * literals across backgroundJobs.ts (six different cron strings) and a few
 * route helpers. Operators tuning a window or auditing what runs when had
 * to grep the codebase to find them. Grouping them here makes the schedule
 * a single legible table.
 *
 * All cron expressions are UTC-anchored — the consumer must pass
 * `{ timezone: 'UTC' }` to node-cron, otherwise host TZ leaks in.
 */

/** node-cron expression strings — keep grouped so the schedule reads as a table. */
export const CRON = {
  /** Every 5 minutes — poll CC for CBP responses on submitted filings. */
  STATUS_POLL: '*/5 * * * *',
  /** Hourly at :30 — deadline-alert sweep. */
  DEADLINE_ALERTS: '30 * * * *',
  /** Every 6 hours — flag stale filings the user hasn't touched. */
  STALE_CHECK: '0 */6 * * *',
  /** Every 30 seconds — drain queued email deliveries. */
  EMAIL_DELIVERY_DRAIN: '*/30 * * * * *',
  /** Daily at 04:00 UTC — sync ADD/CVD candidates from Federal Register. */
  ADD_CVD_SYNC: '0 4 * * *',
  /** Every 5 minutes — reap ABI documents stuck in SENDING > 15 min. */
  ABI_REAPER: '*/5 * * * *',
  /** Every 5 minutes at :03 offset: fail document extractions stuck reading, delete expired unapplied ones. */
  DOC_EXTRACTION_SWEEP: '3-58/5 * * * *',
  /** Every 5 minutes at :04 offset: keep the checksum of new uploads and note missing files. */
  DOCUMENT_FILE_CHECK: '4-59/5 * * * *',
  /** Every 5 min at :02 offset — sweep SENT ABI documents for CBP responses.
   *  Offset from STATUS_POLL so the two CC sweeps don't burst together. */
  ABI_STATUS_POLL: '2-57/5 * * * *',
  /** Every minute: pull CBP responses off the MQ queue (store, ack, dispatch). */
  CBP_INBOUND: '* * * * *',
  /** Every minute: settle sends to CBP that were interrupted by a crash or restart. */
  CBP_STUCK_SENDS: '* * * * *',
  /** Every minute: alert on sends CBP hasn't answered or may not have received (BUG-022). */
  CBP_NO_ANSWER: '* * * * *',
  /** Daily at 12:00 UTC, morning in the U.S.: powers of attorney that end soon. */
  POWER_REMINDERS: '0 12 * * *',
  /** Sundays at 06:30 UTC: FDA's import refusals, which FDA publishes weekly. */
  FDA_REFUSALS: '30 6 * * 0',
  HISTORY_SEAL: '*/10 * * * *',
  HISTORY_CHECK: '20 5 * * *',
  /** Some of the stored files each night, so that all are read again within a month. */
  DOCUMENT_CHECK_AGAIN: '40 5 * * *',
  /** Daily at 12:05 UTC, morning in the U.S.: entry summaries due after a release. */
  SUMMARY_REMINDERS: '5 12 * * *',
  /** Daily at 12:10 UTC, morning in the U.S.: in-bond arrivals, exports and reports to CBP that are due. */
  INBOND_REMINDERS: '10 12 * * *',
  /** Hourly at :15 — retry per-shipment charges that failed (delinquent orgs). */
  CHARGE_RETRY: '15 * * * *',
  /** Every 10 minutes — retry failed marketing-lead notifications. */
  LEAD_NOTIFY_RETRY: '*/10 * * * *',
} as const;

/**
 * Reaper threshold for ABI documents stuck in SENDING. Comfortably larger
 * than any legitimate CC round-trip (typical 2-3 s, p99 well under a minute).
 */
export const ABI_SENDING_TIMEOUT_MS = 15 * 60 * 1000;

/** CC poll-for-completion cadence used by abiDocuments + manifestQuery. */
export const CC_POLL_INTERVAL_MS = 3000;

/**
 * ABI status sweep bounds. Documents older than the age cap stay resolvable
 * via the manual /poll route but drop out of the automatic sweep so an
 * unmatchable document can't occupy the batch forever.
 */
export const ABI_STATUS_POLL_MAX_AGE_MS = 60 * 24 * 60 * 60 * 1000; // 60 days
export const ABI_STATUS_POLL_BATCH = 50;
export const ABI_STATUS_POLL_CONCURRENCY = 3;
