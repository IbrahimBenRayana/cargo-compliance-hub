-- Rail sub-leg in-bond list (112-118): CBP's rail bills and prior in-bonds, carriers, notify parties, container.
ALTER TABLE "cert_params_config" ADD COLUMN "inbond_rail_bills" TEXT NOT NULL DEFAULT '';
ALTER TABLE "cert_params_config" ADD COLUMN "inbond_rail_carrier_code" VARCHAR(4) NOT NULL DEFAULT '';
ALTER TABLE "cert_params_config" ADD COLUMN "inbond_rail_bonded_carrier_id" VARCHAR(12) NOT NULL DEFAULT '';
ALTER TABLE "cert_params_config" ADD COLUMN "inbond_rail_arrival_port" VARCHAR(4) NOT NULL DEFAULT '';
ALTER TABLE "cert_params_config" ADD COLUMN "inbond_rail_number_base" VARCHAR(8) NOT NULL DEFAULT '';
ALTER TABLE "cert_params_config" ADD COLUMN "inbond_rail_snp_codes" VARCHAR(40) NOT NULL DEFAULT '';
ALTER TABLE "cert_params_config" ADD COLUMN "inbond_rail_container_number" VARCHAR(14) NOT NULL DEFAULT '';
ALTER TABLE "cert_params_config" ADD COLUMN "inbond_rail_transfer_carrier_code" VARCHAR(4) NOT NULL DEFAULT '';
ALTER TABLE "cert_params_config" ADD COLUMN "inbond_rail_transfer_bonded_carrier_id" VARCHAR(12) NOT NULL DEFAULT '';
