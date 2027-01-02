-- CBP approves a client's in-bond filing apart from its entries
-- (docs/specs/native-inbond.md). Nobody is approved by this: staff set the
-- date in /admin once the client's rep confirms. Only adds a column.
SET LOCAL lock_timeout = '5s';

ALTER TABLE "org_cbp_configs" ADD COLUMN "inbond_approved_at" TIMESTAMPTZ;
