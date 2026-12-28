-- Powers of attorney a broker holds for its clients. Whether one is valid is
-- worked out from its dates and never stored. Its files are documents, linked
-- as 'power_of_attorney'.
SET LOCAL lock_timeout = '5s';

CREATE TABLE "client_powers_of_attorney" (
  "id" UUID NOT NULL,
  "org_id" UUID NOT NULL,
  "client_id" UUID NOT NULL,
  "kind" VARCHAR(10) NOT NULL,
  "scope" VARCHAR(500),
  "signer_name" VARCHAR(255) NOT NULL,
  "signer_title" VARCHAR(255),
  "signed_on" DATE NOT NULL,
  "expires_on" DATE,
  "revoked_on" DATE,
  "revoked_note" VARCHAR(500),
  -- The last reminder sent: for which last day, and how many days before it.
  "reminded_for" DATE,
  "reminded_days" INTEGER,
  "version" INTEGER NOT NULL DEFAULT 1,
  "last_editor" VARCHAR(36),
  -- Added by mistake: hidden from everyone, and kept.
  "deleted_at" TIMESTAMPTZ,
  "created_by" UUID,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "client_powers_of_attorney_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "client_powers_of_attorney_kind_check" CHECK ("kind" IN ('GENERAL', 'LIMITED')),
  CONSTRAINT "client_powers_of_attorney_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "client_powers_of_attorney_client_id_org_id_fkey" FOREIGN KEY ("client_id", "org_id") REFERENCES "clients"("id", "org_id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "client_powers_of_attorney_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "client_powers_of_attorney_client_id_idx" ON "client_powers_of_attorney"("client_id");
CREATE INDEX "client_powers_of_attorney_org_id_idx" ON "client_powers_of_attorney"("org_id");
