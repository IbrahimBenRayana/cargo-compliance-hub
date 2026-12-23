-- ACE Air Manifest house air waybills (docs/specs/air-ams-native.md). Additive only.

-- CAMIR-Air message identifiers are 3 characters (FRI, FSN, ...).
ALTER TABLE "cbp_transmissions" ALTER COLUMN "application" TYPE VARCHAR(3);
ALTER TABLE "cbp_inbound_messages" ALTER COLUMN "application" TYPE VARCHAR(3);

-- Air responses carry no echoed tag; they are matched on the air waybill.
ALTER TABLE "cbp_transmissions" ADD COLUMN "awb_key" VARCHAR(30);
CREATE INDEX "cbp_transmissions_awb_key_idx" ON "cbp_transmissions"("awb_key");

-- The originator CBP assigns each client for our service center.
ALTER TABLE "org_cbp_configs" ADD COLUMN "air_ams_originator" VARCHAR(7);

CREATE TABLE "air_house_waybills" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "created_by" UUID NOT NULL,
    "mawb_prefix" VARCHAR(3) NOT NULL,
    "mawb_serial" VARCHAR(8) NOT NULL,
    "hawb_number" VARCHAR(12) NOT NULL,
    "status" VARCHAR(16) NOT NULL DEFAULT 'DRAFT',
    "ace_record" BOOLEAN NOT NULL DEFAULT false,
    "last_action" VARCHAR(3),
    "payload" JSONB NOT NULL,
    "carrier_detail" JSONB,
    "wire_text" TEXT,
    "last_transmission_id" UUID,
    "last_errors" JSONB,
    "last_disposition" VARCHAR(2),
    "sent_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "air_house_waybills_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "air_house_waybills_org_id_mawb_prefix_mawb_serial_hawb_numb_key"
    ON "air_house_waybills"("org_id", "mawb_prefix", "mawb_serial", "hawb_number");
CREATE INDEX "air_house_waybills_org_id_status_idx" ON "air_house_waybills"("org_id", "status");
ALTER TABLE "air_house_waybills" ADD CONSTRAINT "air_house_waybills_org_id_fkey"
    FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "air_waybill_events" (
    "id" UUID NOT NULL,
    "waybill_id" UUID NOT NULL,
    "kind" VARCHAR(3) NOT NULL,
    "code" VARCHAR(3),
    "description" TEXT,
    "pieces" INTEGER,
    "cbp_time" VARCHAR(9),
    "entry_type" VARCHAR(2),
    "entry_number" VARCHAR(15),
    "remarks" VARCHAR(60),
    "detail" JSONB,
    "inbound_message_id" UUID,
    "transmission_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "air_waybill_events_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "air_waybill_events_waybill_id_created_at_idx" ON "air_waybill_events"("waybill_id", "created_at");
ALTER TABLE "air_waybill_events" ADD CONSTRAINT "air_waybill_events_waybill_id_fkey"
    FOREIGN KEY ("waybill_id") REFERENCES "air_house_waybills"("id") ON DELETE CASCADE ON UPDATE CASCADE;
