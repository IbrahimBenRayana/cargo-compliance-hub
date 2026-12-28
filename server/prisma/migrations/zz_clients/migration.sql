-- A broker's clients. A filing keeps its own copy of what it says about the
-- importer: changing a client never changes a filing.
SET LOCAL lock_timeout = '5s';

CREATE TABLE "clients" (
  "id" UUID NOT NULL,
  "org_id" UUID NOT NULL,
  "name" VARCHAR(255) NOT NULL,
  "legal_form" VARCHAR(20),
  "archived_at" TIMESTAMPTZ,
  "notes" VARCHAR(4000),
  "address1" VARCHAR(255),
  "address2" VARCHAR(255),
  "city" VARCHAR(100),
  "state" VARCHAR(50),
  "postal_code" VARCHAR(20),
  "country" VARCHAR(2),
  "non_resident" BOOLEAN NOT NULL DEFAULT false,
  "resident_agent" VARCHAR(500),
  "payment_type" VARCHAR(1),
  "payer_unit_number" VARCHAR(6),
  "form_5106_on_file" BOOLEAN,
  "form_5106_date" DATE,
  "version" INTEGER NOT NULL DEFAULT 1,
  -- The browser tab that saved last, as on filings (zx_record_versions).
  "last_editor" VARCHAR(36),
  "created_by" UUID,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "clients_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "clients_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "clients_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
-- What a number points at, so that it cannot belong to another organization than its client.
CREATE UNIQUE INDEX "clients_id_org_id_key" ON "clients"("id", "org_id");
CREATE INDEX "clients_org_id_name_idx" ON "clients"("org_id", "name");

CREATE TABLE "client_importer_numbers" (
  "id" UUID NOT NULL,
  "org_id" UUID NOT NULL,
  "client_id" UUID NOT NULL,
  "number" VARCHAR(12) NOT NULL,
  "number_type" VARCHAR(3) NOT NULL,
  "name_on_file" VARCHAR(255),
  "is_main" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "client_importer_numbers_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "client_importer_numbers_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "client_importer_numbers_client_id_org_id_fkey" FOREIGN KEY ("client_id", "org_id") REFERENCES "clients"("id", "org_id") ON DELETE CASCADE ON UPDATE CASCADE
);
-- One importer number is one client, also when two people add it at once.
CREATE UNIQUE INDEX "client_importer_numbers_org_id_number_key" ON "client_importer_numbers"("org_id", "number");
CREATE INDEX "client_importer_numbers_client_id_idx" ON "client_importer_numbers"("client_id");

CREATE TABLE "client_contacts" (
  "id" UUID NOT NULL,
  "client_id" UUID NOT NULL,
  "position" INTEGER NOT NULL,
  "name" VARCHAR(255) NOT NULL,
  "role" VARCHAR(100),
  "email" VARCHAR(255),
  "phone" VARCHAR(40),
  CONSTRAINT "client_contacts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "client_contacts_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "client_contacts_client_id_idx" ON "client_contacts"("client_id");
