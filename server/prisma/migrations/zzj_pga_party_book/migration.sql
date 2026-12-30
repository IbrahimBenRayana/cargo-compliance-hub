-- What an organization reuses on agency (PGA) data: the firms it names and
-- the products it has described before (docs/specs/fda-pga.md, New tables).
SET LOCAL lock_timeout = '5s';

CREATE TABLE "pga_parties" (
  "id" UUID NOT NULL,
  "org_id" UUID NOT NULL,
  "name" VARCHAR(100) NOT NULL,
  "address1" VARCHAR(90),
  "address2" VARCHAR(100),
  "apt_suite" VARCHAR(5),
  "city" VARCHAR(80),
  "state_province" VARCHAR(3),
  "country" VARCHAR(2) NOT NULL,
  "zip" VARCHAR(9),
  -- [{ type, value }], one of each type.
  "identifiers" JSONB NOT NULL DEFAULT '[]',
  "contact_name" VARCHAR(90),
  "contact_phone" VARCHAR(15),
  "contact_email" VARCHAR(100),
  "version" INTEGER NOT NULL DEFAULT 1,
  "last_editor" VARCHAR(36),
  -- Taken off the list: hidden, and kept.
  "deleted_at" TIMESTAMPTZ,
  "created_by" UUID,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "pga_parties_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "pga_parties_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "pga_parties_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "pga_parties_id_org_id_key" ON "pga_parties"("id", "org_id");
CREATE INDEX "pga_parties_org_id_name_idx" ON "pga_parties"("org_id", "name");

CREATE TABLE "pga_product_profiles" (
  "id" UUID NOT NULL,
  "org_id" UUID NOT NULL,
  "agency" VARCHAR(3) NOT NULL,
  "description" VARCHAR(255) NOT NULL,
  "sku" VARCHAR(100),
  "hts_number" VARCHAR(10),
  "program" VARCHAR(3) NOT NULL,
  "processing" VARCHAR(3),
  "product_code" VARCHAR(19) NOT NULL,
  "intended_use_code" VARCHAR(16),
  "trade_name" VARCHAR(100),
  "common_name" VARCHAR(100),
  "country_of_production" VARCHAR(2),
  -- [{ code, value?, role? }]: only what stays the same from one shipment to the next.
  "affirmations" JSONB NOT NULL DEFAULT '[]',
  "version" INTEGER NOT NULL DEFAULT 1,
  "last_editor" VARCHAR(36),
  "deleted_at" TIMESTAMPTZ,
  "created_by" UUID,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "pga_product_profiles_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "pga_product_profiles_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "pga_product_profiles_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "pga_product_profiles_id_org_id_key" ON "pga_product_profiles"("id", "org_id");
CREATE INDEX "pga_product_profiles_org_id_hts_number_idx" ON "pga_product_profiles"("org_id", "hts_number");

-- Which firm does what for a product. Both sides belong to the same organization.
CREATE TABLE "pga_product_parties" (
  "product_id" UUID NOT NULL,
  "role" VARCHAR(3) NOT NULL,
  "party_id" UUID NOT NULL,
  "org_id" UUID NOT NULL,
  CONSTRAINT "pga_product_parties_pkey" PRIMARY KEY ("product_id", "role"),
  CONSTRAINT "pga_product_parties_product_id_org_id_fkey" FOREIGN KEY ("product_id", "org_id") REFERENCES "pga_product_profiles"("id", "org_id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "pga_product_parties_party_id_org_id_fkey" FOREIGN KEY ("party_id", "org_id") REFERENCES "pga_parties"("id", "org_id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "pga_product_parties_party_id_idx" ON "pga_product_parties"("party_id");
