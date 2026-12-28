-- The client a person chose for an ISF or an entry. The filing keeps its own
-- copy of everything: this only says whose it is. It is one of the
-- organization's own clients, or null; clients are never deleted on their own.
SET LOCAL lock_timeout = '5s';

ALTER TABLE "filings" ADD COLUMN "client_id" UUID,
  ADD CONSTRAINT "filings_client_id_org_id_fkey" FOREIGN KEY ("client_id", "org_id") REFERENCES "clients"("id", "org_id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "abi_documents" ADD COLUMN "client_id" UUID,
  ADD CONSTRAINT "abi_documents_client_id_org_id_fkey" FOREIGN KEY ("client_id", "org_id") REFERENCES "clients"("id", "org_id") ON DELETE NO ACTION ON UPDATE NO ACTION;
CREATE INDEX "filings_client_id_idx" ON "filings"("client_id");
CREATE INDEX "abi_documents_client_id_idx" ON "abi_documents"("client_id");

-- A person chooses it, so it raises the version (zx_record_versions).
DROP TRIGGER filings_version ON "filings";
CREATE TRIGGER filings_version BEFORE UPDATE ON "filings" FOR EACH ROW EXECUTE FUNCTION raise_record_version(
  'filing_type', 'isf_filer_mode', 'importer_name', 'importer_number', 'consignee_name', 'consignee_number', 'consignee_address',
  'manufacturer', 'seller', 'buyer', 'ship_to_party', 'container_stuffing_location', 'consolidator',
  'master_bol', 'house_bol', 'scac_code', 'house_bill_scac', 'vessel_name', 'voyage_number', 'foreign_port_of_unlading', 'place_of_delivery',
  'estimated_departure', 'estimated_arrival', 'estimated_lading', 'bond_type', 'bond_surety_code', 'bond_reference_number',
  'isf5_data', 'commodities', 'containers', 'client_id');
DROP TRIGGER abi_documents_version ON "abi_documents";
CREATE TRIGGER abi_documents_version BEFORE UPDATE ON "abi_documents" FOR EACH ROW EXECUTE FUNCTION raise_record_version('payload', 'client_id');
