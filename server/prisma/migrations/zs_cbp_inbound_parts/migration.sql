-- A CBP message with several answers is kept whole (part 0) and handled as one row per answer (part 1, 2, ...).
SET LOCAL lock_timeout = '5s';

ALTER TABLE "cbp_inbound_messages" ADD COLUMN "part" SMALLINT NOT NULL DEFAULT 0;

-- The new index first, so a message pulled twice is always recognised.
CREATE UNIQUE INDEX "cbp_inbound_messages_environment_mq_message_id_part_key" ON "cbp_inbound_messages"("environment", "mq_message_id", "part");
DROP INDEX "cbp_inbound_messages_environment_mq_message_id_key";

CREATE OR REPLACE FUNCTION cbp_inbound_messages_immutable() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'cbp_inbound_messages rows are retained and cannot be deleted';
  END IF;
  IF NEW.raw_text IS DISTINCT FROM OLD.raw_text
    OR NEW.environment IS DISTINCT FROM OLD.environment
    OR NEW.mq_message_id IS DISTINCT FROM OLD.mq_message_id
    OR NEW.part IS DISTINCT FROM OLD.part
    OR NEW.received_at IS DISTINCT FROM OLD.received_at THEN
    RAISE EXCEPTION 'cbp_inbound_messages: the received message and its identity are write-once';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
