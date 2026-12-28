-- When our staff settled a CBP message that cannot be read. It stays on CBP's queue, but silence means silence again.
SET LOCAL lock_timeout = '5s';
ALTER TABLE "cbp_unreadable_messages" ADD COLUMN "reviewed_at" TIMESTAMPTZ;
