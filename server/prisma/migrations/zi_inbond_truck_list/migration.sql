-- CBP's truck in-bond test list (scenarios 099-105): the truck SCAC, its
-- bonded carrier and a separate in-bond number base.
ALTER TABLE "cert_params_config" ADD COLUMN "inbond_truck_carrier_code" VARCHAR(4) NOT NULL DEFAULT '';
ALTER TABLE "cert_params_config" ADD COLUMN "inbond_truck_bonded_carrier_id" VARCHAR(12) NOT NULL DEFAULT '';
ALTER TABLE "cert_params_config" ADD COLUMN "inbond_truck_number_base" VARCHAR(8) NOT NULL DEFAULT '';
