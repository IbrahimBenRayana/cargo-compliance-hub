-- What a broker looked at, and found, when it checked whether a client is a
-- U.S. importer of record (19 CFR 111.29(a)(2)). One row per check: a later
-- check is a new row. Its files are documents, linked as 'importer_check'.
SET LOCAL lock_timeout = '5s';

CREATE TABLE "client_importer_checks" (
  "id" UUID NOT NULL,
  "org_id" UUID NOT NULL,
  "client_id" UUID NOT NULL,
  "checked_on" DATE NOT NULL,
  "checked_by" VARCHAR(255) NOT NULL,
  "result" VARCHAR(10) NOT NULL,
  "basis" VARCHAR(10),
  "records" VARCHAR(12)[] NOT NULL,
  "other_records" VARCHAR(500),
  "note" VARCHAR(2000),
  "next_check_on" DATE,
  "version" INTEGER NOT NULL DEFAULT 1,
  "last_editor" VARCHAR(36),
  -- Added by mistake: hidden from everyone, and kept.
  "deleted_at" TIMESTAMPTZ,
  "created_by" UUID,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "client_importer_checks_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "client_importer_checks_result_check" CHECK (
    ("result" = 'QUALIFIES' AND "basis" IS NOT NULL AND "basis" IN ('INDIVIDUAL', 'OWNERSHIP', 'PROPERTY') AND cardinality("records") > 0)
    OR ("result" = 'NOT_PROVEN' AND "basis" IS NULL)
  ),
  CONSTRAINT "client_importer_checks_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "client_importer_checks_client_id_org_id_fkey" FOREIGN KEY ("client_id", "org_id") REFERENCES "clients"("id", "org_id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "client_importer_checks_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "client_importer_checks_client_id_idx" ON "client_importer_checks"("client_id");
CREATE INDEX "client_importer_checks_org_id_idx" ON "client_importer_checks"("org_id");
