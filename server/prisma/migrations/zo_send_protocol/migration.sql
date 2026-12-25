-- Interrupted sends to CBP: tell "never left" apart from "may have left".
-- Additive. Rows written by earlier versions keep NULLs, which means
-- "unknown to this protocol": they are never assumed unsent.
ALTER TABLE "cbp_transmissions"
  ADD COLUMN "send_protocol" SMALLINT,
  ADD COLUMN "send_started_at" TIMESTAMPTZ,
  ADD COLUMN "prior_state" JSONB,
  ADD COLUMN "acceptance_owed" BOOLEAN NOT NULL DEFAULT false;

-- Which stored CBP message set an entry's release status.
ALTER TABLE "abi_documents" ADD COLUMN "release_answer_id" UUID;

-- The sweeper looks for rows still waiting to be sent, oldest first.
CREATE INDEX "cbp_transmissions_status_created_at_idx" ON "cbp_transmissions" ("status", "created_at");

-- What the record was before the send, and when the send began, are evidence
-- like the wire itself: written once, then frozen.
CREATE OR REPLACE FUNCTION cbp_transmissions_immutable() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'cbp_transmissions rows are retained and cannot be deleted';
  END IF;
  IF NEW.wire_text IS DISTINCT FROM OLD.wire_text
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
