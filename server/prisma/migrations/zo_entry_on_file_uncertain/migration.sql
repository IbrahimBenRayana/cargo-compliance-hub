-- After CBP rejects a replacement it may have deleted the summary it had accepted.
-- Kept apart from last_error, which the next send or answer overwrites.
ALTER TABLE "abi_documents" ADD COLUMN "on_file_uncertain" BOOLEAN NOT NULL DEFAULT false;
UPDATE "abi_documents" SET "on_file_uncertain" = true
WHERE "cbp_state" = 'ON_FILE' AND "last_error" LIKE '%"action":"REPLACE"%';
