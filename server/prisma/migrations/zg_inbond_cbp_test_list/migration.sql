-- CBP's in-bond test list (Dec 15 2026): the cert params card carries the
-- seven bills CBP put on file, their port of unlading, and the second bonded
-- carrier that takes liability in the transfer (scenario 097).
ALTER TABLE "cert_params_config" ADD COLUMN "inbond_bills" TEXT NOT NULL DEFAULT '';
ALTER TABLE "cert_params_config" ADD COLUMN "inbond_arrival_port" VARCHAR(4) NOT NULL DEFAULT '';
ALTER TABLE "cert_params_config" ADD COLUMN "inbond_transfer_carrier_code" VARCHAR(4) NOT NULL DEFAULT '';
ALTER TABLE "cert_params_config" ADD COLUMN "inbond_transfer_bonded_carrier_id" VARCHAR(12) NOT NULL DEFAULT '';
