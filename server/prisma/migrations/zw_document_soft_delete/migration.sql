-- A deleted document is hidden; its file is kept.
SET LOCAL lock_timeout = '5s';

ALTER TABLE "filing_documents" ADD COLUMN "deleted_at" TIMESTAMPTZ, ADD COLUMN "deleted_by" UUID;
