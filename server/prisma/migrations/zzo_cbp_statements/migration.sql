-- CBP statements (PF, MS) as CBP last sent them (docs/specs/cbp-ach.md, task 3).
-- Only adds tables, so the version before it keeps working.
SET LOCAL lock_timeout = '5s';

-- CreateTable
CREATE TABLE "cbp_statements" (
    "id" UUID NOT NULL,
    "environment" VARCHAR(4) NOT NULL,
    "org_id" UUID,
    "held_reason" VARCHAR(200),
    "kind" VARCHAR(16) NOT NULL,
    "statement_number" VARCHAR(10) NOT NULL,
    "filer_code" VARCHAR(3),
    "processing_port" VARCHAR(4),
    "print_date" DATE,
    "due_date" DATE,
    "stage" VARCHAR(12) NOT NULL,
    "amount_due_cents" BIGINT,
    "amount_paid_cents" BIGINT,
    "preliminary_totals" JSONB,
    "final_totals" JSONB,
    "version" INTEGER NOT NULL DEFAULT 1,
    "first_message_id" UUID NOT NULL,
    "latest_message_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "cbp_statements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cbp_statement_entries" (
    "id" UUID NOT NULL,
    "statement_id" UUID NOT NULL,
    "entry_filer_code" VARCHAR(3) NOT NULL,
    "entry_number" VARCHAR(8) NOT NULL,
    "abi_document_id" UUID,
    "port" VARCHAR(4),
    "importer_number" VARCHAR(12),
    "entry_type" VARCHAR(2),
    "broker_reference" VARCHAR(9),
    "duty_cents" BIGINT,
    "tax_cents" BIGINT,
    "deferred_tax" BOOLEAN,
    "add_cents" BIGINT,
    "cvd_cents" BIGINT,
    "payment_type_indicator" VARCHAR(1),
    "pay_indicator" VARCHAR(1),
    "add_indicator" VARCHAR(1),
    "cvd_indicator" VARCHAR(1),
    "fees" JSONB NOT NULL DEFAULT '[]',
    "deleted_at" TIMESTAMPTZ,
    "deleted_source" VARCHAR(3),

    CONSTRAINT "cbp_statement_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cbp_statement_rollups" (
    "id" UUID NOT NULL,
    "monthly_statement_id" UUID NOT NULL,
    "statement_number" VARCHAR(10) NOT NULL,
    "periodic_daily_statement_id" UUID,
    "port" VARCHAR(4),
    "presentation_date" DATE,
    "duty_cents" BIGINT,
    "tax_cents" BIGINT,
    "add_cents" BIGINT,
    "cvd_cents" BIGINT,
    "amount_cents" BIGINT,
    "fees" JSONB NOT NULL DEFAULT '[]',

    CONSTRAINT "cbp_statement_rollups_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "cbp_statements_org_id_print_date_idx" ON "cbp_statements"("org_id", "print_date");

-- CreateIndex
CREATE UNIQUE INDEX "cbp_statements_environment_statement_number_key" ON "cbp_statements"("environment", "statement_number");

-- CreateIndex
CREATE INDEX "cbp_statement_entries_abi_document_id_idx" ON "cbp_statement_entries"("abi_document_id");

-- CreateIndex
CREATE UNIQUE INDEX "cbp_statement_entries_statement_id_entry_filer_code_entry_n_key" ON "cbp_statement_entries"("statement_id", "entry_filer_code", "entry_number");

-- CreateIndex
CREATE INDEX "cbp_statement_rollups_periodic_daily_statement_id_idx" ON "cbp_statement_rollups"("periodic_daily_statement_id");

-- CreateIndex
CREATE UNIQUE INDEX "cbp_statement_rollups_monthly_statement_id_statement_number_key" ON "cbp_statement_rollups"("monthly_statement_id", "statement_number");

-- AddForeignKey
ALTER TABLE "cbp_statements" ADD CONSTRAINT "cbp_statements_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cbp_statement_entries" ADD CONSTRAINT "cbp_statement_entries_statement_id_fkey" FOREIGN KEY ("statement_id") REFERENCES "cbp_statements"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cbp_statement_entries" ADD CONSTRAINT "cbp_statement_entries_abi_document_id_fkey" FOREIGN KEY ("abi_document_id") REFERENCES "abi_documents"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cbp_statement_rollups" ADD CONSTRAINT "cbp_statement_rollups_monthly_statement_id_fkey" FOREIGN KEY ("monthly_statement_id") REFERENCES "cbp_statements"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cbp_statement_rollups" ADD CONSTRAINT "cbp_statement_rollups_periodic_daily_statement_id_fkey" FOREIGN KEY ("periodic_daily_statement_id") REFERENCES "cbp_statements"("id") ON DELETE SET NULL ON UPDATE CASCADE;
