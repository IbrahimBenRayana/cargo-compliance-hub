-- One record per uploaded file, linked to whatever it belongs to: an ISF
-- today, a client, a bond or a power of attorney next.
SET LOCAL lock_timeout = '5s';

CREATE TABLE "documents" (
  "id" UUID NOT NULL,
  "org_id" UUID NOT NULL,
  "file_name" VARCHAR(255) NOT NULL,
  "file_type" VARCHAR(100) NOT NULL,
  "file_size_bytes" INTEGER NOT NULL,
  "sha256" VARCHAR(64),
  "file_problem" VARCHAR(20),
  "storage_path" VARCHAR(500) NOT NULL,
  "document_type" VARCHAR(50) NOT NULL,
  "uploaded_by" UUID,
  "retain_until" DATE,
  "legal_hold" BOOLEAN NOT NULL DEFAULT false,
  "deleted_at" TIMESTAMPTZ,
  "deleted_by" UUID,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "documents_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "documents_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "documents_uploaded_by_fkey" FOREIGN KEY ("uploaded_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "documents_org_id_created_at_idx" ON "documents"("org_id", "created_at");

CREATE TABLE "document_links" (
  "document_id" UUID NOT NULL,
  "entity_type" VARCHAR(30) NOT NULL,
  "entity_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "document_links_pkey" PRIMARY KEY ("document_id", "entity_type", "entity_id"),
  CONSTRAINT "document_links_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "documents"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "document_links_entity_type_entity_id_idx" ON "document_links"("entity_type", "entity_id");

-- ISF documents are still written to filing_documents, by this version and by
-- the one before it. The database keeps the new tables the same, so going back
-- a version loses sight of nothing. A document keeps its id, and outlives a
-- deleted draft as a deleted document.
CREATE FUNCTION mirror_filing_document() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    UPDATE documents SET deleted_at = COALESCE(deleted_at, now()) WHERE id = OLD.id;
    RETURN OLD;
  END IF;
  INSERT INTO documents (id, org_id, file_name, file_type, file_size_bytes, storage_path, document_type, uploaded_by, deleted_at, deleted_by, created_at)
  SELECT NEW.id, f.org_id, NEW.file_name, NEW.file_type, NEW.file_size_bytes, NEW.storage_path, NEW.document_type, NEW.uploaded_by, NEW.deleted_at, NEW.deleted_by, NEW.created_at
  FROM filings f WHERE f.id = NEW.filing_id
  ON CONFLICT (id) DO UPDATE SET file_name = EXCLUDED.file_name, document_type = EXCLUDED.document_type, deleted_at = EXCLUDED.deleted_at, deleted_by = EXCLUDED.deleted_by;
  INSERT INTO document_links (document_id, entity_type, entity_id) VALUES (NEW.id, 'filing', NEW.filing_id) ON CONFLICT DO NOTHING;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- The trigger first: it holds off uploads until the copy below is in as well.
CREATE TRIGGER filing_documents_mirror AFTER INSERT OR UPDATE OR DELETE ON "filing_documents"
  FOR EACH ROW EXECUTE FUNCTION mirror_filing_document();

INSERT INTO "documents" ("id", "org_id", "file_name", "file_type", "file_size_bytes", "storage_path", "document_type", "uploaded_by", "deleted_at", "deleted_by", "created_at")
SELECT d."id", f."org_id", d."file_name", d."file_type", d."file_size_bytes", d."storage_path", d."document_type", d."uploaded_by", d."deleted_at", d."deleted_by", d."created_at"
FROM "filing_documents" d JOIN "filings" f ON f."id" = d."filing_id";
INSERT INTO "document_links" ("document_id", "entity_type", "entity_id", "created_at")
SELECT "id", 'filing', "filing_id", "created_at" FROM "filing_documents";
