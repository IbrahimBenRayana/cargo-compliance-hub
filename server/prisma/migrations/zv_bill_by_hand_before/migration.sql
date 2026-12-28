-- When a restored database was last settled (services/settleRestore.ts): the cards for what was sent before it are not charged.
ALTER TABLE "offsite_copy_state" ADD COLUMN "bill_by_hand_before" TIMESTAMPTZ;
