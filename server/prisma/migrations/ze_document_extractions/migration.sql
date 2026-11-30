-- Document extraction (docs/specs/document-extraction.md): one row per run and
-- one per supplied file. Additive only: no existing table is changed.

CREATE TABLE "document_extractions" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "user_id" UUID,
    "filing_id" UUID,
    "filing_type" VARCHAR(10) NOT NULL,
    "status" VARCHAR(12) NOT NULL DEFAULT 'queued',
    "failure" VARCHAR(40),
    "result" JSONB,
    "decisions" JSONB,
    "model" VARCHAR(80),
    "pipeline_version" VARCHAR(20) NOT NULL,
    "pages" INTEGER NOT NULL DEFAULT 0,
    "input_tokens" INTEGER NOT NULL DEFAULT 0,
    "output_tokens" INTEGER NOT NULL DEFAULT 0,
    "latency_ms" INTEGER,
    "applied_at" TIMESTAMPTZ,
    "expires_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "document_extractions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "extraction_documents" (
    "id" UUID NOT NULL,
    "extraction_id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "file_name" VARCHAR(255) NOT NULL,
    "file_type" VARCHAR(100) NOT NULL,
    "file_size_bytes" INTEGER NOT NULL,
    "sha256" VARCHAR(64) NOT NULL,
    "storage_path" VARCHAR(500) NOT NULL,
    "detected_type" VARCHAR(30),
    "pages" INTEGER NOT NULL DEFAULT 0,
    "filing_document_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "extraction_documents_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "document_extractions_org_id_created_at_idx" ON "document_extractions"("org_id", "created_at");
CREATE INDEX "document_extractions_status_updated_at_idx" ON "document_extractions"("status", "updated_at");
CREATE INDEX "document_extractions_expires_at_idx" ON "document_extractions"("expires_at");
CREATE INDEX "extraction_documents_extraction_id_idx" ON "extraction_documents"("extraction_id");
CREATE INDEX "extraction_documents_org_id_idx" ON "extraction_documents"("org_id");

ALTER TABLE "document_extractions" ADD CONSTRAINT "document_extractions_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "document_extractions" ADD CONSTRAINT "document_extractions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "document_extractions" ADD CONSTRAINT "document_extractions_filing_id_fkey" FOREIGN KEY ("filing_id") REFERENCES "filings"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "extraction_documents" ADD CONSTRAINT "extraction_documents_extraction_id_fkey" FOREIGN KEY ("extraction_id") REFERENCES "document_extractions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
