-- Documents of a filing that was sent are marked as replaced, never taken away (docs/specs/filing-documents.md).
-- Only adds columns, so the version before it keeps working.
SET LOCAL lock_timeout = '5s';

ALTER TABLE "documents"
  ADD COLUMN "replaced_at" TIMESTAMPTZ,
  ADD COLUMN "replaced_by" UUID,
  ADD COLUMN "replaced_reason" VARCHAR(500),
  ADD COLUMN "checked_at" TIMESTAMPTZ;
