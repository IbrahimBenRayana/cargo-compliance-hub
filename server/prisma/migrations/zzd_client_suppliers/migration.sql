-- Who makes a client's goods. The manufacturer ID is what the broker typed;
-- the suggested one is worked out each time and not kept.
SET LOCAL lock_timeout = '5s';

CREATE TABLE "client_suppliers" (
  "id" UUID NOT NULL,
  "org_id" UUID NOT NULL,
  "client_id" UUID NOT NULL,
  "name" VARCHAR(255) NOT NULL,
  "address" VARCHAR(255),
  "city" VARCHAR(100),
  "state" VARCHAR(50),
  "postal_code" VARCHAR(20),
  "country" VARCHAR(2) NOT NULL,
  "mid" VARCHAR(15),
  "version" INTEGER NOT NULL DEFAULT 1,
  "last_editor" VARCHAR(36),
  -- Taken off the list: hidden from everyone, and kept.
  "deleted_at" TIMESTAMPTZ,
  "created_by" UUID,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "client_suppliers_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "client_suppliers_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "client_suppliers_client_id_org_id_fkey" FOREIGN KEY ("client_id", "org_id") REFERENCES "clients"("id", "org_id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "client_suppliers_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "client_suppliers_client_id_idx" ON "client_suppliers"("client_id");
CREATE INDEX "client_suppliers_org_id_idx" ON "client_suppliers"("org_id");
