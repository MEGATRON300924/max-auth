CREATE TABLE "business_logos" (
  "id" UUID NOT NULL,
  "business_id" UUID NOT NULL,
  "data" BYTEA NOT NULL,
  "content_type" VARCHAR(32) NOT NULL,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "business_logos_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "business_logos_business_id_key" ON "business_logos"("business_id");

ALTER TABLE "business_logos"
  ADD CONSTRAINT "business_logos_business_id_fkey"
  FOREIGN KEY ("business_id") REFERENCES "businesses"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
