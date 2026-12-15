-- CBP gives FIRMS codes by port, so the in-bond cert scenarios send the T&E
-- in-bonds (and the diversion) to the FIRMS code's port.
ALTER TABLE "cert_params_config" ADD COLUMN "inbond_firms_port" VARCHAR(4) NOT NULL DEFAULT '';
