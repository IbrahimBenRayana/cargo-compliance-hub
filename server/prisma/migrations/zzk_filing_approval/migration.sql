-- Approval before a filing goes to CBP (docs/specs/filing-approval.md). Off
-- for every organization. Only adds, so the version before it keeps working.
SET LOCAL lock_timeout = '5s';

ALTER TABLE "organizations"
  ADD COLUMN "approval_scope" VARCHAR(8) NOT NULL DEFAULT 'OFF' CHECK ("approval_scope" IN ('OFF', 'ENTRIES', 'ALL')),
  ADD COLUMN "emergency_send" BOOLEAN NOT NULL DEFAULT false;
-- What was asked for or approved before the last change of the scope does not count.
ALTER TABLE "organizations" ADD COLUMN "approval_scope_since" TIMESTAMPTZ;
ALTER TABLE "cbp_transmissions" ADD COLUMN "approval_id" UUID;

CREATE TABLE "filing_approvers" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "org_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "is_licence_holder" BOOLEAN NOT NULL DEFAULT false,
  "licence_number" VARCHAR(20),
  "named_by" UUID,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "ended_at" TIMESTAMPTZ,
  "ended_reason" VARCHAR(200),
  CONSTRAINT "filing_approvers_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "filing_approvers_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "filing_approvers_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "filing_approvers_one_live" ON "filing_approvers"("org_id", "user_id") WHERE "ended_at" IS NULL;
CREATE INDEX "filing_approvers_org_id_ended_at_idx" ON "filing_approvers"("org_id", "ended_at");

CREATE TABLE "filing_approvals" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "org_id" UUID NOT NULL,
  "entity_type" VARCHAR(32) NOT NULL,
  "entity_id" UUID NOT NULL,
  "action" VARCHAR(8) NOT NULL CHECK ("action" IN ('SEND', 'CORRECT', 'CANCEL', 'RELEASE', 'EVENT')),
  "kind" VARCHAR(10) NOT NULL CHECK ("kind" IN ('REQUESTED', 'OWN_SEND', 'EMERGENCY')),
  "status" VARCHAR(10) NOT NULL CHECK ("status" IN ('REQUESTED', 'APPROVED', 'USED', 'RETURNED', 'CANCELLED')),
  "content_hash" VARCHAR(64) NOT NULL,
  "content" JSONB NOT NULL,
  "warnings" JSONB NOT NULL DEFAULT '[]',
  "requested_by" UUID,
  "requested_by_name" VARCHAR(200) NOT NULL,
  "requested_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "decided_by" UUID,
  "decided_by_name" VARCHAR(200),
  "decided_at" TIMESTAMPTZ,
  "approver_id" UUID,
  "note" TEXT,
  "duplicate_reason" TEXT,
  "reviewed_by" UUID,
  "reviewed_by_name" VARCHAR(200),
  "reviewed_at" TIMESTAMPTZ,
  "ended_why" VARCHAR(300),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "filing_approvals_pkey" PRIMARY KEY ("id"),
  -- Nothing is approved without the right it was approved under, and no emergency goes without a reason.
  CONSTRAINT "filing_approvals_approved_by" CHECK ("status" <> 'APPROVED' OR ("approver_id" IS NOT NULL AND "decided_at" IS NOT NULL)),
  CONSTRAINT "filing_approvals_emergency_reason" CHECK ("kind" <> 'EMERGENCY' OR ("status" = 'USED' AND length(trim(COALESCE("note", ''))) > 0)),
  CONSTRAINT "filing_approvals_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "filing_approvals_one_live" ON "filing_approvals"("entity_type", "entity_id", "action") WHERE "status" IN ('REQUESTED', 'APPROVED');
CREATE INDEX "filing_approvals_entity_type_entity_id_idx" ON "filing_approvals"("entity_type", "entity_id");
CREATE INDEX "filing_approvals_org_id_status_idx" ON "filing_approvals"("org_id", "status");
