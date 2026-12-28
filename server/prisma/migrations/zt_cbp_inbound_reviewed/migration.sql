-- When our staff settled a CBP message that matches no filing; who and why is in audit_logs.
SET LOCAL lock_timeout = '5s';

ALTER TABLE "cbp_inbound_messages" ADD COLUMN "reviewed_at" TIMESTAMPTZ;
