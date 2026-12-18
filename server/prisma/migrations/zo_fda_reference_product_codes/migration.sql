-- FDA product codes we know, with FDA's description (docs/specs/fda-pga.md,
-- Reference data). Loaded by `npm run fda:load-reference`.
CREATE TABLE "fda_reference_product_codes" (
    "code" VARCHAR(7) NOT NULL,
    "industry" VARCHAR(2) NOT NULL,
    "description" VARCHAR(200),
    "sources" TEXT[],
    "refusal_rows" INTEGER NOT NULL DEFAULT 0,
    "first_seen_at" TIMESTAMPTZ NOT NULL,
    "last_seen_at" TIMESTAMPTZ NOT NULL,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fda_reference_product_codes_pkey" PRIMARY KEY ("code")
);

CREATE INDEX "fda_reference_product_codes_industry_idx" ON "fda_reference_product_codes"("industry");
