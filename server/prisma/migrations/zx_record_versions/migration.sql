-- Every change of what a person entered raises `version`, whichever program
-- makes it. A screen saves with the version it opened, so it cannot overwrite
-- what somebody else saved in between.
SET LOCAL lock_timeout = '5s';

ALTER TABLE "filings" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "abi_documents" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "inbond_filings" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "air_house_waybills" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;

-- 'CC': an ISF on its way through CustomsCity (services/customsCityClaim.ts).
ALTER TABLE "filings" DROP CONSTRAINT "filings_pending_action_check";
ALTER TABLE "filings" ADD CONSTRAINT "filings_pending_action_check" CHECK ("pending_action" IS NULL OR "pending_action" IN ('ADD', 'REPLACE', 'DELETE', 'CC'));

-- The browser tab that made the last change. A tab whose own save arrived, but
-- whose answer got lost, must not be told that somebody else was there.
ALTER TABLE "filings" ADD COLUMN "last_editor" VARCHAR(36);
ALTER TABLE "abi_documents" ADD COLUMN "last_editor" VARCHAR(36);
ALTER TABLE "inbond_filings" ADD COLUMN "last_editor" VARCHAR(36);
ALTER TABLE "air_house_waybills" ADD COLUMN "last_editor" VARCHAR(36);

-- The arguments are the columns a person fills in. Nobody sets the version or
-- the editor by hand: a save names its tab in app.editor for its transaction.
CREATE FUNCTION raise_record_version() RETURNS trigger AS $$
DECLARE
  before JSONB := to_jsonb(OLD);
  after JSONB := to_jsonb(NEW);
BEGIN
  NEW.version := OLD.version;
  NEW.last_editor := OLD.last_editor;
  IF EXISTS (SELECT 1 FROM unnest(TG_ARGV) AS c WHERE after -> c IS DISTINCT FROM before -> c) THEN
    NEW.version := OLD.version + 1;
    NEW.last_editor := NULLIF(current_setting('app.editor', true), '');
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER filings_version BEFORE UPDATE ON "filings" FOR EACH ROW EXECUTE FUNCTION raise_record_version(
  'filing_type', 'isf_filer_mode', 'importer_name', 'importer_number', 'consignee_name', 'consignee_number', 'consignee_address',
  'manufacturer', 'seller', 'buyer', 'ship_to_party', 'container_stuffing_location', 'consolidator',
  'master_bol', 'house_bol', 'scac_code', 'house_bill_scac', 'vessel_name', 'voyage_number', 'foreign_port_of_unlading', 'place_of_delivery',
  'estimated_departure', 'estimated_arrival', 'estimated_lading', 'bond_type', 'bond_surety_code', 'bond_reference_number',
  'isf5_data', 'commodities', 'containers');
CREATE TRIGGER abi_documents_version BEFORE UPDATE ON "abi_documents" FOR EACH ROW EXECUTE FUNCTION raise_record_version('payload');
CREATE TRIGGER inbond_filings_version BEFORE UPDATE ON "inbond_filings" FOR EACH ROW EXECUTE FUNCTION raise_record_version('payload');
CREATE TRIGGER air_house_waybills_version BEFORE UPDATE ON "air_house_waybills" FOR EACH ROW EXECUTE FUNCTION raise_record_version(
  'mawb_prefix', 'mawb_serial', 'hawb_number', 'payload');

-- What the entry said when it was sent: kept with the wire, and frozen like it.
ALTER TABLE "cbp_transmissions" ADD COLUMN "payload_snapshot" JSONB;

CREATE OR REPLACE FUNCTION cbp_transmissions_immutable() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'cbp_transmissions rows are retained and cannot be deleted';
  END IF;
  IF NEW.wire_text IS DISTINCT FROM OLD.wire_text
    OR NEW.payload_snapshot IS DISTINCT FROM OLD.payload_snapshot
    OR NEW.environment IS DISTINCT FROM OLD.environment
    OR NEW.user_data_tag IS DISTINCT FROM OLD.user_data_tag
    OR NEW.filer_code IS DISTINCT FROM OLD.filer_code
    OR NEW.application IS DISTINCT FROM OLD.application THEN
    RAISE EXCEPTION 'cbp_transmissions: the transmitted wire and its identity are write-once';
  END IF;
  IF NEW.send_protocol IS DISTINCT FROM OLD.send_protocol
    OR NEW.prior_state IS DISTINCT FROM OLD.prior_state
    OR (OLD.send_started_at IS NOT NULL AND NEW.send_started_at IS DISTINCT FROM OLD.send_started_at) THEN
    RAISE EXCEPTION 'cbp_transmissions: how a send began is write-once';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
