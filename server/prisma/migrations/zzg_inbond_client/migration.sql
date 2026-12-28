-- The client a person chose for an in-bond, as zzf_chosen_client did for ISFs
-- and entries. A 7512 names no importer, so nothing else says whose it is.
SET LOCAL lock_timeout = '5s';

ALTER TABLE "inbond_filings" ADD COLUMN "client_id" UUID,
  ADD CONSTRAINT "inbond_filings_client_id_org_id_fkey" FOREIGN KEY ("client_id", "org_id") REFERENCES "clients"("id", "org_id") ON DELETE NO ACTION ON UPDATE NO ACTION;
CREATE INDEX "inbond_filings_client_id_idx" ON "inbond_filings"("client_id");

-- A person chooses it, so it raises the version (zx_record_versions).
DROP TRIGGER inbond_filings_version ON "inbond_filings";
CREATE TRIGGER inbond_filings_version BEFORE UPDATE ON "inbond_filings" FOR EACH ROW EXECUTE FUNCTION raise_record_version('payload', 'client_id');
