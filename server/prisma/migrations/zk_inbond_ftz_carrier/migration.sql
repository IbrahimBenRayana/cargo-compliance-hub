-- FTZ list: the bonded carrier's SCAC for the QP10 in-bond carrier code.
ALTER TABLE "cert_params_config" ADD COLUMN "inbond_ftz_carrier_code" VARCHAR(4) NOT NULL DEFAULT '';
