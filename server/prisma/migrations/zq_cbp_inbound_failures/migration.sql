-- A CBP message we stored but could not handle: when it was last tried, since when it has been failing, and when our staff were told.
ALTER TABLE "cbp_inbound_messages"
  ADD COLUMN "tried_at" TIMESTAMPTZ,
  ADD COLUMN "failing_since" TIMESTAMPTZ,
  ADD COLUMN "staff_alerted_at" TIMESTAMPTZ;
