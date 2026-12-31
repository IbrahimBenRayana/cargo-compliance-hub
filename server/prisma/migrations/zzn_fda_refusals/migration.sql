-- Goods FDA refused, from its Data Dashboard, to warn about a firm on an entry (docs/specs/fda-pga.md).
-- Only adds tables, so the version before it keeps working.
SET LOCAL lock_timeout = '5s';

CREATE TABLE "fda_import_refusals" (
  "id" BIGSERIAL NOT NULL,
  "fei" VARCHAR(10) NOT NULL,
  "firm_name" VARCHAR(200) NOT NULL,
  "name_key" VARCHAR(200) NOT NULL,
  "city" VARCHAR(100),
  "country" VARCHAR(2) NOT NULL,
  "product" VARCHAR(200),
  "refused_on" DATE NOT NULL,
  "entry" VARCHAR(40) NOT NULL,
  CONSTRAINT "fda_import_refusals_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "fda_import_refusals_fei_idx" ON "fda_import_refusals"("fei");
CREATE INDEX "fda_import_refusals_name_key_country_idx" ON "fda_import_refusals"("name_key", "country");
CREATE INDEX "fda_import_refusals_refused_on_idx" ON "fda_import_refusals"("refused_on");

CREATE TABLE "pga_party_not_same" (
  "party_id" UUID NOT NULL,
  "fei" VARCHAR(10) NOT NULL,
  "org_id" UUID NOT NULL,
  "said_by" UUID,
  "said_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "pga_party_not_same_pkey" PRIMARY KEY ("party_id", "fei"),
  CONSTRAINT "pga_party_not_same_party_id_org_id_fkey" FOREIGN KEY ("party_id", "org_id") REFERENCES "pga_parties"("id", "org_id") ON DELETE CASCADE ON UPDATE CASCADE
);
