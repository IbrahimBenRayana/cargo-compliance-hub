-- Documents sent to CBP's Document Image System (docs/specs/dis.md).
-- Only adds a table, so the version before it keeps working.
SET LOCAL lock_timeout = '5s';

CREATE TABLE "dis_submissions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "org_id" UUID NOT NULL,
  "abi_document_id" UUID,
  "document_id" UUID,
  "dis_document_id" VARCHAR(50) NOT NULL,
  "action" VARCHAR(7) NOT NULL CHECK ("action" IN ('ADD', 'REPLACE', 'DELETE')),
  "label" VARCHAR(100) NOT NULL,
  "agencies" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "file_name" VARCHAR(200) NOT NULL,
  "file_sha256" VARCHAR(64),
  "file_bytes" INTEGER,
  "request_id" VARCHAR(30) NOT NULL,
  "reference" VARCHAR(50),
  "cert_test" VARCHAR(30),
  "state" VARCHAR(12) NOT NULL DEFAULT 'WAITING' CHECK ("state" IN ('WAITING', 'RECEIVED', 'REFUSED', 'UNDER_REVIEW', 'ACCEPTED', 'REJECTED')),
  "cbp_texts" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "validated_at" TIMESTAMPTZ,
  "reviewed_at" TIMESTAMPTZ,
  "created_by" UUID,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "dis_submissions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "dis_submissions_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "dis_submissions_abi_document_id_fkey" FOREIGN KEY ("abi_document_id") REFERENCES "abi_documents"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "dis_submissions_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "documents"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "dis_submissions_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "dis_submissions_org_id_created_at_idx" ON "dis_submissions"("org_id", "created_at");
CREATE INDEX "dis_submissions_abi_document_id_idx" ON "dis_submissions"("abi_document_id");
CREATE INDEX "dis_submissions_document_id_idx" ON "dis_submissions"("document_id");
CREATE INDEX "dis_submissions_dis_document_id_idx" ON "dis_submissions"("dis_document_id");
