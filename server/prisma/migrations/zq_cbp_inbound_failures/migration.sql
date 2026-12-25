-- A CBP message we stored but could not handle: how often it failed, when it is tried again, and when our staff were told.
ALTER TABLE "cbp_inbound_messages"
  ADD COLUMN "failed_attempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "retry_at" TIMESTAMPTZ,
  ADD COLUMN "staff_alerted_at" TIMESTAMPTZ;
