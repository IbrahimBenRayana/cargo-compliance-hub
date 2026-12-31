-- Permission to use another party's bond on an in-bond, one per bonded carrier
-- (docs/specs/native-inbond.md, P2-3). Whether it is valid is worked out from
-- its dates and never stored. Its files are documents, linked as
-- 'bond_permission'. Only adds a table.
SET LOCAL lock_timeout = '5s';

CREATE TABLE "inbond_bond_permissions" (
  "id" UUID NOT NULL,
  "org_id" UUID NOT NULL,
  -- The bonded carrier's number, letters and digits only.
  "carrier_key" VARCHAR(12) NOT NULL,
  -- The company's own bond: no permission needed.
  "own" BOOLEAN NOT NULL,
  "given_by" VARCHAR(255),
  "given_on" DATE,
  "expires_on" DATE,
  "version" INTEGER NOT NULL DEFAULT 1,
  "last_editor" VARCHAR(36),
  -- Added by mistake: hidden from everyone, and kept.
  "deleted_at" TIMESTAMPTZ,
  "created_by" UUID,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "inbond_bond_permissions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "inbond_bond_permissions_given_check" CHECK ("own" OR ("given_by" IS NOT NULL AND "given_on" IS NOT NULL)),
  CONSTRAINT "inbond_bond_permissions_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "inbond_bond_permissions_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "inbond_bond_permissions_org_id_idx" ON "inbond_bond_permissions"("org_id");
CREATE UNIQUE INDEX "inbond_bond_permissions_one_live" ON "inbond_bond_permissions"("org_id", "carrier_key") WHERE "deleted_at" IS NULL;
