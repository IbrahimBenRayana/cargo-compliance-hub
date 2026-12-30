-- Partner government agency (FDA first) statuses from CBP's SO and UC
-- notifications (docs/specs/fda-pga.md, "FDA status in the inbox").
ALTER TABLE "abi_documents" ADD COLUMN "pga_summary" JSONB;

CREATE TABLE "pga_status_events" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "abi_document_id" UUID NOT NULL,
    "inbound_message_id" UUID,
    "source" VARCHAR(2) NOT NULL,
    "agency_code" VARCHAR(3) NOT NULL,
    "program_code" VARCHAR(3),
    "cbp_line_start" INTEGER,
    "cbp_line_end" INTEGER,
    "pga_line_start" INTEGER,
    "pga_line_end" INTEGER,
    "line_status_code" VARCHAR(2),
    "reason_code" VARCHAR(2),
    "entry_status_code" VARCHAR(2),
    "entry_status_text" VARCHAR(40),
    "document_type_code" VARCHAR(5),
    "hold_type" VARCHAR(1),
    "action_at" TIMESTAMPTZ NOT NULL,
    "details" JSONB NOT NULL DEFAULT '[]',
    "comments" JSONB NOT NULL DEFAULT '[]',
    "pn_confirmation" VARCHAR(25),
    "dedupe_key" VARCHAR(200) NOT NULL,
    "received_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pga_status_events_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "pga_status_events_dedupe_key_key" ON "pga_status_events"("dedupe_key");
CREATE INDEX "pga_status_events_abi_document_id_action_at_idx" ON "pga_status_events"("abi_document_id", "action_at");
CREATE INDEX "pga_status_events_org_id_idx" ON "pga_status_events"("org_id");

ALTER TABLE "pga_status_events" ADD CONSTRAINT "pga_status_events_abi_document_id_fkey" FOREIGN KEY ("abi_document_id") REFERENCES "abi_documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;
