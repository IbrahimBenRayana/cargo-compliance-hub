-- What people were last alerted about for a transmission: UNKNOWN, ANSWER, RELEASE or NOT_SENT.
ALTER TABLE "cbp_transmissions"
  ADD COLUMN "alerted_for" VARCHAR(16),
  ADD COLUMN "staff_alerted_for" VARCHAR(16);

-- Nobody is alerted now about what happened long before this release.
UPDATE "cbp_transmissions"
SET "alerted_for" = CASE WHEN "status" = 'SENT' THEN 'ANSWER' ELSE 'UNKNOWN' END,
    "staff_alerted_for" = CASE WHEN "status" = 'SENT' THEN 'ANSWER' ELSE 'UNKNOWN' END
WHERE "status" IN ('SENT', 'UNKNOWN', 'QUEUED') AND "created_at" < now() - interval '1 hour';
