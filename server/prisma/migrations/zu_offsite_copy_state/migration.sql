-- Where the numbering of the off-site copies stands (services/offsiteCopy.ts). One row.
CREATE TABLE "offsite_copy_state" (
  "id" SMALLINT NOT NULL DEFAULT 1,
  "next_number" INTEGER NOT NULL DEFAULT 1,
  "maybe_stored" BOOLEAN NOT NULL DEFAULT false,
  "skipped_one" BOOLEAN NOT NULL DEFAULT false,
  "restored_at" TIMESTAMPTZ,

  CONSTRAINT "offsite_copy_state_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "offsite_copy_state_one_row" CHECK ("id" = 1)
);

INSERT INTO "offsite_copy_state" ("id") VALUES (1);
