-- The original bytes of CBP messages that could not be read, or not stored as they were, as text.
CREATE TABLE "cbp_unreadable_messages" (
  "id" UUID NOT NULL,
  "environment" VARCHAR(4) NOT NULL,
  "mq_message_id" VARCHAR(48) NOT NULL,
  "reason_code" INTEGER,
  "ccsid" INTEGER,
  "raw" BYTEA,
  "first_seen_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "staff_alerted_at" TIMESTAMPTZ,
  CONSTRAINT "cbp_unreadable_messages_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "cbp_unreadable_messages_environment_mq_message_id_key" ON "cbp_unreadable_messages"("environment", "mq_message_id");

-- Kept like every other CBP message: never deleted, and the bytes never change once we have them.
CREATE FUNCTION cbp_unreadable_messages_immutable() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'cbp_unreadable_messages rows are retained and cannot be deleted';
  END IF;
  IF NEW.environment IS DISTINCT FROM OLD.environment
    OR NEW.mq_message_id IS DISTINCT FROM OLD.mq_message_id
    OR (OLD.raw IS NOT NULL AND NEW.raw IS DISTINCT FROM OLD.raw) THEN
    RAISE EXCEPTION 'cbp_unreadable_messages: the received message and its identity are write-once';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER cbp_unreadable_messages_immutable
  BEFORE UPDATE OR DELETE ON "cbp_unreadable_messages"
  FOR EACH ROW EXECUTE FUNCTION cbp_unreadable_messages_immutable();
