-- What a broker does not let anybody send despite: CLIENT, POWER, BOND
-- (services/clients/readiness.ts). Empty: every warning only asks.
SET LOCAL lock_timeout = '5s';

ALTER TABLE "organizations" ADD COLUMN "send_stops" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
