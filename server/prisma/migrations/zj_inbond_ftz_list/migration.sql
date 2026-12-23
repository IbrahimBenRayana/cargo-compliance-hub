-- CBP's FTZ withdrawal in-bond test list (scenarios 106-111): the zone and
-- warehouse FIRMS codes and ports, the bonded carrier and a number base.
ALTER TABLE "cert_params_config" ADD COLUMN "inbond_ftz_firms_code" VARCHAR(4) NOT NULL DEFAULT '';
ALTER TABLE "cert_params_config" ADD COLUMN "inbond_ftz_port" VARCHAR(4) NOT NULL DEFAULT '';
ALTER TABLE "cert_params_config" ADD COLUMN "inbond_ftz_bonded_carrier_id" VARCHAR(12) NOT NULL DEFAULT '';
ALTER TABLE "cert_params_config" ADD COLUMN "inbond_ftz_number_base" VARCHAR(8) NOT NULL DEFAULT '';
ALTER TABLE "cert_params_config" ADD COLUMN "inbond_warehouse_firms_code" VARCHAR(4) NOT NULL DEFAULT '';
ALTER TABLE "cert_params_config" ADD COLUMN "inbond_warehouse_port" VARCHAR(4) NOT NULL DEFAULT '';
