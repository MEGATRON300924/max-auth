ALTER TABLE "users"
  ADD COLUMN "pricing_country" VARCHAR(2),
  ADD COLUMN "country_changed_at" TIMESTAMP(3),
  ADD COLUMN "regional_pricing_eligible_at" TIMESTAMP(3),
  ADD COLUMN "country_change_allowed_at" TIMESTAMP(3);

UPDATE "users" SET "pricing_country" = "country" WHERE "country" IS NOT NULL;

CREATE TABLE "region_change_emails" (
  "id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "previous_country" VARCHAR(2),
  "new_country" VARCHAR(2) NOT NULL,
  "status" VARCHAR(16) NOT NULL DEFAULT 'PENDING',
  "sent_at" TIMESTAMP(3),
  "last_error" VARCHAR(1000),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "region_change_emails_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "region_change_emails_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "region_change_emails_status_created_at_idx" ON "region_change_emails"("status", "created_at");
CREATE INDEX "region_change_emails_user_id_created_at_idx" ON "region_change_emails"("user_id", "created_at");
