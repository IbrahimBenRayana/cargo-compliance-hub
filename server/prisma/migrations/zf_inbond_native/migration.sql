-- Native in-bond transmission (docs/specs/native-inbond.md). All columns are
-- nullable or defaulted: no in-bond has ever been sent, so nothing to backfill.

ALTER TABLE "inbond_filings" ADD COLUMN "cbp_state" VARCHAR(16) NOT NULL DEFAULT 'NOT_ON_FILE';
ALTER TABLE "inbond_filings" ADD COLUMN "pending_action" VARCHAR(8);
ALTER TABLE "inbond_filings" ADD COLUMN "last_transmission_id" UUID;
ALTER TABLE "inbond_filings" ADD COLUMN "filer_code" VARCHAR(3);
ALTER TABLE "inbond_filings" ADD COLUMN "rejection_reason" TEXT;
ALTER TABLE "inbond_filings" ADD COLUMN "submitted_at" TIMESTAMPTZ;
ALTER TABLE "inbond_filings" ADD COLUMN "accepted_at" TIMESTAMPTZ;
ALTER TABLE "inbond_filings" ADD COLUMN "rejected_at" TIMESTAMPTZ;
ALTER TABLE "inbond_filings" ADD COLUMN "cancelled_at" TIMESTAMPTZ;
ALTER TABLE "inbond_filings" ADD COLUMN "arrived_at" TIMESTAMPTZ;
ALTER TABLE "inbond_filings" ADD COLUMN "exported_at" TIMESTAMPTZ;
ALTER TABLE "inbond_filings" ADD COLUMN "last_disposition_code" VARCHAR(4);
ALTER TABLE "inbond_filings" ADD COLUMN "last_disposition_at" TIMESTAMPTZ;

ALTER TABLE "inbond_events" ADD COLUMN "transmission_id" UUID;
ALTER TABLE "inbond_events" ADD COLUMN "rejection_reason" TEXT;
ALTER TABLE "inbond_events" ADD COLUMN "responded_at" TIMESTAMPTZ;

CREATE TABLE "inbond_status_history" (
    "id" UUID NOT NULL,
    "filing_id" UUID NOT NULL,
    "status" VARCHAR(20) NOT NULL,
    "message" TEXT,
    "cbp_response" JSONB,
    "changed_by" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "inbond_status_history_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "inbond_status_history_filing_id_idx" ON "inbond_status_history"("filing_id");
ALTER TABLE "inbond_status_history" ADD CONSTRAINT "inbond_status_history_filing_id_fkey"
    FOREIGN KEY ("filing_id") REFERENCES "inbond_filings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "cbp_transmissions" ADD COLUMN "inbond_number" VARCHAR(12);
CREATE INDEX "cbp_transmissions_inbond_number_idx" ON "cbp_transmissions"("inbond_number");

ALTER TABLE "cert_params_config" ADD COLUMN "inbond_carrier_code" VARCHAR(4) NOT NULL DEFAULT 'ZZZZ';
ALTER TABLE "cert_params_config" ADD COLUMN "inbond_bonded_carrier_id" VARCHAR(12) NOT NULL DEFAULT '';
ALTER TABLE "cert_params_config" ADD COLUMN "inbond_number_base" VARCHAR(8) NOT NULL DEFAULT '00000000';
ALTER TABLE "cert_params_config" ADD COLUMN "inbond_number_next" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "cert_params_config" ADD COLUMN "inbond_firms_code" VARCHAR(4) NOT NULL DEFAULT '';
