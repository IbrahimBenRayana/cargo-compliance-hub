-- A cargo release filed before its entry summary (docs/specs/release-first.md).
-- An entry filed together with its release has no row here. Only adds a table,
-- so the version before it keeps working.
SET LOCAL lock_timeout = '5s';

CREATE TABLE "cargo_releases" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "org_id" UUID NOT NULL,
  "abi_document_id" UUID NOT NULL,
  "entry_number" VARCHAR(50) NOT NULL,
  "status" VARCHAR(12) NOT NULL DEFAULT 'NOT_SENT' CHECK ("status" IN ('NOT_SENT', 'SENT', 'ACCEPTED', 'REJECTED', 'CANCELLED')),
  "cbp_state" VARCHAR(12) NOT NULL DEFAULT 'NOT_ON_FILE' CHECK ("cbp_state" IN ('NOT_ON_FILE', 'ON_FILE', 'CANCELLED')),
  "pending_action" VARCHAR(8),
  "last_transmission_id" UUID,
  "accepted_version" JSONB,
  "last_error" TEXT,
  "accepted_at" TIMESTAMPTZ,
  "given_up_at" TIMESTAMPTZ,
  "release_date" VARCHAR(8),
  "summary_due" VARCHAR(8),
  "reminded_due" VARCHAR(8),
  "reminded_left" INTEGER,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "cargo_releases_pkey" PRIMARY KEY ("id"),
  -- The one rule that must never break: a due date stands on a release date.
  CONSTRAINT "cargo_releases_due_needs_release" CHECK (("release_date" IS NULL) = ("summary_due" IS NULL)),
  CONSTRAINT "cargo_releases_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "cargo_releases_abi_document_id_fkey" FOREIGN KEY ("abi_document_id") REFERENCES "abi_documents"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "cargo_releases_abi_document_id_key" ON "cargo_releases"("abi_document_id");
CREATE INDEX "cargo_releases_entry_number_idx" ON "cargo_releases"("entry_number");
CREATE INDEX "cargo_releases_org_id_summary_due_idx" ON "cargo_releases"("org_id", "summary_due");
