-- Who pays CBP statements (docs/specs/cbp-ach.md, task 5). Additive.
-- The payer unit number moves to an encrypted column; the server seals any
-- number still in clients.payer_unit_number on start and empties that column.
ALTER TABLE "clients"
  ADD COLUMN "payer_unit_number_enc" VARCHAR(200),
  ADD COLUMN "payer_unit_number_last2" VARCHAR(2),
  ADD COLUMN "ach_method" VARCHAR(6),
  ADD COLUMN "pms_enrolled" BOOLEAN,
  ADD COLUMN "statement_branch" VARCHAR(2),
  ADD COLUMN "ach_refund_set_up" BOOLEAN,
  ADD COLUMN "broker_pays_statements" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "org_cbp_configs"
  ADD COLUMN "payer_unit_number_enc" VARCHAR(200),
  ADD COLUMN "payer_unit_number_last2" VARCHAR(2),
  ADD COLUMN "ach_method" VARCHAR(6),
  ADD COLUMN "pms_enrolled" BOOLEAN,
  ADD COLUMN "statement_branch" VARCHAR(2),
  ADD COLUMN "ach_refund_set_up" BOOLEAN;
