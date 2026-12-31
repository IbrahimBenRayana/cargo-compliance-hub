-- The history of who did what can no longer be changed (docs/specs/activity-history.md).
-- Only adds columns, so the version before it keeps working and its rows are kept the same way.
SET LOCAL lock_timeout = '5s';

ALTER TABLE "audit_logs"
  ADD COLUMN "seq" INTEGER GENERATED ALWAYS AS IDENTITY,
  ADD COLUMN "actor_name" VARCHAR(200),
  ADD COLUMN "via" VARCHAR(6) CHECK ("via" IN ('APP', 'API', 'STAFF', 'SYSTEM')),
  ADD COLUMN "api_key_id" UUID,
  ADD COLUMN "seal_id" INTEGER;

-- The names of today, for the rows from before names were kept.
UPDATE "audit_logs" AS a SET "actor_name" = left(COALESCE(NULLIF(trim(concat_ws(' ', u."first_name", u."last_name")), ''), u."email"), 200)
FROM "users" AS u WHERE u."id" = a."user_id";

CREATE UNIQUE INDEX "audit_logs_seq_key" ON "audit_logs"("seq");
CREATE INDEX "audit_logs_org_id_seq_idx" ON "audit_logs"("org_id", "seq");
CREATE INDEX "audit_logs_org_id_user_id_seq_idx" ON "audit_logs"("org_id", "user_id", "seq");
CREATE INDEX "audit_logs_seal_id_idx" ON "audit_logs"("seal_id");

-- Each covers the rows with its number and the seal before it (services/history/seals.ts).
CREATE TABLE "audit_seals" (
  "id" INTEGER NOT NULL,
  "previous_hash" VARCHAR(64) NOT NULL,
  "hash" VARCHAR(64) NOT NULL,
  "row_count" INTEGER NOT NULL,
  "sealed_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "audit_seals_pkey" PRIMARY KEY ("id")
);

CREATE FUNCTION audit_logs_immutable() RETURNS trigger AS $$
DECLARE
  person TEXT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- Nothing is added to the past.
    NEW.created_at := clock_timestamp();
    NEW.seal_id := NULL;
    -- Only somebody who is there can do something; the name is kept as it is now.
    IF NEW.user_id IS NOT NULL THEN
      SELECT left(COALESCE(NULLIF(trim(concat_ws(' ', first_name, last_name)), ''), email), 200) INTO person FROM users WHERE id = NEW.user_id;
      IF NOT FOUND THEN RAISE EXCEPTION 'audit_logs: user % does not exist', NEW.user_id; END IF;
      NEW.actor_name := COALESCE(NEW.actor_name, person);
    END IF;
    IF NEW.org_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM organizations WHERE id = NEW.org_id) THEN
      RAISE EXCEPTION 'audit_logs: organization % does not exist', NEW.org_id;
    END IF;
    RETURN NEW;
  END IF;
  -- The one change: a seal, once.
  IF TG_OP = 'UPDATE' THEN
    IF OLD.seal_id IS NULL AND NEW.seal_id IS NOT NULL AND to_jsonb(NEW) - 'seal_id' = to_jsonb(OLD) - 'seal_id' THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'audit_logs rows cannot be changed or deleted';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER audit_logs_immutable BEFORE INSERT OR UPDATE OR DELETE ON "audit_logs" FOR EACH ROW EXECUTE FUNCTION audit_logs_immutable();

CREATE FUNCTION audit_never() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% rows cannot be changed or deleted', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER audit_logs_no_truncate BEFORE TRUNCATE ON "audit_logs" FOR EACH STATEMENT EXECUTE FUNCTION audit_never();
CREATE TRIGGER audit_seals_immutable BEFORE UPDATE OR DELETE ON "audit_seals" FOR EACH ROW EXECUTE FUNCTION audit_never();
CREATE TRIGGER audit_seals_no_truncate BEFORE TRUNCATE ON "audit_seals" FOR EACH STATEMENT EXECUTE FUNCTION audit_never();

-- The ids of a deleted user or company stay: emptying them would change the row.
-- Last: until the end of this it holds up everything that touches users and organizations.
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_org_id_fkey", DROP CONSTRAINT "audit_logs_user_id_fkey";
