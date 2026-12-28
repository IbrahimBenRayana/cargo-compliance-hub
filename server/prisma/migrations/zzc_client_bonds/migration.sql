-- A client's customs bonds. A continuous one renews by itself and lasts until
-- it is terminated, so there is no expiry date. Its files are documents,
-- linked as 'bond'.
SET LOCAL lock_timeout = '5s';

CREATE TABLE "client_bonds" (
  "id" UUID NOT NULL,
  "org_id" UUID NOT NULL,
  "client_id" UUID NOT NULL,
  -- The importer number it covers. Null: that number was taken off the client.
  "number_id" UUID,
  "type" VARCHAR(10) NOT NULL,
  "activity" VARCHAR(2) NOT NULL,
  "surety_code" VARCHAR(3) NOT NULL,
  "bond_number" VARCHAR(35),
  -- Whole dollars.
  "amount" INTEGER NOT NULL,
  "effective_on" DATE NOT NULL,
  -- The last day a continuous one can be used.
  "terminated_on" DATE,
  "used_for" VARCHAR(255),
  "version" INTEGER NOT NULL DEFAULT 1,
  "last_editor" VARCHAR(36),
  -- Added by mistake: hidden from everyone, and kept.
  "deleted_at" TIMESTAMPTZ,
  "created_by" UUID,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "client_bonds_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "client_bonds_type_check" CHECK ("type" = 'CONTINUOUS' OR ("type" = 'SINGLE' AND "terminated_on" IS NULL)),
  CONSTRAINT "client_bonds_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "client_bonds_client_id_org_id_fkey" FOREIGN KEY ("client_id", "org_id") REFERENCES "clients"("id", "org_id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "client_bonds_number_id_fkey" FOREIGN KEY ("number_id") REFERENCES "client_importer_numbers"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "client_bonds_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "client_bonds_client_id_idx" ON "client_bonds"("client_id");
CREATE INDEX "client_bonds_org_id_idx" ON "client_bonds"("org_id");
CREATE INDEX "client_bonds_number_id_idx" ON "client_bonds"("number_id");
