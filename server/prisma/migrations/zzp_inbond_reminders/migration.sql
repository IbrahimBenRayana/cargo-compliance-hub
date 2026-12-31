-- The last deadline reminder of an in-bond (docs/specs/native-inbond.md, P2-1).
-- Only adds columns, so the version before it keeps working.
SET LOCAL lock_timeout = '5s';

ALTER TABLE "inbond_filings"
  ADD COLUMN "reminded_for" VARCHAR(20),
  ADD COLUMN "reminded_left" INTEGER;
