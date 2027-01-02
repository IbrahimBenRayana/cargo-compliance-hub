-- Which request of CBP a document answers, and which correction named it (docs/specs/dis.md, task 7).
-- Only adds columns, so the version before it keeps working.
SET LOCAL lock_timeout = '5s';

ALTER TABLE "dis_submissions"
  ADD COLUMN "answers" VARCHAR(80),
  ADD COLUMN "carried_by" UUID;
